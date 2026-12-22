import assert from 'node:assert/strict';
import { test } from 'node:test';
import { globToRegex, jsonPath, translate } from '../postgres-sql.mjs';

const pg = (sql, catalog) => translate(sql, catalog).text.replace(/\s+/g, ' ').replace(/ ,/g, ',').trim();
const table = (columns, { primaryKey = 'id', notNull = [], nocase = [], uniques = [], types = {} } = {}) => ({
  primaryKey, columns, notNull, nocase, uniques,
  types: Object.fromEntries(columns.map(column => [column, types[column] ?? (column === 'id' || column.endsWith('_id') ? 'bigint' : 'text')])),
});
const catalog = { tables: {
  users: table(['id', 'email', 'name', 'username'], { notNull: ['id'], nocase: ['email', 'username'], uniques: [['id'], ['lower:email']] }),
  contacts: table(['id', 'workspace_id', 'email', 'name', 'created_at'], { notNull: ['id', 'workspace_id'], nocase: ['email', 'name'],
    types: { created_at: 'bigint' } }),
  memberships: table(['workspace_id', 'user_id', 'role'], { primaryKey: null, notNull: ['workspace_id', 'user_id'],
    uniques: [['workspace_id', 'user_id']] }),
  intercom_import_records: table(['local_id'], { primaryKey: null }),
} };

test('parameters become numbered, named ones once each', () => {
  assert.equal(pg('SELECT * FROM t WHERE a = ? AND b IN (?, ?)'), 'SELECT * FROM t WHERE a = $1 AND b IN ($2, $3)');
  const named = translate('UPDATE t SET a = $content WHERE id = $id AND b = :id');
  assert.equal(named.text, 'UPDATE t SET a = $1 WHERE id = $2 AND b = $2');
  assert.deepEqual(named.names, ['content', 'id']);
  assert.equal(translate("SELECT '?' AS q, ? AS x").count, 1);
  assert.throws(() => translate('SELECT ? WHERE a = $a'), /mixes named and positional/);
});

test('result columns are named as SQLite names them', () => {
  assert.equal(pg('SELECT COUNT(*), 1, a.b, c, d AS e, f g, max(x) FROM t'),
    'SELECT COUNT(*) AS "COUNT(*)", 1 AS "1", a.b, c, d AS e, f g, max(x) AS "max(x)" FROM t');
  assert.equal(pg('WITH r AS (SELECT 1) SELECT * FROM r'), 'WITH r AS (SELECT 1) SELECT * FROM r');
  assert.equal(pg('SELECT m.key, key, value, NULL FROM m'), 'SELECT m.key, key, value, NULL AS "NULL" FROM m');
  assert.equal(pg(`SELECT 'a"b' FROM t`), `SELECT 'a"b' AS "'a""b'" FROM t`);
});

test('mixed-case aliases keep their case; keywords and strings are left alone', () => {
  assert.equal(pg("SELECT created_at AS createdAt, 'camelCase' AS s FROM t ORDER BY createdAt DESC"),
    `SELECT created_at AS "createdAt", 'camelCase' AS s FROM t ORDER BY "createdAt" DESC NULLS LAST`);
  assert.equal(pg('SELECT COUNT(*) AS n FROM [t] JOIN `u` ON 1'), 'SELECT COUNT(*) AS n FROM "t" JOIN "u" ON TRUE');
});

