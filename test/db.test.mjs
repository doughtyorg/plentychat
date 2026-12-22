import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openSqliteDatabase } from '../db.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

function open(options) {
  const connection = new DatabaseSync(':memory:');
  connection.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, n INTEGER NOT NULL DEFAULT 0)');
  return { connection, db: openSqliteDatabase(connection, { strict: true, ...options }) };
}

const names = async db => (await db.all('SELECT name FROM items ORDER BY id')).map(row => row.name);

test('queries return promises with the same results as node:sqlite', async () => {
  const { db } = open();
  const insert = db.prepare('INSERT INTO items (name) VALUES (?) RETURNING id');
  assert.equal(db.dialect, 'sqlite');
  assert.deepEqual({ ...await insert.get('a') }, { id: 1 });
  assert.equal((await db.run('INSERT INTO items (name) VALUES (?)', 'b')).changes, 1);
  assert.deepEqual(await names(db), ['a', 'b']);
  assert.equal(await db.get('SELECT name FROM items WHERE id = ?', 99), undefined);
  assert.deepEqual({ ...await db.get('SELECT name FROM items WHERE name = $name', { $name: 'b' }) }, { name: 'b' });
  await assert.rejects(db.run('INSERT INTO items (name) VALUES (?)', 'a'), /UNIQUE/);
  await db.exec("INSERT INTO items (name) VALUES ('c'); INSERT INTO items (name) VALUES ('d')");
  assert.deepEqual(await names(db), ['a', 'b', 'c', 'd']);
});

test('a transaction commits on success and rolls back on an error', async () => {
  const { db } = open();
  assert.equal(await db.transaction(async () => {
    assert.equal(db.inTransaction, true);
    await db.run("INSERT INTO items (name) VALUES ('kept')");
    return 'value';
  }), 'value');
  assert.equal(db.inTransaction, false);
  await assert.rejects(db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('dropped')");
    throw new Error('stop');
  }), /stop/);
  assert.deepEqual(await names(db), ['kept']);
});

test('a nested transaction is a savepoint: its rollback keeps the outer work', async () => {
  const { db } = open();
  await db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('outer')");
    await assert.rejects(db.transaction(async () => {
      await db.run("INSERT INTO items (name) VALUES ('inner')");
      await db.transaction(async () => db.run("INSERT INTO items (name) VALUES ('innermost')"));
      throw new Error('undo inner');
    }), /undo inner/);
    await db.transaction(async () => db.run("INSERT INTO items (name) VALUES ('second')"));
  });
  assert.deepEqual(await names(db), ['outer', 'second']);
  // An error that leaves the outer transaction rolls everything back, savepoints included.
  await assert.rejects(db.transaction(async () => {
    await db.transaction(async () => db.run("INSERT INTO items (name) VALUES ('gone')"));
    throw new Error('undo all');
  }), /undo all/);
  assert.deepEqual(await names(db), ['outer', 'second']);
});

test('two overlapping requests never interleave inside one transaction', async () => {
  const { db } = open();
  const order = [];
  let enterB;
  const bMayStart = new Promise(resolve => { enterB = resolve; });
  // Request A opens a transaction and yields in the middle of it; request B writes meanwhile.
  const a = db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('a1')");
    order.push('a1');
    enterB();
    await tick();
    await tick();
    await db.run("INSERT INTO items (name) VALUES ('a2')");
    order.push('a2');
    throw new Error('A fails');
  });
  await bMayStart;
  const b = (async () => {
    // B's write waits for A's transaction instead of joining it, so A's rollback can't undo it.
    await db.run("INSERT INTO items (name) VALUES ('b')");
    order.push('b');
    return names(db);
  })();
  await assert.rejects(a, /A fails/);
  assert.deepEqual(await b, ['b']);
  assert.deepEqual(order, ['a1', 'a2', 'b']);
});

