// A workspace can send email from its own support address, such as support@acme.com, instead of its address on
// PlentyChat's domain. The owner proves they control acme.com by adding the three DKIM records Amazon SES gives for it.
// Once SES reports the domain verified, email to customers goes out from the connected support address (see
// email-forwarding.mjs), and customer replies still come back through forwarding. Ongoing conversations that customers
// started on the PlentyChat address keep replying from it, so a thread never switches sender halfway.

export function migrateSendingDomains(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_sending_domains (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    domain TEXT NOT NULL UNIQUE,
    dkim_tokens TEXT NOT NULL CHECK (json_valid(dkim_tokens)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed')),
    created_at INTEGER NOT NULL,
    checked_at INTEGER,
    verified_at INTEGER
  )`);
  // When each workspace first claimed each domain lately, so removing and adding a domain again doesn't renew its hold.
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_sending_domain_claims (
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    domain TEXT NOT NULL,
    first_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, domain)
  )`);
}

const domainPattern = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
// Mailbox providers whose DNS no customer controls, so they could never verify.
export const mailboxProviders = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me',
  'gmx.com', 'gmx.net', 'mail.com', 'zoho.com', 'zohomail.com', 'yandex.com', 'yandex.ru', 'fastmail.com', 'hey.com',
  'qq.com', '163.com', 'web.de']);
const pendingCheckMs = 5 * 60_000;
const verifiedCheckMs = 6 * 60 * 60_000;
// How long a domain that isn't verified yet stays with the workspace that started setting it up. Connecting a support
// address doesn't prove anyone controls its domain; only the DNS records do. So an unverified claim lasts as long as
// Amazon SES keeps looking for the records, after which another workspace can set the domain up.
// The hold counts from the workspace's first claim on the domain in the last week, so it can't be renewed by removing
// and adding the domain again.
export const claimHoldMs = 72 * 60 * 60_000;
const claimMemoryMs = 7 * 24 * 60 * 60_000;

export const domainOf = address => typeof address === 'string' ? address.slice(address.lastIndexOf('@') + 1).toLowerCase() : '';
export const dkimRecords = (domain, tokens) =>
  tokens.map(token => ({ type: 'CNAME', name: `${token}._domainkey.${domain}`, value: `${token}.dkim.amazonses.com` }));

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
const taken = (domain, verified) => 'Another PlentyChat workspace is using ' + domain + '.' +
  (verified ? ' Contact PlentyChat support if your company owns it.' : ' If it isn’t verified within 72 hours, you can set it up then.');

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openSendingDomains(db, transaction, audit) {
  const columns = `workspace_id AS workspace, domain, dkim_tokens AS tokens, status, created_at AS createdAt,
    checked_at AS checkedAt, verified_at AS verifiedAt`;
  const read = row => row && { ...row, tokens: JSON.parse(row.tokens) };
  const firstClaim = db.prepare('SELECT first_at AS at FROM workspace_sending_domain_claims WHERE workspace_id = ? AND domain = ?');
  const noteClaim = db.prepare(`INSERT INTO workspace_sending_domain_claims(workspace_id, domain, first_at) VALUES ($workspace, $domain, $now)
    ON CONFLICT(workspace_id, domain) DO UPDATE SET first_at = $now WHERE first_at <= $now - ${claimMemoryMs}`);
  // Whether a stored domain keeps other workspaces from setting it up: verified, or still within its claim.
  const holds = async (row, now) => Boolean(row) && (row.status === 'verified' || (row.status === 'pending'
    && Math.min(row.createdAt, (await firstClaim.get(row.workspace, row.domain))?.at ?? Infinity) > now - claimHoldMs));
  const byWorkspace = db.prepare('SELECT ' + columns + ' FROM workspace_sending_domains WHERE workspace_id = ?');
  const byDomain = db.prepare('SELECT ' + columns + ' FROM workspace_sending_domains WHERE domain = ?');
  const insert = db.prepare(`INSERT INTO workspace_sending_domains(workspace_id, domain, dkim_tokens, status, created_at)
    VALUES (?, ?, ?, 'pending', ?)`);
  const update = db.prepare(`UPDATE workspace_sending_domains SET status = ?, dkim_tokens = ?, checked_at = ?, verified_at = ?
    WHERE workspace_id = ? AND domain = ?`);
  const touch = db.prepare('UPDATE workspace_sending_domains SET checked_at = ? WHERE workspace_id = ? AND domain = ?');
  const remove = db.prepare('DELETE FROM workspace_sending_domains WHERE workspace_id = ? AND domain = ?');
  // Pending domains are checked every few minutes until SES gives up on them; verified ones a few times a day, so
  // removed records stop the custom sender. Failed ones wait for the owner.
  const due = db.prepare(`SELECT ${columns} FROM workspace_sending_domains
    WHERE (status = 'pending' AND COALESCE(checked_at, created_at) <= ?) OR (status = 'verified' AND COALESCE(checked_at, created_at) <= ?)
    ORDER BY COALESCE(checked_at, created_at), workspace_id LIMIT 1`);

  return {
    get: async workspace => read(await byWorkspace.get(workspace)),
    byDomain: async domain => read(await byDomain.get(domain)),
    // The stored domain, if it keeps another workspace from setting it up now.
    holder: async (domain, now) => {
      const row = await byDomain.get(domain);
      return (await holds(row, now)) ? { workspace: row.workspace, verified: row.status === 'verified' } : null;
    },
    due: async now => read(await due.get(now - pendingCheckMs, now - verifiedCheckMs)),
    async add(workspace, actor, domain, tokens, now) {
      return transaction(async () => {
        if ((await byWorkspace.get(workspace))) fail(409, 'Remove the current sending domain before adding another.');
        const other = await byDomain.get(domain);
        if ((await holds(other, now))) fail(409, taken(domain, other.status === 'verified'));
        // A lapsed claim by another workspace passes to this one, which has new records to add.
        if (other && (await remove.run(other.workspace, domain)).changes)
          await audit(other.workspace, null, 'Removed sending domain', domain, 'Another workspace set it up after this one didn’t verify it');
        await insert.run(workspace, domain, JSON.stringify(tokens), now);
        await noteClaim.run({ workspace, domain, now });
        await audit(workspace, actor, 'Started sending domain setup', domain, '');
        return read(await byWorkspace.get(workspace));
      });
    },
    // Saves a check's result for the domain the workspace still has, and records when sending switches on or off.
    async record(workspace, domain, { status, tokens }, now, actor = null) {
      return transaction(async () => {
        const previous = read(await byWorkspace.get(workspace));
        if (previous?.domain !== domain) return previous;
        const verifiedAt = status === 'verified' ? previous.verifiedAt ?? now : null;
        await update.run(status, JSON.stringify(tokens ?? previous.tokens), now, verifiedAt, workspace, domain);
        if (previous.status !== status && (status === 'verified' || previous.status === 'verified'))
          await audit(workspace, actor, status === 'verified' ? 'Verified sending domain' : 'Sending domain stopped verifying', domain, status);
        return read(await byWorkspace.get(workspace));
      });
    },
    touch: (workspace, domain, now) => touch.run(now, workspace, domain),
    async remove(workspace, actor, domain) {
      return transaction(async () => {
        if ((await remove.run(workspace, domain)).changes) await audit(workspace, actor, 'Removed sending domain', domain, '');
      });
    },
  };
}

