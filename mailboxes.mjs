import { createHash } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { maxMailBytes, parseInbound } from './email-inbox.mjs';
import { emailPattern } from './outbound.mjs';
import { demoEmailAddress } from './email.mjs';

/**
 * @param {ReturnType<typeof import('./email.mjs').configureEmail>['allowedFrom']} demoAddresses
 * @param {(...args: any[]) => Promise<any>} changed
 */
// With `poll: false` (a web process when another runs the jobs, see process-role.mjs) the mailboxes answer status
// questions but don't fetch mail.
export async function openMailboxes(input, demo, accounts, inbox, changed, demoAddresses = [], forwarding, { poll = true } = {}) {
  const mailboxes = new Map();
  if (!demo && input) {
    const entries = JSON.parse(input);
    if (!Array.isArray(entries)) throw new Error('SUPPORT_IMAP_ACCOUNTS must be a JSON array.');
    for (const entry of entries) {
      const { workspace: slug, host, address, username, password, port = 993, folder = 'INBOX', recipientAliases = [] } = entry ?? {};
      const workspace = typeof slug === 'string' && (await accounts.workspaceBySlug(slug));
      if (workspace?.environment === 'developer') throw new Error('Developer workspaces cannot connect to IMAP accounts.');
      if (!workspace || ![host, address, username, password, folder].every(value => typeof value === 'string' && value.trim()) ||
          !emailPattern.test(address) || !Number.isInteger(port) || port < 1 || port > 65535 || mailboxes.has(workspace.id) ||
          !Array.isArray(recipientAliases) || recipientAliases.length > 50 ||
          recipientAliases.some(alias => typeof alias !== 'string' || alias.length > 254 || !emailPattern.test(alias)))
        throw new Error('Provide one valid IMAP account per workspace in SUPPORT_IMAP_ACCOUNTS.');
      const key = createHash('sha256').update(JSON.stringify([host, port, username, folder])).digest('hex');
      const addresses = [...new Set([address, ...recipientAliases].map(value => value.toLowerCase()))];
      mailboxes.set(workspace.id, { workspace: workspace.id, host, address, addresses, username, password, port, folder, key, state: 'connecting', lastSync: null });
    }
  }

  async function scan(mailbox) {
    if (mailbox.scanning) return;
    mailbox.scanning = true;
    const client = new ImapFlow({
      host: mailbox.host, port: mailbox.port, secure: true,
      auth: { user: mailbox.username, pass: mailbox.password },
      logger: false, disableAutoIdle: true, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
    });
    client.on('error', () => { mailbox.state = 'error'; });
    let updated = false;
    try {
      await client.connect();
      const lock = await client.getMailboxLock(mailbox.folder, { readOnly: true });
      try {
        const validity = String(client.mailbox.uidValidity);
        const newest = client.mailbox.uidNext - 1;
        if (!Number.isSafeInteger(newest) || newest < 0) throw new Error('Invalid IMAP message cursor.');
        const { workspace, key } = mailbox;
        const previous = await inbox.cursor(workspace, key);
        const last = !previous ? newest : previous.validity === validity ? previous.uid : Math.max(0, newest - 100);
        if (!previous || previous.validity !== validity) await inbox.advance(workspace, key, validity, last);
        if (newest > last) {
          const uids = await client.search({ uid: (last + 1) + ':' + newest }, { uid: true });
          if (!Array.isArray(uids)) throw new Error('Could not read new IMAP messages.');
          for (const uid of uids.sort((a, b) => a - b).slice(0, 30)) {
            const meta = await client.fetchOne(uid, { size: true, internalDate: true }, { uid: true });
            if (meta && meta.size <= maxMailBytes) {
              const record = await client.fetchOne(uid, { source: true }, { uid: true });
              if (record?.source?.length <= maxMailBytes) {
                const mail = await parseInbound(record.source, mailbox.address, mailbox.addresses).catch(() => null);
                const received = meta.internalDate instanceof Date && Number.isFinite(+meta.internalDate) ? meta.internalDate : new Date();
                if (await inbox.ingest(workspace, mailbox.address, mail, received)) updated = true;
              }
            }
            await inbox.advance(workspace, key, validity, uid);
          }
        }
        mailbox.state = 'connected';
        mailbox.lastSync = Date.now();
      } finally {
        lock.release();
      }
    } catch {
      mailbox.state = 'error';
    } finally {
      client.close();
      mailbox.scanning = false;
      if (updated) await changed(mailbox.workspace);
    }
  }

  if (poll && mailboxes.size) {
    const fetchAll = () => { for (const mailbox of mailboxes.values()) void scan(mailbox); };
    const timer = setInterval(fetchAll, 15_000);
    timer.unref();
    fetchAll();
  }

  return {
    hasImap: workspace => mailboxes.has(workspace),
    address: async workspace => {
      const forwarded = await forwarding?.get(workspace);
      return mailboxes.get(workspace)?.address ?? (forwarded?.verifiedAt != null ? forwarded.address : undefined);
    },
    async status(workspace) {
      if ((await accounts.isDeveloper(workspace))) return { state: 'disconnected', address: null, addresses: [], lastSync: null };
      if (demo) return { state: 'demo', address: demoEmailAddress, addresses: [...new Set([demoEmailAddress, ...demoAddresses])], lastSync: null };
      const mailbox = mailboxes.get(workspace);
      const forwarded = !mailbox && (await forwarding?.get(workspace));
      if (forwarded) return { state: forwarded.verifiedAt == null ? 'awaiting-forwarding' : 'connected',
        address: forwarded.verifiedAt == null ? null : forwarded.address,
        addresses: forwarded.verifiedAt == null ? [] : [forwarded.address], lastSync: null };
      return { state: mailbox?.state ?? 'disconnected', address: mailbox?.address ?? null, addresses: mailbox?.addresses ?? [], lastSync: mailbox?.lastSync ?? null };
    },
  };
}