test('a read from another request never sees a transaction\'s uncommitted writes', async () => {
  const { db } = open();
  // The read is started from outside the transaction (as another request would be), while it is open.
  for (const fails of [false, true]) {
    let startRead;
    const reading = new Promise(resolve => { startRead = resolve; }).then(() => db.all('SELECT name FROM items ORDER BY id'));
    await db.transaction(async () => {
      await db.run('INSERT INTO items (name) VALUES (?)', fails ? 'rolled back' : 'committed');
      startRead();
      await tick();
      if (fails) throw new Error('stop');
    }).catch(error => assert.match(error.message, /stop/));
    assert.deepEqual((await reading).map(row => row.name), ['committed']);
  }
});

test('two transactions run one after the other, each on its own', async () => {
  const { db } = open();
  const order = [];
  const run = name => db.transaction(async () => {
    order.push(name + ' begin');
    await db.run('INSERT INTO items (name) VALUES (?)', name);
    await tick();
    order.push(name + ' end');
  });
  await Promise.all([run('x'), run('y'), run('z')]);
  assert.deepEqual(order, ['x begin', 'x end', 'y begin', 'y end', 'z begin', 'z end']);
});

test('sibling savepoints and the parent\'s queries take turns inside one transaction', async () => {
  const { db } = open();
  await db.transaction(async () => {
    const inner = name => db.transaction(async () => {
      await db.run('INSERT INTO items (name) VALUES (?)', name + '1');
      await tick();
      await db.run('INSERT INTO items (name) VALUES (?)', name + '2');
      if (name === 'q') throw new Error('q fails');
    });
    const results = await Promise.allSettled([inner('p'), inner('q'), db.run("INSERT INTO items (name) VALUES ('parent')")]);
    assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected', 'fulfilled']);
  });
  // q's rollback removed only q's rows: p's savepoint had ended, and the parent's insert waited for q's to end.
  assert.deepEqual(await names(db), ['p1', 'p2', 'parent']);
});

test('a transaction waits for its unawaited queries before it commits', async () => {
  const { db } = open();
  await db.transaction(async () => {
    void db.transaction(async () => {
      await tick();
      await db.run("INSERT INTO items (name) VALUES ('late')");
    });
  });
  assert.deepEqual(await names(db), ['late']);
});

test('a query started inside a transaction that runs after it ended runs on its own', async () => {
  const { db } = open();
  let later;
  await db.transaction(async () => {
    // Like a timer or background job the transaction scheduled.
    later = (async () => {
      await tick();
      assert.equal(db.inTransaction, false);
      await db.run("INSERT INTO items (name) VALUES ('scheduled')");
      // It can open its own transaction too.
      await db.transaction(async () => db.run("INSERT INTO items (name) VALUES ('own transaction')"));
    })();
    await db.run("INSERT INTO items (name) VALUES ('inside')");
  });
  await later;
  assert.deepEqual(await names(db), ['inside', 'scheduled', 'own transaction']);
});

test('strict mode: a query result read without await throws', async () => {
  const { db } = open();
  const pending = db.get('SELECT 1 AS one');
  assert.throws(() => pending.one, /without await/);
  assert.throws(() => JSON.stringify({ pending }), /without await/);
  assert.throws(() => `${pending}`, /without await/);
  assert.deepEqual({ ...await pending }, { one: 1 });
});

test('a slow transaction is logged with how many queries waited for it', async () => {
  const warnings = [];
  const { db } = open({ slowTransactionMs: 0, log: { warn: message => warnings.push(message), error() {} } });
  const done = db.transaction(async () => {
    await tick();
  });
  const waiting = db.get('SELECT 1');
  await Promise.all([done, waiting]);
  assert.match(warnings[0], /transaction stayed open \d+ ms; 1 queries waited/);
});

test('a snapshot reads one commit while other writes wait for it', async () => {
  const { db } = open();
  await db.run("INSERT INTO items (name) VALUES ('a')");
  let startWrite;
  const writing = new Promise(resolve => { startWrite = resolve; }).then(() => db.run("INSERT INTO items (name) VALUES ('b')"));
  const [before, after] = await db.snapshot(async () => {
    const first = await names(db);
    startWrite();
    await tick();
    return [first, await names(db)];
  });
  await writing;
  // The async write waited for the snapshot to end.
  assert.deepEqual([before, after], [['a'], ['a']]);
  assert.deepEqual(await names(db), ['a', 'b']);
  // Inside a transaction it reads that transaction's own writes.
  await db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('d')");
    assert.deepEqual(await db.snapshot(() => names(db)), ['a', 'b', 'd']);
  });
});

