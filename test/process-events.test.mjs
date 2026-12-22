import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { channelName, openProcessEvents } from '../process-events.mjs';
import { pgChannel, pgliteChannel, pglitePool } from '../postgres-db.mjs';

const settle = () => new Promise(resolve => setTimeout(resolve, 50));

test('a process hears the others over Postgres NOTIFY, not itself', async t => {
  const pglite = await PGlite.create();
  t.after(() => pglite.close());
  const channel = pgliteChannel(pglite, pglitePool(pglite));
  const heard = { a: [], b: [] };
  const a = openProcessEvents(channel, message => heard.a.push(message));
  const b = openProcessEvents(channel, message => heard.b.push(message));
  const stops = [await a.listen(), await b.listen()];
  a.share({ kind: 'broadcast', workspace: 7, event: 'inbox', user: null, payload: { kind: 'read', id: 3 } });
  await settle();
  assert.deepEqual(heard.a, []);
  assert.equal(heard.b.length, 1);
  assert.deepEqual({ ...heard.b[0], from: undefined },
    { kind: 'broadcast', workspace: 7, event: 'inbox', user: null, payload: { kind: 'read', id: 3 }, from: undefined });
  // A message too large for NOTIFY goes without its payload.
  const warnings = [];
  const big = openProcessEvents(channel, () => {}, { log: { warn: line => warnings.push(line), error: assert.fail } });
  big.share({ kind: 'broadcast', workspace: 7, event: 'inbox', payload: { text: 'x'.repeat(9_000) } });
  await settle();
  assert.deepEqual(heard.b[1].payload, {});
  assert.match(warnings[0], /broadcast message .* bytes; it goes without its details/);
  for (const stop of stops) await stop();
  a.share({ kind: 'end-user', user: 1 });
  await settle();
  assert.equal(heard.b.length, 2);
});

test('SQLite has no channel: sharing does nothing and listening hears nothing', async () => {
  const events = openProcessEvents(null, assert.fail);
  events.share({ kind: 'recheck' });
  await (await events.listen())();
});

// pg's Client, as the channel uses it: connect, query, end, and events.
class FakeClient extends EventEmitter {
  static made = [];
  static failConnects = 0;
  constructor(options) {
    super();
    this.options = options;
    this.queries = [];
    FakeClient.made.push(this);
  }
  async connect() {
    if (FakeClient.failConnects > 0) {
      FakeClient.failConnects--;
      throw new Error('connection refused');
    }
  }
  async query(text) { this.queries.push(text); }
  async end() { this.ended = true; }
}

test('the pg channel listens on a connection of its own and connects again after a failure', async t => {
  const errors = [];
  const sent = [];
  let released = 0;
  const pool = { connect: async () => ({ query: async (text, values) => { sent.push([text, values]); }, release() { released++; } }) };
  const channel = pgChannel('postgres://example.test/bettercom', pool, { log: { error: line => errors.push(line) }, Client: FakeClient });
  await channel.notify(channelName, '{"kind":"recheck"}');
  assert.deepEqual(sent, [['SELECT pg_notify($1, $2)', [channelName, '{"kind":"recheck"}']]]);
  assert.equal(released, 1);
  const heard = [];
  let reconnected = 0;
  FakeClient.failConnects = 1;
  const stop = await channel.listen(channelName, text => heard.push(text), () => reconnected++);
  t.after(stop);
  assert.equal(FakeClient.made.length, 1);
  assert.match(errors[0], /connection refused/);
  await new Promise(resolve => setTimeout(resolve, 700));
  const second = FakeClient.made[1];
  assert.deepEqual(second.queries, [`LISTEN ${channelName}`]);
  assert.equal(second.options.options, '-c TimeZone=UTC');
  assert.equal(reconnected, 1);
  second.emit('notification', { channel: channelName, payload: 'hello' });
  second.emit('notification', { channel: 'other', payload: 'not ours' });
  assert.deepEqual(heard, ['hello']);
  // A connection that drops is replaced too.
  second.emit('error', new Error('terminating connection'));
  assert.equal(second.ended, true);
  await new Promise(resolve => setTimeout(resolve, 700));
  assert.equal(FakeClient.made.length, 3);
  assert.equal(reconnected, 2);
  await channel.close();
  assert.equal(FakeClient.made[2].ended, true);
  await assert.rejects(channel.listen('bad-name!', () => {}), /letters, digits and underscores/);
});

test('a database switch over is a warning on the pg channel, with a line when it hears again', async t => {
  const lines = [];
  const log = { error: line => lines.push(['error', line]), warn: line => lines.push(['warn', line]), info: line => lines.push(['info', line]) };
  const pool = { connect: async () => ({ query: async () => {}, release() {} }) };
  const channel = pgChannel('postgres://example.test/bettercom', pool, { log, Client: FakeClient });
  const made = FakeClient.made.length;
  const stop = await channel.listen(channelName, () => {});
  t.after(stop);
  // PlanetScale ends the connection, then its proxy refuses a new one once while the primary switches over.
  FakeClient.failConnects = 0;
  FakeClient.made[made].emit('error', Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }));
  const refuse = FakeClient.prototype.connect;
  let refused = 0;
  FakeClient.prototype.connect = async function () {
    if (refused++ === 0) throw Object.assign(new Error('no primary available for branch a1b2c3'), { code: '08006' });
  };
  t.after(() => { FakeClient.prototype.connect = refuse; });
  for (const until = Date.now() + 5_000; lines.length < 3 && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(lines.map(([level]) => level), ['warn', 'warn', 'info']);
  assert.match(lines[1][1], /no primary available/);
  assert.match(lines[2][1], /is back after \d+\.\d s/);
  // Anything else is still an error.
  FakeClient.made.at(-1).emit('error', new Error('something unexpected'));
  assert.equal(lines.at(-1)[0], 'error');
  await channel.close();
});