test('INSERT and UPDATE OR IGNORE, CROSS JOIN, a join with no ON', () => {
  assert.equal(pg('INSERT OR IGNORE INTO t (a) VALUES (?)'), 'INSERT INTO t (a) VALUES ($1) ON CONFLICT DO NOTHING');
  assert.equal(pg('INSERT OR IGNORE INTO t (a) VALUES (?) RETURNING id'), 'INSERT INTO t (a) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id');
  assert.equal(translate('INSERT INTO "Foo" (a) VALUES (1)').insertInto, 'foo');
  assert.equal(pg('UPDATE OR IGNORE memberships SET user_id = ? WHERE user_id = ?', catalog),
    'UPDATE memberships SET user_id = $1 WHERE (user_id = $2) AND NOT EXISTS (SELECT 1 FROM memberships sqlite_conflict ' +
    'WHERE sqlite_conflict.ctid <> memberships.ctid AND sqlite_conflict.workspace_id = memberships.workspace_id AND sqlite_conflict.user_id = ($1))');
  assert.equal(pg('UPDATE OR IGNORE users SET email = ? WHERE id = ?', catalog),
    'UPDATE users SET email = $1 WHERE (id = $2) AND NOT EXISTS (SELECT 1 FROM users sqlite_conflict ' +
    'WHERE sqlite_conflict.ctid <> users.ctid AND sqlite_lower(sqlite_conflict.email) = sqlite_lower(($1)))');
  assert.equal(pg('SELECT a.x AS x FROM a CROSS JOIN b ON b.id = a.id JOIN c WHERE 1'), 'SELECT a.x AS x FROM a JOIN b ON b.id = a.id CROSS JOIN c WHERE TRUE');
  assert.equal(pg('SELECT a.x AS x FROM a NOT INDEXED JOIN b INDEXED BY b_x ON b.id = a.id LIMIT -1'),
    'SELECT a.x AS x FROM a JOIN b ON b.id = a.id LIMIT ALL');
});

test('ON CONFLICT names a NOCASE key by its index', () => {
  assert.equal(pg('INSERT INTO users (email, name) VALUES (?, ?) ON CONFLICT (email) DO UPDATE SET name = excluded.name', catalog),
    'INSERT INTO users (email, name) VALUES ($1, $2) ON CONFLICT (sqlite_lower(email)) DO UPDATE SET name = excluded.name');
  assert.equal(pg('INSERT INTO memberships (workspace_id, user_id) VALUES (?, ?) ON CONFLICT (workspace_id, user_id) DO NOTHING', catalog),
    'INSERT INTO memberships (workspace_id, user_id) VALUES ($1, $2) ON CONFLICT (workspace_id, user_id) DO NOTHING');
});

test('IS between values, GLOB, LIKE and ==', () => {
  assert.equal(pg('SELECT 1 AS one WHERE a IS ? AND b IS NOT c AND d IS NOT NULL AND e IS NULL'),
    'SELECT 1 AS one WHERE a IS NOT DISTINCT FROM $1 AND b IS DISTINCT FROM c AND d IS NOT NULL AND e IS NULL');
  assert.equal(pg("CHECK (x NOT GLOB '*[^0-9]*' AND y GLOB 'a?.b*')"), "CHECK (x !~ '^.*[^0-9].*$' AND y ~ '^a.\\.b.*$')");
  assert.equal(pg('SELECT 1 AS one WHERE name GLOB ?'), 'SELECT 1 AS one WHERE sqlite_glob(name, $1)');
  assert.equal(pg("SELECT 1 AS one WHERE a LIKE ? AND b NOT LIKE '%x%' ESCAPE '\\' AND c LIKE '%' || ? || '%'"),
    `SELECT 1 AS one WHERE a ILIKE $1 COLLATE "C" ESCAPE '' AND b NOT ILIKE '%x%' COLLATE "C" ESCAPE '\\' AND c ILIKE '%' || $2 || '%' COLLATE "C" ESCAPE ''`);
  assert.equal(pg('SELECT 1 AS one WHERE a == b'), 'SELECT 1 AS one WHERE a = b');
});

test('COLLATE NOCASE, declared NOCASE columns and unary plus', () => {
  assert.equal(pg('SELECT u.id AS id FROM users u ORDER BY u.name COLLATE NOCASE, u.id', catalog), 'SELECT u.id AS id FROM users u ORDER BY sqlite_lower(u.name) NULLS FIRST, u.id');
  assert.equal(pg('SELECT id FROM t WHERE email = ? COLLATE NOCASE'), 'SELECT id FROM t WHERE sqlite_lower(email) = sqlite_lower($1)');
  assert.equal(pg('SELECT id FROM t ORDER BY +name COLLATE NOCASE'), 'SELECT id FROM t ORDER BY sqlite_lower(name) NULLS FIRST');
  assert.equal(pg('SELECT id FROM users WHERE email = ? AND id = ?', catalog), 'SELECT id FROM users WHERE sqlite_lower(email) = sqlite_lower($1) AND id = $2');
  assert.equal(pg('SELECT u.id FROM users u WHERE u.email = ?', catalog), 'SELECT u.id FROM users u WHERE sqlite_lower(u.email) = sqlite_lower($1)');
  assert.equal(pg('SELECT id FROM users WHERE lower(email) = ?', catalog), 'SELECT id FROM users WHERE sqlite_lower(email) = $1');
  assert.equal(pg('UPDATE users SET email = ? WHERE id = ?', catalog), 'UPDATE users SET email = $1 WHERE id = $2');
  assert.equal(pg('SELECT id FROM t WHERE a = b COLLATE BINARY'), 'SELECT id FROM t WHERE a = b');
});