test('outside strict mode a query returns a plain promise', async () => {
  const { db } = open({ strict: false });
  const pending = db.get('SELECT 1 AS one');
  assert.equal(/** @type {any} */ (pending).one, undefined);
  assert.equal((await pending).one, 1);
});

test('in strict mode any promise sent as JSON or used as text throws', () => {
  openSqliteDatabase(new DatabaseSync(':memory:'), { strict: true });
  // Typed as any, as a promise from an untyped parameter would be: check:async can't see it, strict mode can.
  const pending = /** @type {any} */ ((async () => 1)());
  assert.throws(() => JSON.stringify({ count: pending }), /serialized as JSON/);
  assert.throws(() => 'count: ' + pending, /used as text or a number/);
  assert.throws(() => `${pending}`, /used as text or a number/);
  assert.equal(JSON.stringify({ count: 1 }), '{"count":1}');
});

test('a transaction that carries on after a failed query throws under strict checks, as it would fail on Postgres', async () => {
  const { db } = open();
  // The failed insert is caught and the transaction goes on: on Postgres every later query in it would fail.
  await assert.rejects(db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('a')");
    await db.run("INSERT INTO items (name) VALUES ('a')").catch(() => {});
    await db.run("INSERT INTO items (name) VALUES ('b')");
  }), /A query failed inside this transaction and the transaction carried on: UNIQUE constraint failed/);
  // Its commit too, with no query after the failed one.
  await assert.rejects(db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('a')");
    await db.run("INSERT INTO items (name) VALUES ('a')").catch(() => {});
  }), /carried on/);
  assert.deepEqual(await names(db), []);
  // A failed query that ends its savepoint leaves the transaction around it as it was.
  await db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('a')");
    await db.transaction(async () => db.run("INSERT INTO items (name) VALUES ('a')")).catch(() => {});
    await db.run("INSERT INTO items (name) VALUES ('b')");
  });
  assert.deepEqual(await names(db), ['a', 'b']);
  // Outside a transaction a failed query ends nothing.
  await db.run("INSERT INTO items (name) VALUES ('a')").catch(() => {});
  await db.run("INSERT INTO items (name) VALUES ('c')");
  assert.deepEqual(await names(db), ['a', 'b', 'c']);
});

test('attempt: work whose failed query is caught undoes only itself under strict checks, and changes nothing in production', async () => {
  const importAll = db => db.transaction(async () => {
    const failed = [];
    for (const [index, name] of ['a', 'b', 'a', 'c'].entries()) {
      try {
        await db.attempt(async () => {
          await db.run('INSERT INTO items (name, n) VALUES (?, 1)', `${name}-log-${index}`);
          await db.run('INSERT INTO items (name) VALUES (?)', name);
        });
      } catch (error) {
        failed.push(error.message);
      }
    }
    return failed;
  });
  const strict = open().db;
  assert.deepEqual(await importAll(strict), ['UNIQUE constraint failed: items.name']);
  assert.deepEqual(await names(strict), ['a-log-0', 'a', 'b-log-1', 'b', 'c-log-3', 'c']);
  // Production SQLite keeps what the failed work wrote before it failed, as it always has.
  const production = open({ strict: false }).db;
  assert.deepEqual(await importAll(production), ['UNIQUE constraint failed: items.name']);
  assert.deepEqual(await names(production), ['a-log-0', 'a', 'b-log-1', 'b', 'a-log-2', 'c-log-3', 'c']);
  // Outside a transaction attempt only runs the work.
  assert.equal(await strict.attempt(async () => strict.inTransaction), false);
});

