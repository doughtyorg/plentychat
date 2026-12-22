import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { newMessageId } from './mail-identifiers.mjs';

const emailPattern = /^[^\s@,;<>()[\]"\\]+@[^\s@,;<>()[\]"\\]+\.[^\s@.,;<>()[\]"\\]+$/u;
const digest = (id, code) => createHash('sha256').update(id).update(':').update(code).digest();

export function migrateWorkflowVerification(db) {
  db.exec(`CREATE TABLE workflow_email_codes (
    id TEXT PRIMARY KEY REFERENCES workflow_choices(id) ON DELETE CASCADE,
    contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    code_hash BLOB NOT NULL,
    pending_code TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','sent','failed'))
  );
  CREATE TABLE workflow_email_code_rate (
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    address_key TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    PRIMARY KEY(workspace_id,address_key)
  );`);
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openWorkflowVerification(db, transaction, delivery) {
  const supported = ['demo','smtp'].includes(delivery.emailMode);
  const developer = db.prepare("SELECT 1 FROM workspaces WHERE id=? AND environment='developer'");
  const associated = db.prepare(`SELECT p.id, p.email, p.external_id AS externalId
    FROM conversations c JOIN contacts p ON p.workspace_id=c.workspace_id AND p.id=c.contact_id
    WHERE c.workspace_id=? AND c.id=? AND p.archived_at IS NULL AND p.merged_into IS NULL`);
  const add = db.prepare('INSERT INTO workflow_email_codes(id,contact_id,address,code_hash,pending_code) VALUES (?,?,?,?,?)');
  const find = db.prepare(`SELECT c.contact_id AS contactId,c.address,c.code_hash AS hash,c.attempts,c.state,w.due_at AS dueAt
    FROM workflow_email_codes c JOIN workflow_choices w ON w.id=c.id
    WHERE w.id=? AND w.workspace_id=? AND w.conversation_id=? AND w.due_at>?`);
  const candidate = db.prepare(`SELECT c.id,c.address,c.contact_id AS contactId,c.pending_code AS code,w.workspace_id AS workspace,
    w.conversation_id AS conversation,p.name AS workspaceName FROM workflow_email_codes c JOIN workflow_choices w ON w.id=c.id
    JOIN workspaces p ON p.id=w.workspace_id WHERE c.state='pending' AND w.due_at>? ORDER BY w.due_at,c.id LIMIT 1`);
  const sending = db.prepare("UPDATE workflow_email_codes SET state='sending',pending_code=NULL WHERE id=?");
  const finishDelivery = db.prepare("UPDATE workflow_email_codes SET state=?,pending_code=NULL WHERE id=? AND state='sending'");
  const failure = db.prepare('UPDATE workflow_email_codes SET attempts=attempts+1 WHERE id=?');
  const verifyEmail = db.prepare(`UPDATE contacts SET profile_data=json_set(profile_data,'$.emailVerified',json('true')),updated_at=?
    WHERE workspace_id=? AND id=?`);
  const limit = db.prepare(`INSERT INTO workflow_email_code_rate(workspace_id,address_key,sent_at) VALUES (?,?,?)
    ON CONFLICT(workspace_id,address_key) DO UPDATE SET sent_at=excluded.sent_at WHERE sent_at < ? RETURNING sent_at`);
  const clearOld = db.prepare('DELETE FROM workflow_email_code_rate WHERE sent_at < ?');
  const addressFor = profile => profile?.email?.trim().toLowerCase();
  const masked = email => email[0] + '•••' + email.slice(email.lastIndexOf('@'));

  async function open(workspace, conversation, id, now) { return transaction(async () => {
    const contact = await associated.get(workspace,conversation);
    const address = addressFor(contact);
    if (!contact?.externalId || !emailPattern.test(address ?? '') || address.length>254) return 'missing';
    if (!supported || (await developer.get(workspace))) return 'unavailable';
    await clearOld.run(now-86_400_000);
    const key = createHash('sha256').update(address).digest('base64url');
    if (!(await limit.get(workspace,key,now,now-60_000))) return 'unavailable';
    const code=String(randomInt(1_000_000)).padStart(6,'0');
    await add.run(id,contact.id,address,digest(id,code),code);
    return 'opened';
  }); }

  async function visible(workspace, conversation, id, now) {
    const row=await find.get(id,workspace,conversation,now);
    if (!row || row.state==='failed') return null;
    return {id,address:masked(row.address),dueAt:row.dueAt,remaining:3-row.attempts};
  }

  async function check(workspace, conversation, id, code, now) {
    const row=await find.get(id,workspace,conversation,now);
    if (!row) return 'missing';
    const contact=await associated.get(workspace,conversation);
    if (row.state==='failed' || !contact?.externalId || contact.id!==row.contactId || addressFor(contact)!==row.address) return 'failed';
    if (row.state!=='sent') return 'pending';
    if (timingSafeEqual(digest(id,code),Buffer.from(row.hash))) {
      await verifyEmail.run(new Date(now).toISOString(),workspace,row.contactId);
      return 'verified';
    }
    await failure.run(id);
    return row.attempts>=2 ? 'failed' : 'retry';
  }

  async function claim(now) {
    // The email queue asks every second: it reads first, and takes the database's write lock only for a code to send.
    if (!(await candidate.get(now))) return null;
    return transaction(async () => {
      const row=await candidate.get(now);
      if (!row) return null;
      const contact=await associated.get(row.workspace,row.conversation);
      await sending.run(row.id);
      if (contact?.id!==row.contactId || addressFor(contact)!==row.address) {
        await finishDelivery.run('failed',row.id);
        return null;
      }
      return {id:row.id,workspace:row.workspace,address:row.address,workspaceName:row.workspaceName,
        wireId:newMessageId(delivery.from),subject:'Verify your support email address',
        body:`Your PlentyChat support verification code is ${row.code}. Enter it in Messenger to continue.`};
    });
  }

  return {open,visible,check,claim,finish:(id,error)=>finishDelivery.run(error ? 'failed' : 'sent',id)};
}