test('SQLite functions and casts', () => {
  assert.equal(pg('SELECT max(a, b) AS m, MAX(c) AS n, min(d, 0) AS o, ifnull(e, 1) AS p, instr(f, ?) AS q FROM t'),
    'SELECT GREATEST(a, b) AS m, MAX(c) AS n, LEAST(d, 0) AS o, COALESCE(e, 1) AS p, strpos(f, $1) AS q FROM t');
  assert.equal(pg("SELECT group_concat(name) AS a, group_concat(x, '; ') AS b FROM t"),
    "SELECT string_agg(name::text, ',') AS a, string_agg(x::text, '; ') AS b FROM t");
  assert.equal(pg('SELECT CAST(a AS REAL) AS a, CAST(b AS INTEGER) AS b, CAST(c AS TEXT) AS c FROM t'),
    'SELECT sqlite_real(a ) AS a, sqlite_integer(b ) AS b, CAST(c AS TEXT) AS c FROM t');
  assert.equal(pg("SELECT json_object('a', 1) AS a, json_group_array(x) AS b, json(y) AS c, value FROM json_each(?)"),
    "SELECT json_build_object('a', 1) AS a, COALESCE(json_agg(x), '[]'::json) AS b, (y)::json AS c, value FROM sqlite_json_each($1)");
  assert.equal(pg('SELECT CURRENT_TIMESTAMP AS a, date(x) AS b, trim(a, b) AS c, trim(c) AS d FROM t'),
    'SELECT sqlite_current_timestamp() AS a, sqlite_date(x) AS b, btrim(a, b) AS c, trim(c) AS d FROM t');
  assert.equal(pg("SELECT x'00ff' AS b FROM t"), "SELECT '\\x00ff'::bytea AS b FROM t");
  assert.equal(translate('PRAGMA defer_foreign_keys = ON').text, 'SET CONSTRAINTS ALL DEFERRED');
});

test('json_extract keeps the types SQLite gives it', () => {
  assert.equal(pg("SELECT id FROM contacts WHERE json_extract(d, '$.n') > 3 AND json_extract(d, '$.s') = ?", catalog),
    "SELECT id FROM contacts WHERE sqlite_json_number(d, '$.n') > 3 AND json_extract(d, '$.s') = CAST($1 AS text)");
  assert.equal(pg("SELECT json_extract(d, '$.a') AS a, d ->> 'b' AS b FROM t"),
    "SELECT sqlite_json_value(d, '$.a') AS a, sqlite_json_value(d, '$.b') AS b FROM t");
  assert.equal(pg("SELECT id FROM contacts c WHERE c.workspace_id = json_extract(d, '$.w')", catalog),
    "SELECT id FROM contacts c WHERE c.workspace_id = sqlite_json_number(d, '$.w')");
  assert.equal(pg("SELECT SUM(json_extract(d, '$.n')) AS n FROM t"), "SELECT SUM(sqlite_json_number(d, '$.n')) AS n FROM t");
  const set = translate("UPDATE t SET d = json_set(d, '$.a', ?, '$.b', 'x')");
  assert.equal(set.text, "UPDATE t SET d = sqlite_json_set(d, '$.a', $1::json, '$.b', to_json('x'::text))");
  assert.deepEqual(set.jsonParams, [1]);
});

