import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openSequences } from '../sequences.mjs';

// A stand-in database that records each statement run, so the test sees which polls write.
function recordingDb(refused = new Set()) {
  const runs = [];
  const statement = sql => ({ run: async (...args) => { runs.push({ sql, args }); return { changes: refused.has(args[2]) ? 0 : 1 }; },
    get: async () => undefined, all: async () => [], iterate: async function* () {} });
  return { runs, db: { dialect: 'sqlite', prepare: statement, function() {}, together: async reads =>
    Object.fromEntries(await Promise.all(Object.entries(reads).map(async ([key, read]) => [key, await read()]))) } };
}

test('a Messenger poll writes presence at most every 15 s per contact in a process', async () => {
  const { runs, db } = recordingDb();
  const sequences = openSequences(db, async work => work(), {}, null, {}, {}, {}, {}, {}, {});
  const writes = () => runs.filter(run => run.sql.includes('sequence_messenger_presence')).map(run => run.args);
  const t = 1_800_000_000_000;
  await sequences.messengerPresence(1, 10, t);
  await sequences.messengerPresence(1, 10, t + 5_000);
  await sequences.messengerPresence(1, 10, t + 14_999);
  await sequences.messengerPresence(1, 11, t + 5_000);
  await sequences.messengerPresence(2, 10, t + 5_000);
  await sequences.messengerPresence(1, 10, t + 15_000);
  assert.deepEqual(writes(), [[1, 10, t], [1, 11, t + 5_000], [2, 10, t + 5_000], [1, 10, t + 15_000]]);
});

test('a presence write the database refused is tried again on the next poll', async () => {
  const t = 1_800_000_000_000;
  const { runs, db } = recordingDb(new Set([t]));
  const sequences = openSequences(db, async work => work(), {}, null, {}, {}, {}, {}, {}, {});
  await sequences.messengerPresence(1, 10, t);
  await sequences.messengerPresence(1, 10, t + 3_000);
  await sequences.messengerPresence(1, 10, t + 6_000);
  assert.deepEqual(runs.map(run => run.args[2]), [t, t + 3_000]);
});
