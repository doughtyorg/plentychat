import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeValue, formatSize, objectFromPairs, pickPath, previewOnly, responseFields, rowsFromSchema, schemaFromRows, unusedInputs,
} from '../public/ai-action-editor.js';

const row = overrides => ({ name: '', type: 'string', description: '', required: false, choices: [], ...overrides });

test('data input rows round-trip through the JSON schema, with choices as an enum', () => {
  const schema = schemaFromRows([
    row({ name: 'resource', type: 'choice', description: 'What to look up.', required: true, choices: ['orders', 'account'] }),
    row({ name: 'limit', type: 'integer', description: 'How many.' }),
    row({ name: '  ' }),
  ]);
  assert.deepEqual(schema, {
    type: 'object',
    properties: {
      resource: { type: 'string', description: 'What to look up.', enum: ['orders', 'account'] },
      limit: { type: 'integer', description: 'How many.' },
    },
    required: ['resource'],
  });
  assert.deepEqual(rowsFromSchema(schema), [
    row({ name: 'resource', type: 'choice', description: 'What to look up.', required: true, choices: ['orders', 'account'] }),
    row({ name: 'limit', type: 'integer', description: 'How many.' }),
  ]);
});

test('data input rows reject missing names, duplicates and empty choice lists', () => {
  assert.throws(() => schemaFromRows([row({ description: 'No name' })]), /Give each data input a name/);
  assert.throws(() => schemaFromRows([row({ name: 'a' }), row({ name: 'a' })]), /unique name/);
  assert.throws(() => schemaFromRows([row({ name: 'status', type: 'choice' })]), /List the choices for status/);
  assert.deepEqual(Object.keys(schemaFromRows([row({ name: '__proto__' })]).properties), ['__proto__']);
});

test('key-value pairs become an object and refuse blank or repeated keys', () => {
  assert.deepEqual(objectFromPairs([{ key: ' resource ', value: '{{resource}}' }, { key: '', value: '' }], 'parameter'), { resource: '{{resource}}' });
  assert.throws(() => objectFromPairs([{ key: '', value: 'x' }], 'header'), /Give each header a key/);
  assert.throws(() => objectFromPairs([{ key: 'Accept', value: 'a' }, { key: 'accept', value: 'b' }], 'header'), /unique key/);
});

test('inputs the request never mentions are reported', () => {
  assert.deepEqual(unusedInputs(['resource', 'status', 'order'], ['https://x.test/{{order}}', 'resource', '{{ status }}']), ['resource', 'status']);
  assert.deepEqual(unusedInputs(['resource'], ['{"r":"{{resource}}"}']), []);
});

test('response paths follow the server rules', () => {
  const data = { orders: [{ name: '#1' }], meta: { total: 1 } };
  assert.equal(pickPath(data, 'orders.0.name'), '#1');
  assert.equal(pickPath(data, 'meta.total'), 1);
  assert.equal(pickPath(data, 'orders.3'), null);
  assert.equal(pickPath(data, 'missing.key'), null);
  assert.equal(pickPath(data, ''), data);
});

test('response fields list top-level values and one level into objects, with sizes', () => {
  const rows = responseFields({ resource: 'orders', orders: [1, 2], meta: { total: 2 }, empty: {} }, 'data');
  assert.deepEqual(rows.map(r => [r.path, r.size]), [['data.resource', 6], ['data.orders', 5], ['data.meta.total', 1], ['data.empty', 2]]);
  assert.deepEqual(responseFields([1, 2]), []);
  assert.equal(describeValue([1]), 'Array (1 item)');
  assert.equal(describeValue(null), 'null');
  assert.equal(formatSize(999), '999 B');
  assert.equal(formatSize(1500), '1.5 KB');
  assert.equal(formatSize(24_000), '24 KB');
});

test('actions that need a customer, confirmation, a lookup or a procedure are only previewed', () => {
  assert.equal(previewOnly({ identityMode: 'none' }), false);
  assert.equal(previewOnly({ identityMode: 'signed' }), true);
  assert.equal(previewOnly({ identityMode: 'none', requireConfirmation: true }), true);
  assert.equal(previewOnly({ identityMode: 'none', resultBindings: [{}] }), true);
  assert.equal(previewOnly({ identityMode: 'none', procedureId: 4 }), true);
  assert.equal(previewOnly(null), false);
});
