import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configureDataConnectors } from '../data-connectors.mjs';
import { openStore } from '../store.mjs';

test('API-007 persists a case retry key and links only the selected account and conversation', async () => {
  const workspaceSlug = 'crm-test';
  const endpoint = 'http://127.0.0.1:46129';
  const lookupToken = 'synthetic-lookup-only';
  const writeToken = 'synthetic-write-only';
  const credentials = {
    reader: { workspace: workspaceSlug, endpoint: endpoint + '/read', token: lookupToken },
    writer: { workspace: workspaceSlug, endpoint: endpoint + '/case', token: writeToken },
  };
  const auth = configureDataConnectors({
    SUPPORT_DATA_CONNECTOR_CREDENTIALS: JSON.stringify(credentials),
    SUPPORT_CRM_CASE_CONNECTIONS: JSON.stringify({ [workspaceSlug]: { lookupCredential: 'reader', caseCredential: 'writer' } }),
  }, true);
  const attempts = [];
  const accounts = [];
  const mocked = { ...auth, lookup: async (target, json, headers) => {
    const input = JSON.parse(json);
    if (target === endpoint + '/read') {
      assert.equal(headers.Authorization === 'Bearer ' + lookupToken, true);
      accounts.push(input.email);
      return { account: { key: 'A-18', plan: 'Premier', echoed: writeToken } };
    }
    assert.equal(target, endpoint + '/case');
    assert.equal(headers.Authorization === 'Bearer ' + writeToken, true);
    attempts.push({ input, key: headers['Idempotency-Key'] });
    return { accountId: attempts.length === 1 ? 'WRONG' : input.accountId, caseId: 'CS-18' };
  } };
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' }, false, undefined, undefined, mocked);
  const workspace = await store.accounts.createWorkspace('CRM Test', 1);
  assert.equal(workspace.slug, workspaceSlug);
  const scope = await store.accounts.workspaceFor(workspace.id, 1);
  const connect = store.dataConnectors;
  assert.deepEqual((await connect.list(scope)).credentials.map(row => row.name), ['reader']);
  const mapping = [{ field: 'accountId', path: 'account.key' }, { field: 'plan', path: 'account.plan' }, { field: 'safe', path: 'account.echoed' }];
  await assert.rejects(() => connect.save(scope, 1, undefined, { name: 'Protected write lookup', endpoint: endpoint + '/case',
    credential: 'writer', inputKey: 'email', mapping }), { status: 409 });
  const reader = await connect.save(scope, 1, undefined, { name: 'Account read', endpoint: endpoint + '/read',
    credential: 'reader', inputKey: 'email', mapping });
  await connect.authorize(scope, 1, reader.id, { authorized: true, revision: reader.revision });
  const a = (await store.startChat(workspace.id, { name: 'First Contact', email: 'first@example.test', message: 'Help request' })).conversation;
  const b = (await store.startChat(workspace.id, { name: 'Other Contact', email: 'second@example.test', message: 'Other request' })).conversation;
  const write = (thread, action, input) => store.writeInboxCrm(workspace.id, thread, 1, undefined, action, input);
  const synced = await write(a.id, 'sync', { connectorId: reader.id });
  assert.deepEqual(synced.account.fields.map(row => row.value), ['A-18', 'Premier', null]);
  assert.deepEqual(accounts, ['first@example.test']);
  const caseDraft = { subject: 'Account renewal', requestId: 'crm-request-00000000000000001', accountId: 'A-18' };
  await assert.rejects(write(a.id, 'cases', { ...caseDraft, accountId: 'Different-account' }), { status: 409 });
  await assert.rejects(write(a.id, 'cases', caseDraft), { status: 502 });
  assert.equal((await store.conversation(workspace.id, a.id, 1)).crm.pending.requestId, caseDraft.requestId);
  await assert.rejects(write(b.id, 'cases', caseDraft), { status: 409 });
  const recorded = await write(a.id, 'cases', caseDraft);
  assert.equal(recorded.caseId, 'CS-18');
  assert.equal(recorded.repeated, false);
  assert.deepEqual(attempts.map(row => row.input), [{ accountId: 'A-18', subject: caseDraft.subject }, { accountId: 'A-18', subject: caseDraft.subject }]);
  assert.equal(attempts[0].key, attempts[1].key);
  assert.equal((await write(a.id, 'cases', caseDraft)).repeated, true);
  assert.equal(attempts.length, 2);
  assert.equal((await store.conversation(workspace.id, b.id, 1)).crm.cases.length, 0);
});
