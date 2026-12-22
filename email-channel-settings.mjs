import { rasterMimeType } from './chat-attachments.mjs';

export function migrateEmailChannelSettings(db) {
  db.exec(`
    CREATE TABLE workspace_email_channels (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      reply_from_inbound INTEGER NOT NULL DEFAULT 0 CHECK(reply_from_inbound IN (0, 1))
    );
    CREATE TABLE email_signatures (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      address TEXT NOT NULL,
      brand TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      logo_mime TEXT,
      logo BLOB,
      PRIMARY KEY(workspace_id, address)
    );
    ALTER TABLE email_items ADD COLUMN delivery_from TEXT;
    ALTER TABLE email_items ADD COLUMN signature_brand TEXT;
    ALTER TABLE email_items ADD COLUMN signature_body TEXT;
    ALTER TABLE email_items ADD COLUMN signature_logo_mime TEXT;
    ALTER TABLE email_items ADD COLUMN signature_logo BLOB;
  `);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openEmailChannelSettings(db, transaction, audit, delivery) {
  const getMode = db.prepare('SELECT reply_from_inbound AS sameAddress FROM workspace_email_channels WHERE workspace_id = ?');
  const saveMode = db.prepare(`INSERT INTO workspace_email_channels(workspace_id, reply_from_inbound) VALUES (?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET reply_from_inbound = excluded.reply_from_inbound`);
  const find = db.prepare('SELECT brand, body, logo_mime AS logoMime, logo FROM email_signatures WHERE workspace_id = ? AND address = ?');
  const list = db.prepare(`SELECT address, brand, body, logo IS NOT NULL AS hasLogo FROM email_signatures WHERE workspace_id = ? ORDER BY address`);
  const save = db.prepare(`INSERT INTO email_signatures(workspace_id, address, brand, body, logo_mime, logo) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, address) DO UPDATE SET brand = excluded.brand, body = excluded.body, logo_mime = excluded.logo_mime, logo = excluded.logo`);
  const signatureFor = async (workspace, address) => (await find.get(workspace, address)) ?? (await find.get(workspace, ''));
  const canSendFrom = address => delivery.allowedFrom?.includes(address) || address === delivery.from?.toLowerCase();
  /** @type {(workspace: number, address: string) => Promise<boolean> | boolean} */
  let mailboxAllowsMatching = () => true;

  async function settings(workspace) {
    return { sameAddress: Boolean((await getMode.get(workspace))?.sameAddress),
      signatures: (await list.all(workspace)).map(row => ({ ...row, hasLogo: Boolean(row.hasLogo) })) };
  }

  return {
    settings,
    setMailboxMatchingPolicy: policy => { mailboxAllowsMatching = policy; },
    async saveMode(workspace, actor, enabled) {
      if (typeof enabled !== 'boolean') fail(400, 'Choose a sender address rule.');
      return transaction(async () => {
        await saveMode.run(workspace, Number(enabled));
        await audit(workspace, actor, 'Changed email sender behavior', 'Email', enabled ? 'Match authorized inbound address' : 'Use default sender');
        return settings(workspace);
      });
    },
    async saveSignature(workspace, actor, address, { brand, body, logo, removeLogo = false }) {
      if (typeof brand !== 'string' || brand.trim().length > 80 || /[\x00-\x1f\x7f]/.test(brand) ||
          typeof body !== 'string' || body.trim().length > 2_000 || body.includes('\0') || typeof removeLogo !== 'boolean')
        fail(400, 'Enter a short brand name and up to 2,000 characters of signature text.');
      if (logo !== undefined && (typeof logo !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(logo) || logo.length % 4 || logo.length > 350_000))
        fail(400, 'Choose an image up to 256 KB.');
      const supplied = logo && Buffer.from(logo, 'base64');
      const mime = supplied ? rasterMimeType(supplied) : null;
      if (supplied && (!mime || supplied.length > 256 * 1024)) fail(400, 'Choose a PNG, JPEG, GIF, or WebP image up to 256 KB.');
      return transaction(async () => {
        const previous = await find.get(workspace, address);
        const currentLogo = supplied ?? (removeLogo ? null : previous?.logo ?? null);
        const currentMime = mime ?? (removeLogo ? null : previous?.logoMime ?? null);
        await save.run(workspace, address, brand.trim(), body.trim(), currentMime, currentLogo);
        await audit(workspace, actor, 'Changed email signature', address || 'Default email signature', brand.trim());
        return settings(workspace);
      });
    },
    async snapshot(workspace, mailbox, { initial = false } = {}) {
      const address = mailbox.toLowerCase();
      const useAddress = !initial && (await getMode.get(workspace))?.sameAddress && (await mailboxAllowsMatching(workspace, address)) && canSendFrom(address);
      const signature = await signatureFor(workspace, address);
      return { from: useAddress ? address : delivery.from ?? null, brand: signature?.brand || null,
        signature: signature?.body || null, signatureLogoMime: signature?.logoMime ?? null, signatureLogo: signature?.logo ?? null };
    },
  };
}
