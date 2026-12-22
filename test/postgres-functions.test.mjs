// The SQL functions the app relies on give the same answers on Postgres (postgres-functions.mjs and the SQL
// translation) as on SQLite (its built-ins and read-sql-functions.mjs).
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { openSqliteDatabase } from '../db.mjs';
import { openPostgresStore } from '../postgres-store.mjs';
import { registerSqlFunctions } from '../read-sql-functions.mjs';

let sqlite;
let postgres;
before(async () => {
  const connection = new DatabaseSync(':memory:');
  registerSqlFunctions(connection);
  sqlite = openSqliteDatabase(connection, { strict: false });
  postgres = await openPostgresStore(':memory:', { username: 'admin', name: 'Admin' }, false, { log: null });
});
after(async () => {
  await sqlite?.close();
  await postgres?.close();
});

async function same(sql, cases) {
  const differences = [];
  for (const params of cases) {
    // Inputs the JavaScript function throws on (the app never passes them) are not compared.
    const expected = await sqlite.prepare(sql).get(...params).then(row => ({ ...row }), () => null);
    if (!expected) continue;
    const actual = await postgres.prepare(sql).get(...params).catch(error => ({ error: error.message }));
    try {
      assert.deepEqual(actual, expected);
    } catch {
      differences.push({ params, sqlite: expected, postgres: actual });
    }
  }
  assert.deepEqual(differences, [], sql);
}

// Names are never NULL (contacts.name is NOT NULL; the JavaScript throws on one).
const names = ['Ada Lovelace', '  Jean-Luc   Picard ', 'Cher', '', 'Dr. Martin Luther King Jr.', 'José María Pérez', '\u00a0Zoë\tQuinn\u2003'];
const emails = ['ada@Example.COM', 'bad', null, '', 'a@b@c.com', ' Ünï@Bücher.DE '];
const phones = ['+1 (555) 123-4567', '555.123.4567', '07700 900123', '', null, '+44 20 7946 0958 ext. 12'];
const texts = ['Acme, Inc.', '  ACME inc ', 'Ünïcode GmbH', '', null, 'ÀBC ﬁ İstanbul', 'VIP   Customer'];

test('the app\'s own functions', async () => {
  await same('SELECT contact_given_name(?) AS given, contact_family_name(?) AS family', names.map(name => [name, name]));
  await same('SELECT contact_domain(?) AS domain', emails.map(email => [email]));
  await same('SELECT contact_phone_key(?) AS key, sms_phone(?) AS sms', phones.map(phone => [phone, phone]));
  await same('SELECT company_key(?) AS company, contact_tag_key(?) AS tag, inbox_lower(?) AS lower', texts.map(text => [text, text, text]));
  await same('SELECT contact_contains(?, ?) AS matched', [
    ['Ada Lovelace', 'LOVE'], ['Ada Lovelace', 'xyz'], [null, 'a'], ['', 'a'], ['ZQ@Example.test', 'example.TEST'],
    ['Ünïcode GmbH', 'ÜNÏ'], ['ÀBC ﬁ İstanbul', 'i̇stanbul'], ['İSTANBUL', 'İs'], ['Straße', 'STRASSE'], ['STRASSE', 'straße'],
    ['ΟΔΟΣ', 'οδο'], ['+1 (555) 010-4242', '010-42'], ['100%_off', '%_'], ['Zoë', 'ZOË'], ['  spaced  ', ' spaced '],
  ]);
  await same('SELECT contact_latest(?, ?) AS latest', [
    ['2026-01-02T03:04:05.000Z', '2026-01-03T00:00:00.000Z'], ['2026-02-01T00:00:00.000Z', null], [null, '2025-12-31T23:59:59.999Z'], [null, null],
    ['', '2026-01-03T00:00:00.000Z'], ['not a date', '2026-01-03T00:00:00.000Z'], ['2026-01-02T03:04:05.000Z', 'not a date'],
    ['2026-01-02', '2026-01-01T23:00:00-02:00'], ['2026-01-02T03:04:05.000Z', '2026-01-02T03:04:05.000Z'],
  ]);
  // As the Contacts screen reads Last seen: the translation sends this json_extract to sqlite_json_extract.
  await same("SELECT contact_latest(json_extract(?, '$.lastSeenAt'), ?) AS latest", [
    ['{"lastSeenAt":"2026-01-02T03:04:05.000Z"}', '2026-01-03T00:00:00.000Z'], ['{"lastSeenAt":"2026-02-01T00:00:00.000Z"}', '2026-01-03T00:00:00.000Z'],
    ['{}', '2026-01-03T00:00:00.000Z'], ['{"lastSeenAt":""}', null], ['{"lastSeenAt":null}', null], ['{"lastSeenAt":"Zoë"}', '2026-01-03T00:00:00.000Z'],
  ]);
});