test('truth values and EXISTS: conditions stay conditions, values are numbers', () => {
  assert.equal(pg('SELECT EXISTS(SELECT 1 FROM u) AS seen FROM t WHERE EXISTS(SELECT 1 FROM v) AND (0)'),
    'SELECT (EXISTS(SELECT 1 FROM u))::integer AS seen FROM t WHERE EXISTS(SELECT 1 FROM v) AND (FALSE)');
  assert.equal(pg('SELECT EXISTS(SELECT 1 FROM u) OR EXISTS(SELECT 1 FROM v) AS any FROM t'),
    'SELECT EXISTS(SELECT 1 FROM u) OR EXISTS(SELECT 1 FROM v) AS any FROM t');
  assert.equal(pg("SELECT id FROM t WHERE (instr(a, ?) OR x = 1) AND CASE WHEN k = 'a' THEN EXISTS(SELECT 1 FROM u) ELSE 1 END"),
    "SELECT id FROM t WHERE (strpos(a, $1) > 0 OR x = 1) AND CASE WHEN k = 'a' THEN EXISTS(SELECT 1 FROM u) ELSE TRUE END");
  assert.equal(pg("SELECT SUM(CASE WHEN k = 'a' THEN EXISTS(SELECT 1 FROM u) ELSE 0 END) AS n, CASE k WHEN 1 THEN 'x' END AS m FROM t"),
    "SELECT SUM(CASE WHEN k = 'a' THEN (EXISTS(SELECT 1 FROM u))::integer ELSE 0 END) AS n, CASE k WHEN 1 THEN 'x' END AS m FROM t");
  assert.equal(pg('SELECT id FROM contacts WHERE (? IS NULL OR workspace_id = ?)', catalog),
    'SELECT id FROM contacts WHERE ($1::text IS NULL OR workspace_id = $2)');
  assert.equal(pg('SELECT id FROM contacts WHERE (?1 IS NULL OR workspace_id = ?1)', catalog),
    'SELECT id FROM contacts WHERE ($1::bigint IS NULL OR workspace_id = $1)');
});

test('NULLs sort first, as in SQLite; upserts name their own table', () => {
  assert.equal(pg('SELECT c.id FROM contacts c ORDER BY c.created_at DESC, c.id, c.email', catalog),
    'SELECT c.id FROM contacts c ORDER BY c.created_at DESC NULLS LAST, c.id, c.email NULLS FIRST');
  assert.equal(pg('SELECT COUNT(*) AS n, name FROM contacts GROUP BY name ORDER BY n DESC, COALESCE(name, \'\')', catalog),
    "SELECT COUNT(*) AS n, name FROM contacts GROUP BY name ORDER BY n DESC, COALESCE(name, '')");
  assert.equal(pg(`INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)
    ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = COALESCE(excluded.role, role)`, catalog),
  'INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (workspace_id, user_id) ' +
    'DO UPDATE SET role = COALESCE(excluded.role, memberships.role)');
});

test('rowid is the primary key of the one table named', () => {
  assert.equal(pg('SELECT rowid AS id FROM contacts WHERE rowid > ? ORDER BY rowid', catalog), 'SELECT id AS id FROM contacts WHERE id > $1 ORDER BY id');
  assert.equal(pg('UPDATE users SET name = NULL WHERE rowid = NEW.rowid', { ...catalog, trigger: 'users' }), 'UPDATE users SET name = NULL WHERE id = NEW.id');
  assert.equal(pg('SELECT local_id FROM intercom_import_records ORDER BY rowid', catalog), 'SELECT local_id FROM intercom_import_records ORDER BY rowid NULLS FIRST');
});

test('GLOB patterns and JSON paths', () => {
  assert.equal(globToRegex('*[^a-z0-9-]*'), '^.*[^a-z0-9-].*$');
  assert.equal(globToRegex('a.b(c)'), '^a\\.b\\(c\\)$');
  assert.equal(jsonPath('$'), '{}');
  assert.equal(jsonPath('$.a.b'), '{a,b}');
  assert.equal(jsonPath('$[0].title'), '{0,title}');
  assert.equal(jsonPath('$."odd key".x[2]'), '{"odd key",x,2}');
  assert.equal(jsonPath('a.b'), null);
});
