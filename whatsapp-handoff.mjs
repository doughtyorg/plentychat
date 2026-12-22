import { randomBytes } from 'node:crypto';
import { tokenHash } from './accounts.mjs';
import { smsPhone } from './sms-preferences.mjs';
import { someInOrder } from './in-order.mjs';

// Links sent before the rename to PlentyChat still open WhatsApp with "Bettercom handoff: …".
const codePattern = /^(?:PlentyChat|Bettercom) handoff: ([A-Za-z0-9_-]{43})$/;
const handoffMarker = /\b(?:PlentyChat|Bettercom)[ \t]+handoff[ \t]*:/i;
const possibleCode = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateWhatsappHandoff(db) {
  db.exec(`
    CREATE TABLE whatsapp_handoff_codes (
      digest TEXT PRIMARY KEY,
      workspace_id INTEGER NOT NULL, connection TEXT NOT NULL, source_id INTEGER NOT NULL UNIQUE, expires INTEGER NOT NULL,
      FOREIGN KEY (workspace_id,source_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
    );
    CREATE INDEX whatsapp_handoff_expiration ON whatsapp_handoff_codes(expires);
    CREATE TABLE whatsapp_handoff_links (
      workspace_id INTEGER NOT NULL, source_id INTEGER NOT NULL UNIQUE, target_id INTEGER NOT NULL UNIQUE,
      FOREIGN KEY (workspace_id,source_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id,target_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
    );
  `);
}

export function configureWhatsappHandoffs(input) {
  const values = JSON.parse(input || '[]');
  if (!Array.isArray(values) || values.length > 100) throw new Error('Configure up to 100 WhatsApp handoff numbers.');
  const numbers = new Map();
  for (const { connection, number } of values) {
    const international = smsPhone(number);
    if (typeof connection !== 'string' || !/^[a-z0-9][a-z0-9-]{0,69}$/.test(connection) ||
        numbers.has(connection) || !international)
      throw new Error('Use a unique WhatsApp relay ID and its international account number.');
    numbers.set(connection, international.slice(1));
  }
  return numbers;
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openWhatsappHandoff(db, transaction) {
  let numbers = new Map();
  const workspace = db.prepare("SELECT id,slug FROM workspaces WHERE id=? AND environment='live'");
  const discardExpired = db.prepare('DELETE FROM whatsapp_handoff_codes WHERE expires<=?');
  const mint = db.prepare(`INSERT INTO whatsapp_handoff_codes VALUES (?,?,?,?,?)
    ON CONFLICT(source_id) DO UPDATE SET digest=excluded.digest,connection=excluded.connection,expires=excluded.expires`);
  const consume = db.prepare(`DELETE FROM whatsapp_handoff_codes WHERE digest=? AND workspace_id=? AND connection=?
    AND expires>? RETURNING source_id AS source`);
  const activeCode = db.prepare('SELECT 1 FROM whatsapp_handoff_codes WHERE digest=? AND expires>?');
  const source = db.prepare(`SELECT c.id,c.contact_id AS contact,c.subject FROM conversations c JOIN contacts p ON p.id=c.contact_id
    WHERE c.workspace_id=? AND c.id=? AND c.channel='chat' AND c.relay_channel IS NULL AND c.status<>'resolved' AND p.archived_at IS NULL`);
  const associate = db.prepare('INSERT INTO whatsapp_handoff_links VALUES (?,?,?) ON CONFLICT DO NOTHING');
  const continued = db.prepare('SELECT 1 FROM whatsapp_handoff_links WHERE workspace_id=? AND source_id=?');
  const origin = db.prepare('SELECT source_id AS id FROM whatsapp_handoff_links WHERE workspace_id=? AND target_id=?');

  async function relay(id, channelOptions) {
    const available = await workspace.get(id);
    return available && (await channelOptions(available)).find(binding => binding.kind === 'whatsapp' && binding.active && numbers.has(binding.id));
  }

  async function issue(record, options, now = Date.now()) {
    const binding = await relay(record.workspaceId, options);
    if (!binding || !(await source.get(record.workspaceId, record.id))) fail(404, 'This conversation cannot continue on WhatsApp.');
    return transaction(async () => {
      if ((await continued.get(record.workspaceId, record.id))) fail(409, 'This conversation already continued on WhatsApp.');
      const code = randomBytes(32).toString('base64url');
      const expiresAt = now + 10 * 60_000;
      await discardExpired.run(now);
      await mint.run(tokenHash(code), record.workspaceId, binding.id, record.id, expiresAt);
      const url = 'https://wa.me/' + numbers.get(binding.id) + '?text=' + encodeURIComponent('PlentyChat handoff: ' + code);
      return { url, expiresAt };
    });
  }

  return {
    install(value) { numbers = value; },
    async availability(workspace, thread, options) {
      if ((await continued.get(workspace, thread))) return 'connected';
      return (await relay(workspace, options)) ? 'available' : undefined;
    },
    issue,
    async redeem(workspace, connection, body, now) {
      const code = codePattern.exec(body)?.[1];
      if (!code) {
        if (handoffMarker.test(body) ||
            (await someInOrder([...body.matchAll(possibleCode)], ([candidate]) => activeCode.get(tokenHash(candidate), now))))
          fail(400, 'Send the prepared handoff message on its own.');
        return null;
      }
      if (!numbers.has(connection)) fail(404, 'This handoff is unavailable.');
      const id = (await consume.get(tokenHash(code), workspace, connection, now))?.source;
      const record = id && (await source.get(workspace, id));
      if (!record) fail(404, 'This handoff expired or was already used. Open Messenger to generate a new link.');
      return record;
    },
    async connect(workspace, source, target) {
      if (!(await associate.run(workspace, source, target)).changes)
        fail(409, 'This WhatsApp conversation already has a Messenger handoff.');
    },
    origin: async (workspace, thread) => (await origin.get(workspace, thread))?.id,
  };
}
