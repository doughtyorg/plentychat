// postgres-schema.mjs is generated from schema.mjs: after a migration, `npm run postgres:schema` writes it again.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildSchema, render } from '../scripts/postgres-schema.mjs';

test('postgres-schema.mjs is up to date with the SQLite migrations', () => {
  const committed = readFileSync(new URL('../postgres-schema.mjs', import.meta.url), 'utf8');
  assert.ok(committed === render(buildSchema()), 'postgres-schema.mjs is out of date: run `npm run postgres:schema`.');
});

test('every schema version since Postgres support has a Postgres migration', async () => {
  const { firstVersion, migrations } = await import('../postgres-migrations.mjs');
  const { version } = await import('../postgres-schema.mjs');
  for (let next = firstVersion + 1; next <= version; next++) {
    assert.ok(Array.isArray(migrations[next]), `schema ${next} has no Postgres migration in postgres-migrations.mjs`);
  }
});

// Tables, columns, constraints, indexes, sequences, triggers and functions, as Postgres's catalog describes them.
async function describe(pglite) {
  const query = async sql => (await pglite.query(sql)).rows.map(row => JSON.stringify(row)).sort();
  return {
    columns: await query(`SELECT table_name, column_name, data_type, collation_name, is_nullable, column_default
      FROM information_schema.columns WHERE table_schema = 'public'`),
    constraints: await query(`SELECT conrelid::regclass::text AS on, conname, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE connamespace = 'public'::regnamespace`),
    indexes: await query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`),
    sequences: await query(`SELECT sequencename FROM pg_sequences WHERE schemaname = 'public'`),
    triggers: await query(`SELECT tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE NOT tgisinternal`),
    functions: await query(`SELECT proname, pg_get_function_identity_arguments(oid) AS args, prosrc, proconfig,
      (SELECT lanname FROM pg_language WHERE oid = prolang) AS language FROM pg_proc WHERE pronamespace = 'public'::regnamespace`),
    views: await query(`SELECT viewname, definition FROM pg_views WHERE schemaname = 'public'`),
  };
}

test('a database the first Postgres release made, upgraded by postgres-migrations.mjs, matches a new one', async t => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../schema.mjs');
  const { functions } = await import('../postgres-functions.mjs');
  const { createPostgresSchema, pglitePool, sessionSettings } = await import('../postgres-db.mjs');
  const first = await import('./fixtures/postgres-schema-187.mjs');
  const source = () => {
    const database = new DatabaseSync(':memory:');
    migrate(database, { username: 'owner' }, false);
    return database;
  };
  const [fresh, upgraded] = await Promise.all([PGlite.create({ extensions: { pg_trgm } }), PGlite.create({ extensions: { pg_trgm } })]);
  t.after(() => Promise.all([fresh.close(), upgraded.close()]));
  for (const pglite of [fresh, upgraded]) await pglite.exec(sessionSettings);
  await createPostgresSchema(pglitePool(fresh), source);
  // As createPostgresSchema made it at the first version, without rows.
  for (const sql of [...functions, ...first.functions, ...first.sequences, ...first.create, ...first.keys, ...first.indexes,
    ...first.foreignKeys, ...first.views, ...first.triggers]) await upgraded.exec(sql);
  await upgraded.exec(`CREATE TABLE bettercom_schema (version bigint NOT NULL); INSERT INTO bettercom_schema VALUES (${first.version})`);
  assert.equal(await createPostgresSchema(pglitePool(upgraded), source), null);
  const [expected, actual] = [await describe(fresh), await describe(upgraded)];
  for (const part of Object.keys(expected)) {
    const missing = expected[part].filter(row => !actual[part].includes(row));
    const extra = actual[part].filter(row => !expected[part].includes(row));
    assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, part);
  }
  assert.equal(Number((await upgraded.query('SELECT version FROM bettercom_schema')).rows[0].version),
    (await import('../postgres-schema.mjs')).version);
});

test('a database already at this version gets the Postgres-only additions it lacks when it opens, once', async t => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../schema.mjs');
  const { createPostgresSchema, pglitePool, sessionSettings } = await import('../postgres-db.mjs');
  const source = () => {
    const database = new DatabaseSync(':memory:');
    migrate(database, { username: 'owner' }, false);
    return database;
  };
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  await pglite.exec(sessionSettings);
  await createPostgresSchema(pglitePool(pglite), source);
  const before = await describe(pglite);
  // As bettercom_rehearsal was: made at 188 before messages.search_text existed.
  await pglite.exec('ALTER TABLE messages DROP COLUMN search_text; DROP EXTENSION pg_trgm CASCADE; DROP INDEX contacts_signed_up');
  // As production was before the typed contact search had its own function.
  await pglite.exec('DROP FUNCTION contact_contains(text, text)');
  // As production was before contact filters stopped calling a function for each contact's every profile field (190).
  await pglite.exec(`DROP FUNCTION sqlite_json_extract(text, text);
    CREATE OR REPLACE FUNCTION sqlite_json_raw(doc text, path text) RETURNS json LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN json_typeof(v) = 'boolean' THEN (CASE WHEN v::text = 'true' THEN '1' ELSE '0' END)::json ELSE COALESCE(v, 'null'::json) END
    FROM (SELECT doc::json #> sqlite_json_path(path) AS v) x $$;
    DROP FUNCTION sqlite_json_quoted(json);
    CREATE OR REPLACE FUNCTION sqlite_js_time(value text) RETURNS double precision LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
    BEGIN RETURN extract(epoch FROM value::timestamptz); EXCEPTION WHEN others THEN RETURN NULL; END $$;
    CREATE OR REPLACE FUNCTION contact_latest(manual text, chat text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN manual IS NULL OR manual = '' THEN chat ELSE manual END $$;
    CREATE OR REPLACE FUNCTION contact_matches(actual_json json, operator text, expected_json json, now double precision)
    RETURNS boolean LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$ BEGIN RETURN false; END $$`);
  assert.equal(await createPostgresSchema(pglitePool(pglite), source), null);
  assert.deepEqual(await describe(pglite), before);
  // Opened again, the repairs find everything in place and replace nothing.
  const versions = async () => (await pglite.query(`SELECT proname, xmin::text AS version FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace ORDER BY oid`)).rows;
  const repaired = await versions();
  assert.equal(await createPostgresSchema(pglitePool(pglite), source), null);
  assert.deepEqual(await describe(pglite), before);
  assert.deepEqual(await versions(), repaired);
});

test('continued campaigns find new sign-ups through their index on Postgres', async t => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../schema.mjs');
  const { createPostgresSchema, pglitePool, sessionSettings } = await import('../postgres-db.mjs');
  const { translate } = await import('../postgres-sql.mjs');
  const { signedUpSince } = await import('../contact-search.mjs');
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  await pglite.exec(sessionSettings);
  await createPostgresSchema(pglitePool(pglite), () => {
    const database = new DatabaseSync(':memory:');
    migrate(database, { username: 'owner' }, false);
    return database;
  });
  // The planner would read a table this small whole; the question is only whether the expression matches the index.
  await pglite.exec('SET enable_seqscan = off');
  const sql = translate(`SELECT p.id FROM contacts p WHERE p.workspace_id=? AND p.archived_at IS NULL AND ${signedUpSince}`).text;
  const plan = (await pglite.query('EXPLAIN ' + sql, [3, '2026-12-01T00:00:00.000Z'])).rows.map(row => Object.values(row)[0]).join('\n');
  assert.match(plan, /contacts_signed_up/);
});

test('contact filters read profile fields as plain SQL expressions on Postgres, not a function call for every contact', async t => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../schema.mjs');
  const { createPostgresSchema, pglitePool, sessionSettings } = await import('../postgres-db.mjs');
  const { translate } = await import('../postgres-sql.mjs');
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  await pglite.exec(sessionSettings);
  await createPostgresSchema(pglitePool(pglite), () => {
    const database = new DatabaseSync(':memory:');
    migrate(database, { username: 'owner' }, false);
    return database;
  });
  // sqlite_json_raw and sqlite_json_extract must stay inlinable (postgres-functions.mjs): no SET, no FROM.
  const sql = translate(`SELECT p.id FROM contacts p WHERE p.workspace_id = ?
    AND contact_matches(json_quote(json_extract(p.profile_data, '$.role')), ?, ?, ?)
    AND contact_matches(json_quote(contact_latest(json_extract(p.profile_data, '$.lastSeenAt'), p.updated_at)), ?, ?, ?)`).text;
  assert.match(sql, /sqlite_json_raw\(p\.profile_data/);
  assert.match(sql, /contact_latest\(sqlite_json_extract\(p\.profile_data/);
  const now = Date.now();
  const plan = (await pglite.query('EXPLAIN VERBOSE ' + sql, [3, 'is', '"User"', now, 'days_less', 30, now])).rows.map(row => Object.values(row)[0]).join('\n');
  assert.doesNotMatch(plan, /json_extract|sqlite_json_raw|sqlite_json_path|sqlite_json_text|sqlite_json_quoted/);
  assert.match(plan, /contact_matches/);
});

test('a typed contact search is a plain SQL expression on Postgres, not a function call for every contact', async t => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../schema.mjs');
  const { createPostgresSchema, pglitePool, sessionSettings } = await import('../postgres-db.mjs');
  const { translate } = await import('../postgres-sql.mjs');
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  await pglite.exec(sessionSettings);
  await createPostgresSchema(pglitePool(pglite), () => {
    const database = new DatabaseSync(':memory:');
    migrate(database, { username: 'owner' }, false);
    return database;
  });
  // contact_contains must stay inlinable (postgres-functions.mjs): as a call it would cost what contact_matches did.
  const sql = translate('SELECT p.id FROM contacts p WHERE p.workspace_id = ? AND (contact_contains(p.name, ?) OR contact_contains(p.phone, ?))').text;
  const plan = (await pglite.query('EXPLAIN VERBOSE ' + sql, [3, 'Zoë', 'Zoë'])).rows.map(row => Object.values(row)[0]).join('\n');
  assert.doesNotMatch(plan, /contact_contains/);
  assert.match(plan, /strpos\(lower/);
});
