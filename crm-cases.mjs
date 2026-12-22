import { createHash, randomUUID } from 'node:crypto';

const recordKey = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const requestKey = /^[A-Za-z0-9_-]{16,80}$/;
const latest = () => new Date().toISOString();
const emailHash = email => createHash('sha256').update(email.trim().toLowerCase()).digest('base64url');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./data-connectors.mjs').openDataConnectors>} connectors
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openCrmCases(db, transaction, connectors, audit) {
  const snapshot = db.prepare(`SELECT connector_id AS connectorId,connector_revision AS revision,email_hash AS emailHash,
    account_id AS accountId,fields,synced_at AS syncedAt FROM crm_account_snapshots WHERE workspace_id=? AND contact_id=?`);
  const save = db.prepare(`INSERT INTO crm_account_snapshots(workspace_id,contact_id,connector_id,connector_revision,email_hash,account_id,fields,synced_at)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(workspace_id,contact_id) DO UPDATE SET connector_id=excluded.connector_id,connector_revision=excluded.connector_revision,
      email_hash=excluded.email_hash,account_id=excluded.account_id,fields=excluded.fields,synced_at=excluded.synced_at`);
  const request = db.prepare(`SELECT contact_id AS contactId,conversation_id AS thread,actor_id AS actor,delivery_key AS deliveryKey,
    account_id AS accountId,subject,receiver,case_id AS caseId,created_at AS createdAt FROM crm_linked_cases WHERE workspace_id=? AND request_id=?`);
  const reserve = db.prepare(`INSERT INTO crm_linked_cases(workspace_id,contact_id,conversation_id,actor_id,request_id,delivery_key,account_id,subject,receiver)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  const complete = db.prepare('UPDATE crm_linked_cases SET case_id=?,created_at=? WHERE workspace_id=? AND request_id=? AND case_id IS NULL');
  const cases = db.prepare(`SELECT account_id AS accountId,subject,case_id AS caseId,created_at AS createdAt FROM crm_linked_cases
    WHERE workspace_id=? AND contact_id=? AND conversation_id=? AND case_id IS NOT NULL ORDER BY created_at DESC LIMIT 25`);
  const pending = db.prepare(`SELECT request_id AS requestId,subject FROM crm_linked_cases WHERE workspace_id=? AND
    contact_id=? AND conversation_id=? AND actor_id=? AND account_id=? AND case_id IS NULL ORDER BY rowid DESC LIMIT 1`);
  const inFlight = new Set();

  async function current(workspace, contact, email, available) {
    const row = await snapshot.get(workspace, contact);
    if (row && typeof email === 'string' && row.emailHash === emailHash(email) &&
        available.some(entry => entry.id === row.connectorId && entry.revision === row.revision)) return row;
    return null;
  }

  async function card(workspace, contact, thread, email, canManage, actor) {
    const available = await connectors.crmOptions(workspace);
    const row = await current(workspace.id, contact, email, available);
    const links = await cases.all(workspace.id, contact, thread);
    if (!row && !links.length && !(canManage && available.length)) return null;
    const draft = canManage && row && (await pending.get(workspace.id, contact, thread, actor, row.accountId));
    return { canManage, connectors: canManage ? available : [], cases: links, ...(draft && { pending: draft }),
      account: row ? { accountId: row.accountId, fields: JSON.parse(row.fields), syncedAt: row.syncedAt } : null };
  }

  async function sync(workspace, { contact, email, actor, thread }, input, confirmScope) {
    if (typeof email !== 'string' || !email.trim())
      fail(400, 'Add an email to the selected contact before syncing their CRM account.');
    if (!Number.isSafeInteger(input?.connectorId) || input.connectorId < 1) fail(400, 'Choose an authorized account lookup.');
    const account = await connectors.crmLookup(workspace, input.connectorId, email);
    if (typeof account.accountId !== 'string' || !recordKey.test(account.accountId))
      fail(404, 'The CRM did not return a valid account for this contact.');
    return transaction(async () => {
      await confirmScope();
      const available = await connectors.crmOptions(workspace);
      if (!available.some(entry => entry.id === input.connectorId && entry.revision === account.revision))
        fail(409, 'The account lookup changed. Refresh the connector and try again.');
      await save.run(workspace.id, contact, input.connectorId, account.revision, emailHash(email), account.accountId, JSON.stringify(account.fields), latest());
      await audit(workspace.id, actor, 'Synced CRM account', 'Account ' + account.accountId, 'Conversation #' + thread);
      return card(workspace, contact, thread, email, true, actor);
    });
  }

  async function create(workspace, { contact, email, actor, thread }, input, confirmScope) {
    const { requestId, accountId: expectedAccount } = input ?? {};
    const subject = typeof input?.subject === 'string' ? input.subject.trim() : '';
    if (!requestKey.test(typeof requestId === 'string' ? requestId : '') || typeof expectedAccount !== 'string' || !recordKey.test(expectedAccount) ||
      !subject || subject.length > 180 || /[\x00-\x1f\x7f]/.test(subject))
      fail(400, 'Enter a case subject and a valid request identifier.');
    const prepared = await transaction(async () => {
      await confirmScope();
      const previous = await request.get(workspace.id, requestId);
      if (previous && (previous.contactId !== contact || previous.thread !== thread || previous.actor !== actor || previous.subject !== subject ||
        previous.accountId !== expectedAccount))
        fail(409, 'This case request identifier is already in use.');
      if (previous?.caseId) return previous;
      const available = await connectors.crmOptions(workspace);
      const account = await current(workspace.id, contact, email, available);
      if (!account) fail(409, 'Sync the selected contact’s CRM account before creating a case.');
      if (account.accountId !== expectedAccount) fail(409, 'The synced account changed. Reopen the case form before creating it.');
      const receiver = connectors.crmReceiver(workspace);
      if (!receiver || previous && (previous.receiver !== receiver || previous.accountId !== account.accountId))
        fail(409, 'The account or receiver changed for this request.');
      if (previous) return previous;
      const deliveryKey = randomUUID();
      await reserve.run(workspace.id, contact, thread, actor, requestId, deliveryKey, account.accountId, subject, receiver);
      return { accountId: account.accountId, receiver, deliveryKey };
    });
    if (prepared.caseId) return { caseId: prepared.caseId, repeated: true, card: await card(workspace, contact, thread, email, true, actor) };
    if (inFlight.has(prepared.deliveryKey)) fail(409, 'This request is already in progress.');
    inFlight.add(prepared.deliveryKey);
    try {
      const caseId = await connectors.crmCase(workspace, prepared.receiver, prepared.deliveryKey, { accountId: prepared.accountId, subject });
      await transaction(async () => {
        if ((await complete.run(caseId, latest(), workspace.id, requestId)).changes !== 1) fail(409, 'This case request is no longer available.');
        await audit(workspace.id, actor, 'Created linked CRM case', 'Case ' + caseId, 'Account ' + prepared.accountId + ' · Conversation #' + thread);
      });
      await confirmScope();
      return { caseId, repeated: false, card: await card(workspace, contact, thread, email, true, actor) };
    } finally { inFlight.delete(prepared.deliveryKey); }
  }

  return { card, sync, create };
}