test('contact filters match the same contacts', async () => {
  const now = Date.parse('2026-06-15T12:00:00Z');
  const rules = [
    ['"Ada"', 'is', 'Ada'], ['"Ada"', 'is', 'ada'], ['null', 'unknown', null], ['""', 'known', null], ['"x"', 'known', null],
    ['"Ada"', 'is_not', 'Bob'], ['null', 'is_not', 'Bob'], ['["vip","new"]', 'has', 'VIP'], ['["vip"]', 'lacks', 'new'],
    ['"Hello world"', 'contains', 'WORLD'], ['"Hello world"', 'not_contains', 'moon'], ['"Hello world"', 'starts', 'hell'],
    ['"Hello world"', 'ends', 'LD'], ['"Hello, world!"', 'contains_word', 'world'], ['"Helloworld"', 'contains_word', 'world'],
    ['"Acme Inc"', 'company_is', 'ACME inc'], ['1', 'true', null], ['0', 'false', null], ['5', 'more', 3], ['5', 'less', 3],
    ['5', 'at_least', 5], ['5', 'at_most', 4.5], ['"2026-06-10T00:00:00Z"', 'days_more', 3], ['1781395200000', 'days_less', 7],
    ['"2026-06-12T08:00:00Z"', 'days_exact', 3], ['"2026-06-12"', 'on', '2026-06-12'], ['"2026-06-12"', 'before', '2026-06-13'],
    ['"2026-06-12"', 'after', '2026-06-13'], ['"not a date"', 'after', '2026-06-13'], ['["Ünï Straße"]', 'contains', 'ünï'],
    // Text on one value: the faster path in contact_matches (postgres-functions.mjs).
    ['"Ünï Straße"', 'contains', 'ÜNÏ'], ['"Straße"', 'contains', 'STRASSE'], ['"İstanbul"', 'starts', 'i̇st'],
    ['"Ünï Straße"', 'not_contains', 'straße'], ['"Ünï Straße"', 'not_contains', 'moon'], ['""', 'not_contains', 'x'], ['null', 'not_contains', 'x'],
    ['""', 'contains', 'x'], ['null', 'starts', 'n'], ['"null"', 'starts', 'n'], ['4.5', 'contains', '.5'], ['12', 'starts', '1'],
    ['{"b":1}', 'contains', 'object'], ['{"b":1}', 'not_contains', 'b'], ['"a_b c"', 'contains_word', 'b'], ['"a-b c"', 'contains_word', 'b'],
    ['"Élan vital"', 'contains_word', 'élan'], ['"100%_off"', 'contains', '%_'],
    // Lists, which still go element by element.
    ['["vip","new"]', 'not_contains', 'VI'], ['["vip","new"]', 'not_contains', 'x'], ['["vip","new"]', 'starts', 'NE'], ['["vip","new"]', 'ends', 'IP'],
    ['[]', 'not_contains', 'x'], ['[]', 'contains', 'x'], ['["a",1,null]', 'contains', '1'],
    // Dates, parsed without catching an error.
    ['"2026-06-12T08:00:00+02:00"', 'days_exact', 3], ['"2026-06-14"', 'days_less', 2],
    ['"2026-13-45"', 'before', '2027-01-01'], ['"2026-01-01 10:00 Mars/Olympus"', 'before', '2027-01-01'], ['""', 'days_less', 30], ['1781395200000', 'on', '2026-06-14'],
  ];
  const profiles = ['{"a":true}', '{"a":false}', '{"a":"Ada"}', '{"a":["vip","new"]}', '{"a":5}', '{"a":null}', '{}', '{"a":{"b":1}}'];
  const checks = [['true', null], ['false', null], ['known', null], ['unknown', null], ['is', 'Ada'], ['has', 'vip'], ['more', 3],
    ['contains', 'b'], ['is_not', 'Ada'], ['contains', '1'], ['contains', 'DA'], ['not_contains', 'b'], ['not_contains', 'ada'],
    ['starts', 'a'], ['starts', 'VI'], ['ends', 'A'], ['ends', '5'], ['contains_word', 'ada'], ['contains_word', 'new'],
    ['contains', 'object'], ['days_less', 30], ['on', '1970-01-01']];
  await same("SELECT contact_matches(json_quote(json_extract(?, '$.a')), ?, ?, ?) AS matched",
    profiles.flatMap(profile => checks.map(([op, expected]) => [profile, op, expected, now])));
  // As contact-search.mjs calls it: the contact's value as JSON, the filter's value as it is.
  await same('SELECT contact_matches(json_quote(json(?)), ?, ?, ?) AS matched', rules.map(([actual, op, expected]) => [actual, op, expected, now]));
});