test('attempt tells its caller when it undid the work, and an error raised before a statement ran ends nothing', async () => {
  const { db } = open();
  const undone = [];
  await db.transaction(async () => {
    await db.attempt(() => db.run("INSERT INTO items (name) VALUES ('a')"), () => undone.push('first'));
    await db.attempt(() => db.run("INSERT INTO items (name) VALUES ('a')"), () => undone.push('second')).catch(() => {});
    await db.attempt(async () => { throw new Error('not the database'); }, () => undone.push('third')).catch(() => {});
    // A value node:sqlite can't bind fails before the statement runs: the transaction goes on.
    await assert.rejects(db.run('INSERT INTO items (name) VALUES (?)', Symbol('x')));
    await db.run("INSERT INTO items (name) VALUES ('b')");
  });
  assert.deepEqual(undone, ['second', 'third']);
  assert.deepEqual(await names(db), ['a', 'b']);
  // Where nothing is undone (production SQLite) nothing is reported.
  const production = open({ strict: false }).db;
  await production.transaction(async () => {
    await production.attempt(() => production.run("INSERT INTO items (name) VALUES ('a')"));
    await production.attempt(() => production.run("INSERT INTO items (name) VALUES ('a')"), () => undone.push('production')).catch(() => {});
  });
  assert.deepEqual(undone, ['second', 'third']);
});

test('together: on SQLite and inside a transaction the reads run in the order given, and answer under their names', async () => {
  const { db } = open();
  await db.run("INSERT INTO items (name) VALUES ('a'), ('b')");
  const order = [];
  const read = (name, value) => async () => {
    order.push(name + ' starts');
    const row = await db.get('SELECT name FROM items WHERE name = ?', value);
    order.push(name + ' ends');
    return row.name;
  };
  assert.deepEqual(await db.together({ first: read('first', 'a'), second: read('second', 'b') }), { first: 'a', second: 'b' });
  assert.deepEqual(order, ['first starts', 'first ends', 'second starts', 'second ends']);
  order.length = 0;
  await db.transaction(() => db.together({ first: read('first', 'a'), second: read('second', 'b') }));
  assert.deepEqual(order, ['first starts', 'first ends', 'second starts', 'second ends']);
});

// A pg pool stand-in whose queries answer when `answer()` is called, counting how many wait at once.
function heldPool() {
  const waiting = [];
  let inFlight = 0, most = 0;
  const pool = {
    async connect() {
      return {
        async query(config) {
          const text = typeof config === 'string' ? config : config.text;
          if (!/^select \$1/i.test(text)) return { rows: [], rowCount: 0 };
          inFlight++; most = Math.max(most, inFlight);
          const value = config.values[0];
          await new Promise(resolve => waiting.push(resolve));
          inFlight--;
          if (value === 'fail') throw Object.assign(new Error('read failed'), { code: '22000' });
          return { rows: [{ v: value }], rowCount: 1 };
        },
        release() {},
      };
    },
    end: async () => {},
  };
  const answer = async () => {
    while (!waiting.length) await tick();
    waiting.shift()();
    await tick();
  };
  return { pool, answer, most: () => most, inFlight: () => inFlight };
}

test('together: on Postgres outside a transaction the reads run at the same time', async () => {
  const { openDatabase } = await import('../db.mjs');
  const { poolDriver } = await import('../postgres-db.mjs');
  const held = heldPool();
  const db = openDatabase(poolDriver(held.pool), { strict: true });
  const read = value => () => db.get('SELECT ? AS v', value);
  const reading = db.together({ a: read(1), b: read(2), c: read(3) });
  for (let i = 0; i < 3; i++) await held.answer();
  assert.deepEqual(await reading, { a: { v: 1 }, b: { v: 2 }, c: { v: 3 } });
  assert.equal(held.most(), 3);
});

test('together: on Postgres a failed read fails the whole, only after the others have ended', async () => {
  const { openDatabase } = await import('../db.mjs');
  const { poolDriver } = await import('../postgres-db.mjs');
  const held = heldPool();
  const db = openDatabase(poolDriver(held.pool), { strict: true });
  const read = value => () => db.get('SELECT ? AS v', value);
  let settled = false;
  const outcome = db.together({ a: read('fail'), b: read(2) }).then(() => null, error => error)
    .finally(() => { settled = true; });
  await held.answer();
  assert.equal(settled, false);
  assert.equal(held.inFlight(), 1);
  await held.answer();
  assert.match((await outcome)?.message, /read failed/);
});