// The setup flow on top of the stored domains. ses is the client from ses-sending.mjs. installation names this
// PlentyChat server in the tags of the SES identities it creates; identities tagged with one of its earlier names (the
// hostname it had before a move to a new domain) are its own too. reserved lists the domains of its own addresses.
/**
 * @param {{ domains: Awaited<ReturnType<typeof import('./store.mjs').openStore>>['sendingDomains'] }} options0
 */
export function openSendingDomainSetup({ domains, ses, installation, earlierInstallations = [], reserved = [], log = console }) {
  const busy = new Set();
  const ownDomains = [...new Set(reserved.filter(Boolean).map(value => value.toLowerCase()))];
  const tags = workspace => [{ Key: 'bettercom-installation', Value: installation }, { Key: 'bettercom-workspace', Value: String(workspace) }];
  const names = new Set([installation, ...earlierInstallations]);
  const ours = identity => names.has(identity.tags['bettercom-installation']);
  const ownedBy = (identity, workspace) => ours(identity) && identity.tags['bettercom-workspace'] === String(workspace);
  const unavailable = (error, action) => {
    if (error.status) throw error;
    log.error?.(`Amazon SES could not ${action} (${error.sesType || error.sesStatus || 'no response'}).`);
    fail(502, 'Amazon SES didn’t answer. Try again in a minute.');
  };

  function eligibility(domain) {
    if (!domainPattern.test(domain)) return 'invalid';
    if (mailboxProviders.has(domain)) return 'mailbox-provider';
    if (ownDomains.some(own => own === domain || own.endsWith('.' + domain) || domain.endsWith('.' + own))) return 'reserved';
    return null;
  }

  // The verified support address mail can go out from, or null. forwarding is the workspace's forwarding record.
  async function sender(workspace, forwarding) {
    if (!forwarding?.verifiedAt) return null;
    const record = await domains.get(workspace);
    return record?.status === 'verified' && record.domain === domainOf(forwarding.address) ? forwarding.address.toLowerCase() : null;
  }

  async function status(workspace, forwarding) {
    const record = await domains.get(workspace);
    const domain = record?.domain ?? (forwarding?.verifiedAt ? domainOf(forwarding.address) : null);
    if (!domain) return { state: 'needs-forwarding' };
    if (!record) {
      const reason = eligibility(domain);
      return reason ? { state: 'unavailable', domain, reason } : { state: 'available', domain, address: forwarding.address };
    }
    return { state: record.status, domain, address: forwarding?.address ?? null, sending: await sender(workspace, forwarding),
      records: dkimRecords(record.domain, record.tokens), checkedAt: record.checkedAt, verifiedAt: record.verifiedAt };
  }

  async function claim(domain, workspace, now) {
    try {
      return await ses.createIdentity(domain, tags(workspace));
    } catch (error) {
      if (error.sesType !== 'AlreadyExistsException') throw error;
    }
    // SES already has this domain. Only an identity this server created and no workspace holds is replaced, which gives
    // it new records: an earlier workspace's verified identity must never pass to someone who hasn't proved control.
    const existing = await ses.getIdentity(domain);
    if (!ours(existing)) fail(409, domain + ' is already set up for sending outside PlentyChat. Contact PlentyChat support.');
    const holder = await domains.holder(domain, now);
    if (holder) fail(409, taken(domain, holder.verified));
    await ses.deleteIdentity(domain);
    return ses.createIdentity(domain, tags(workspace));
  }

  async function check(workspace, actor = null, now = Date.now()) {
    const record = await domains.get(workspace);
    if (!record) return null;
    let identity;
    try {
      identity = await ses.getIdentity(record.domain);
    } catch (error) {
      if (error.sesType !== 'NotFoundException') {
        await domains.touch(workspace, record.domain, now);
        throw error;
      }
      identity = null;
    }
    // An identity another workspace has since set up (after this one's claim lapsed) is no longer this workspace's.
    const status = !identity || !ownedBy(identity, workspace) || identity.dkimStatus === 'FAILED' ? 'failed'
      : identity.verified && identity.dkimStatus === 'SUCCESS' ? 'verified'
        : identity.dkimStatus === 'TEMPORARY_FAILURE' ? record.status : 'pending';
    return domains.record(workspace, record.domain, { status, tokens: identity?.tokens?.length ? identity.tokens : null }, now, actor);
  }

  // Deletes the SES identity this workspace created, if it still has it, for a domain no longer stored (the workspace
  // was deleted, or saving the domain failed). Failures are only logged.
  async function forget(workspace, domain) {
    try {
      const identity = await ses.getIdentity(domain);
      if (ownedBy(identity, workspace) && (await domains.byDomain(domain))?.workspace !== workspace) await ses.deleteIdentity(domain);
    } catch (error) {
      if (error.sesType !== 'NotFoundException')
        log.warn?.(`Amazon SES identity for ${domain} could not be removed (${error.sesType || error.sesStatus || 'no response'}).`);
    }
  }

  return {
    sender,
    status,
    forget,
    async start(workspace, actor, input, forwarding, now = Date.now()) {
      const domain = typeof input === 'string' ? input.trim().toLowerCase() : '';
      if (!forwarding?.verifiedAt) fail(409, 'Connect your support email before sending from it.');
      if (domain !== domainOf(forwarding.address)) fail(409, 'Your support address changed. Check its status, then try again.');
      const reason = eligibility(domain);
      if (reason) fail(400, reason === 'reserved' ? 'PlentyChat’s own domains can’t be used.'
        : 'PlentyChat can only send from an address on your company’s own domain.');
      if ((await domains.get(workspace))) fail(409, 'Remove the current sending domain before adding another.');
      const holder = await domains.holder(domain, now);
      if (holder) fail(409, taken(domain, holder.verified));
      if (busy.has(domain) || busy.has('workspace:' + workspace)) fail(409, 'This domain is already being set up. Check its status in a moment.');
      busy.add(domain).add('workspace:' + workspace);
      try {
        const identity = await claim(domain, workspace, now).catch(error => unavailable(error, 'add ' + domain));
        try {
          return await domains.add(workspace, actor, domain, identity.tokens, now);
        } catch (error) {
          await forget(workspace, domain);
          throw error;
        }
      } finally {
        busy.delete(domain);
        busy.delete('workspace:' + workspace);
      }
    },
    check: (workspace, actor, now) => check(workspace, actor, now).catch(error => unavailable(error, 'check a domain')),
    async remove(workspace, actor) {
      const record = await domains.get(workspace);
      if (!record) return;
      if (busy.has('workspace:' + workspace)) fail(409, 'This domain is being checked. Try again in a moment.');
      busy.add('workspace:' + workspace);
      try {
        const identity = await ses.getIdentity(record.domain).catch(error => {
          if (error.sesType === 'NotFoundException') return null;
          return unavailable(error, 'remove ' + record.domain);
        });
        if (identity && ownedBy(identity, workspace))
          await ses.deleteIdentity(record.domain).catch(error => {
            if (error.sesType !== 'NotFoundException') unavailable(error, 'remove ' + record.domain);
          });
        await domains.remove(workspace, actor, record.domain);
      } finally {
        busy.delete('workspace:' + workspace);
      }
    },
    // Checks the domain that has waited longest; called from a background timer.
    async checkDue(now = Date.now()) {
      const record = await domains.due(now);
      if (!record || busy.has('workspace:' + record.workspace)) return null;
      busy.add('workspace:' + record.workspace);
      try {
        return await check(record.workspace, null, now);
      } catch (error) {
        log.warn?.(`Sending domain check for workspace ${record.workspace} failed (${error.sesType || error.sesStatus || 'no response'}).`);
        return null;
      } finally {
        busy.delete('workspace:' + record.workspace);
      }
    },
  };
}