test('dates and times', async () => {
  await same("SELECT date(?) AS d, time(?) AS t, datetime(?) AS dt, strftime('%Y-%m-%dT%H:%M:%fZ', ?) AS f, unixepoch(?) AS u",
    ['2026-03-04 05:06:07', '2026-03-04T05:06:07.890Z', '2026-12-31'].map(value => [value, value, value, value, value]));
  await same("SELECT date(CAST(? AS INTEGER) / 1000, 'unixepoch') AS d, datetime(CAST(? AS INTEGER) / 1000, 'unixepoch', '+1 day') AS dt, strftime('%w %j %H', CAST(? AS INTEGER) / 1000, 'unixepoch') AS f",
    [1_781_395_200_000, 1_700_000_000_123].map(value => [value, value, value]));
  await same("SELECT date(?, '-7 days') AS a, date(?, 'start of month') AS b, datetime(?, '+90 minutes') AS c, date(?, 'bogus') AS d",
    [['2026-03-04', '2026-03-04', '2026-03-04 23:00:00', '2026-03-04'], ['not a date', '2026-12-31', '2026-12-31 23:00:00', 'x']]);
});

test('JSON', async () => {
  const doc = JSON.stringify({ s: 'text', n: 4.5, i: 7, t: true, f: false, z: null, a: [1, 'two', { b: 3 }], o: { k: 'v', x: [2] } });
  for (const path of ['$.s', '$.n', '$.i', '$.t', '$.f', '$.z', '$.a', '$.a[1]', '$.a[2].b', '$.o', '$.o.x[0]', '$.missing'])
    await same('SELECT json_extract(?, ?) AS value, json_type(?, ?) AS type', [[doc, path, doc, path]]);
  await same("SELECT json_extract(?, '$.n') + 1 AS n, json_extract(?, '$.i') > 3 AS more", [[doc, doc]]);
  await same("SELECT COUNT(*) AS n, SUM(CAST(value AS INTEGER)) AS total FROM json_each(?)", [['[1,2,3]'], ['[]']]);
  await same("SELECT json_set(?, '$.s', ?) AS doc", [[doc, 'new'], ['{}', 'x'], ['{"z":1,"a":2}', 'x']]);
  // (A number bound from JavaScript is a REAL to SQLite, so its json_set writes 4.0 where Postgres writes 4.)
  await same("SELECT json_set(?, '$.o.k', ?, '$.a[3]', ?, '$.new.deep', ?) AS doc", [[doc, 'w', 'x', 'y']]);
  await same("SELECT json_remove(?, '$.a[1]') AS a, json_remove(?, '$.o.k') AS b, json_remove(?, '$.missing') AS c", [[doc, doc, doc]]);
  await same("SELECT json_patch(?, ?) AS doc", [
    ['{"z":1,"a":{"x":1,"y":2},"m":3}', '{"a":{"y":null,"w":4},"m":null,"b":{"c":null,"d":1}}'], ['{"a":1}', '[1]'], ['{}', '{}']]);
  await same("SELECT json_valid(?) AS valid", [[doc], ['{bad']]);
  await same("SELECT json_object('a', ?, 'b', ?) AS doc", [['1', 'x'], [null, 'y']]);
});

test('text, numbers and aggregates', async () => {
  await same('SELECT instr(?, ?) AS at, trim(?) AS t, lower(?) AS l, ifnull(?, ?) AS v',
    [['hello', 'll', '  x  ', 'ÀB', null, 'd'], ['hello', 'z', 'y', 'Q', 'v', 'd']]);
  // (Postgres types a parameter by what it meets: max(?, ?) of two parameters compares text. The app has none.)
  // (Compared with an integer, a parameter is an integer: SQLite would also take 9.5 there.)
  await same('SELECT max(c, ?) AS hi, min(c, ?) AS lo FROM (SELECT 5 AS c)', [[3, 3], [9, 9]]);
  await same('SELECT round(?, 2) AS r, round(?) AS z, round(?, 4) AS f, abs(?) AS a', [2.345, 1.005, 2.675, -1.005, 0.125, -2.5, 1234.5678,
    0.49999999999999994, 1e20, 0, 1 / 3, 123456789.987654321].map(value => [value, value, value, value]));
  await same('SELECT CAST(? AS INTEGER) AS i, CAST(? AS REAL) AS r', ['', ' 12 ', '12abc', 'abc', '3.9', '-3.9', '1e3', '0x10', '+7', '.5',
    '99999999999999999999', 7.9, -7.9, 1e20, 42, null].map(value => [value, value]));
  await same("SELECT CAST(json_extract(?, '$.a') AS INTEGER) AS i", [['{"a":"12"}'], ['{"a":3.5}'], ['{"a":null}'], ['{}']]);
  await same("SELECT lower(?) AS l, upper(?) AS u, ? = ? COLLATE NOCASE AS same", [['ÀBc', 'àbC', 'ÉCOLE', 'école'], ['ABC', 'abc', 'Abc', 'aBC']]);
  await same("SELECT group_concat(value) AS joined, json_group_array(value) AS list FROM json_each(?)", [['["a","b","c"]'], ['[]']]);
  await same("SELECT ? LIKE ? AS liked, ? GLOB ? AS globbed", [['Hello', 'h%', 'Hello', 'H*'], ['50%', '50\\%', 'abc', '[a-c]?c']]);
});
