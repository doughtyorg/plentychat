import { configureWebhookDelivery } from './webhook-delivery.mjs';
import { createHash } from 'node:crypto';

const identifier = /^[A-Za-z][\w-]{0,49}$/;
const segment = /^(?:[A-Za-z][\w-]{0,49}|0|[1-9]\d{0,4})$/;
const forbidden = new Set(['constructor', 'prototype', '__proto__']);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function configureDataConnectors(env, demo) {
  const transport = configureWebhookDelivery(env.SUPPORT_DATA_CONNECTOR_HOSTS, demo);
  let config;
  try { config = JSON.parse(env.SUPPORT_DATA_CONNECTOR_CREDENTIALS || '{}'); }
  catch { throw new Error('Provide valid JSON for SUPPORT_DATA_CONNECTOR_CREDENTIALS.'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Provide a JSON object for SUPPORT_DATA_CONNECTOR_CREDENTIALS.');
  const credentials = new Map();
  for (const [name, value] of Object.entries(config)) {
    const { workspace, endpoint, token } = value ?? {};
    const destination = transport.accept(endpoint);
    if (!identifier.test(name) || typeof workspace !== 'string' || !/^[a-z0-9-]{1,70}$/.test(workspace) || !destination ||
        (demo && destination.protocol !== 'http:') || typeof token !== 'string' || !/^[\x21-\x7e]{8,1024}$/.test(token))
      throw new Error('Configure each data connector credential with an approved endpoint, workspace slug and valid bearer token.');
    credentials.set(name, { workspace, endpoint: destination.href, token });
  }
  let raw;
  try { raw = JSON.parse(env.SUPPORT_CRM_CASE_CONNECTIONS || '{}'); }
  catch { throw new Error('Provide valid JSON for SUPPORT_CRM_CASE_CONNECTIONS.'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Provide a JSON object for SUPPORT_CRM_CASE_CONNECTIONS.');
  const crm = new Map();
  for (const [workspace, entry] of Object.entries(raw)) {
    const { lookupCredential, caseCredential, accountField = 'accountId' } = entry ?? {};
    const lookup = credentials.get(lookupCredential);
    const writer = credentials.get(caseCredential);
    if (!lookup || !writer || lookup.workspace !== workspace || writer.workspace !== workspace || lookup.endpoint === writer.endpoint ||
        typeof accountField !== 'string' || !identifier.test(accountField) || forbidden.has(accountField))
      throw new Error('Each CRM connection needs separate approved lookup and case endpoints in one workspace and a valid mapped account field.');
    const receiver = createHash('sha256').update(writer.endpoint).digest('hex');
    crm.set(workspace, { lookupCredential, accountField, lookup, writer, receiver });
  }
  return { credentials, accept: transport.accept, lookup: transport.lookupJSON, crm };
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {ReturnType<typeof import('./data-connectors.mjs').configureDataConnectors>} authorization
 */
export function openDataConnectors(db, transaction, authorization, audit) {
  const fields = `id,name,endpoint,credential,input_key AS inputKey,field_mapping AS mapping,
    authorized_at AS authorizedAt,revision`;
  const list = db.prepare(`SELECT ${fields} FROM workspace_data_connectors WHERE workspace_id=? ORDER BY name COLLATE NOCASE,id`);
  const one = db.prepare(`SELECT ${fields} FROM workspace_data_connectors WHERE workspace_id=? AND id=?`);
  const create = db.prepare(`INSERT INTO workspace_data_connectors(workspace_id,name,endpoint,credential,input_key,field_mapping)
    VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,name COLLATE NOCASE) DO NOTHING RETURNING id`);
  const replace = db.prepare(`UPDATE workspace_data_connectors SET name=?,endpoint=?,credential=?,input_key=?,field_mapping=?,
    revision=revision+1,authorized_at=NULL,authorized_by=NULL WHERE workspace_id=? AND id=?`);
  const duplicate = db.prepare('SELECT id FROM workspace_data_connectors WHERE workspace_id=? AND name=? COLLATE NOCASE');
  const permission = db.prepare(`UPDATE workspace_data_connectors SET authorized_at=?,authorized_by=?,revision=revision+1
    WHERE workspace_id=? AND id=?`);
  const remove = db.prepare('DELETE FROM workspace_data_connectors WHERE workspace_id=? AND id=?');

  const allowed = workspace => workspace.environment !== 'developer';
  const crmBinding = workspace => allowed(workspace) ? authorization.crm?.get(workspace.slug) : null;
  const available = workspace => allowed(workspace) ? [...authorization.credentials].flatMap(([name, record]) =>
    record.workspace === workspace.slug && record.endpoint !== crmBinding(workspace)?.writer.endpoint ? [{ name, endpoint: record.endpoint }] : []) : [];
  const serialize = row => ({ ...row, mapping: JSON.parse(row.mapping) });

  async function get(workspace, id) {
    const row = await one.get(workspace.id, id);
    if (!row) fail(404, 'This data connector is unavailable.');
    return row;
  }

  async function editable(workspace, id, revision) {
    const row = await get(workspace, id);
    if (row.revision !== revision) fail(412, 'This connector changed. Reload the builder to continue.');
    return row;
  }

  function approved(workspace, name, endpoint) {
    const credential = typeof name === 'string' && authorization.credentials.get(name);
    if (!allowed(workspace) || !credential || credential.workspace !== workspace.slug || credential.endpoint !== endpoint ||
      credential.endpoint === crmBinding(workspace)?.writer.endpoint)
      fail(409, 'Choose an approved credential bound to this workspace and endpoint.');
    return credential;
  }

  async function save(workspace, actor, id, input) {
    const { name, endpoint, credential, inputKey, mapping, revision } = input;
    const target = authorization.accept(endpoint)?.href;
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || typeof inputKey !== 'string' || !identifier.test(inputKey) || forbidden.has(inputKey) ||
        !Array.isArray(mapping) || !mapping.length || mapping.length > 10) fail(400, 'Enter a name, input key, and one to ten output fields.');
    approved(workspace, credential, target);
    const keys = new Set();
    const fields = mapping.map(entry => {
      const { field, path } = entry ?? {};
      const parts = typeof path === 'string' ? path.split('.') : [];
      if (typeof field !== 'string' || !identifier.test(field) || forbidden.has(field) || keys.has(field) || !parts.length || parts.length > 6 ||
          parts.some(part => !segment.test(part) || forbidden.has(part))) fail(400, 'Use distinct output names and valid dot-separated JSON paths.');
      keys.add(field);
      return { field, path };
    });
    return transaction(async () => {
      let connector = id;
      if (id === undefined) {
        if ((await list.all(workspace.id)).length >= 20) fail(409, 'This workspace has reached its twenty connector limit.');
        connector = (await create.get(workspace.id, name.trim(), target, credential, inputKey, JSON.stringify(fields)))?.id;
        if (!connector) fail(409, 'A connector already uses this name.');
      } else {
        await editable(workspace, id, revision);
        const prior = await duplicate.get(workspace.id, name.trim());
        if (prior && prior.id !== id) fail(409, 'A connector already uses this name.');
        await replace.run(name.trim(), target, credential, inputKey, JSON.stringify(fields), workspace.id, id);
      }
      await audit(workspace.id, actor, id === undefined ? 'Created data connector' : 'Edited data connector', name.trim(), 'Authorization required');
      return serialize(await get(workspace, connector));
    });
  }

  async function authorize(workspace, actor, id, { authorized, revision }, now = Date.now()) {
    if (typeof authorized !== 'boolean') fail(400, 'Choose whether to authorize this lookup.');
    return transaction(async () => {
      const row = await editable(workspace, id, revision);
      if (authorized) approved(workspace, row.credential, row.endpoint);
      await permission.run(authorized ? now : null, authorized ? actor : null, workspace.id, id);
      await audit(workspace.id, actor, authorized ? 'Authorized data connector' : 'Revoked data connector authorization', row.name, new URL(row.endpoint).hostname);
      return serialize(await get(workspace, id));
    });
  }

  async function test(workspace, id, { value, revision }) {
    const row = await editable(workspace, id, revision);
    if (!row.authorizedAt) fail(409, 'Authorize this connector before running a test.');
    if (typeof value !== 'string' || !value.trim() || value.length > 300) fail(400, 'Enter a test lookup value of up to 300 characters.');
    const { token } = approved(workspace, row.credential, row.endpoint);
    let response;
    try {
      response = await authorization.lookup(row.endpoint, JSON.stringify({ [row.inputKey]: value.trim() }), { Authorization: 'Bearer ' + token });
    } catch {
      fail(502, 'The approved endpoint did not return a usable JSON response.');
    }
    await editable(workspace, id, revision);
    const fields = JSON.parse(row.mapping).map(({ field, path }) => {
      const result = path.split('.').reduce((item, key) => item && typeof item === 'object' && Object.hasOwn(item, key) ? item[key] : undefined, response);
      if (typeof result === 'string') return { field, value: result.includes(token) ? null : result.slice(0, 1_000) };
      return { field, value: typeof result === 'boolean' || typeof result === 'number' ? result : null };
    });
    return { fields };
  }

  async function crmOptions(workspace) {
    const binding = crmBinding(workspace);
    if (!binding) return [];
    return (await list.all(workspace.id)).filter(row => row.authorizedAt && row.credential === binding.lookupCredential &&
      row.endpoint === binding.lookup.endpoint && JSON.parse(row.mapping).some(field => field.field === binding.accountField))
      .map(({ id, name, revision }) => ({ id, name, revision }));
  }

  async function crmLookup(workspace, id, email) {
    const binding = crmBinding(workspace);
    const row = (await crmOptions(workspace)).find(option => option.id === id);
    if (!binding || !row) fail(409, 'Authorize a CRM account lookup with the configured account field.');
    const { fields } = await test(workspace, id, { value: email, revision: row.revision });
    const approvedFields = fields.map(entry => typeof entry.value === 'string' && entry.value.includes(binding.writer.token)
      ? { ...entry, value: null } : entry);
    return { revision: row.revision, fields: approvedFields, accountId: approvedFields.find(entry => entry.field === binding.accountField)?.value };
  }

  async function crmCase(workspace, receiver, deliveryKey, payload) {
    const binding = crmBinding(workspace);
    if (!binding || binding.receiver !== receiver) fail(409, 'This case receiver is unavailable.');
    let response;
    try {
      response = await authorization.lookup(binding.writer.endpoint, JSON.stringify(payload),
        { Authorization: 'Bearer ' + binding.writer.token, 'Idempotency-Key': deliveryKey });
    } catch {
      fail(502, 'The approved case receiver did not return a usable response. Retry this same request.');
    }
    const caseId = response?.caseId;
    if (typeof caseId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(caseId) ||
      caseId.includes(binding.writer.token) || caseId.includes(binding.lookup.token) || response?.accountId !== payload.accountId)
      fail(502, 'The case receiver did not confirm the requested account.');
    return caseId;
  }

  return { list: async workspace => ({ connectors: (await list.all(workspace.id)).map(serialize), credentials: available(workspace) }), save, authorize, test,
    crmOptions, crmLookup, crmCase, crmReceiver: workspace => crmBinding(workspace)?.receiver,
    remove: (workspace, actor, id, revision) => transaction(async () => {
      const row = await editable(workspace, id, revision);
      await remove.run(workspace.id, id);
      await audit(workspace.id, actor, 'Removed data connector', row.name, 'Connector removed');
    }),
  };
}
