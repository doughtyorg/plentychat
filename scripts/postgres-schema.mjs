// Writes postgres-schema.mjs: the Postgres form of the schema that schema.mjs builds on SQLite. It runs every SQLite
// migration on an empty in-memory database, reads back the tables, indexes, views and triggers, and translates each.
// Run it (`npm run postgres:schema`) after adding a migration; test/postgres-schema.test.mjs fails until you do.
//
//   node scripts/postgres-schema.mjs            writes ../postgres-schema.mjs
//   node scripts/postgres-schema.mjs --check    exits 1 if the file is out of date
//
// How SQLite's types map (see the hand-off notes in the move's progress file for the reasons):
//   INTEGER -> bigint, TEXT -> text, REAL -> double precision, BLOB -> bytea. JSON stays text; booleans stay 0/1.
//   An INTEGER PRIMARY KEY that isn't a foreign key gets a sequence, and a trigger that takes the next value for a
//   NULL id and moves the sequence past an id written explicitly, as SQLite's rowid does.
//   COLLATE NOCASE columns compare through sqlite_lower() (postgres-sql.mjs), so their unique constraints and indexes are on
//   sqlite_lower(column). Nullable index columns sort NULLs first, as SQLite does (postgres-sql.mjs adds NULLS FIRST).
//   Foreign keys are DEFERRABLE INITIALLY IMMEDIATE, so PRAGMA defer_foreign_keys has an equivalent.
//   The FTS5 table ai_chunks_fts and its triggers become a GIN index on ai_chunks (see ai-retrieval.mjs).
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrate } from '../schema.mjs';
import { tokenize, translate } from '../postgres-sql.mjs';

// Inbox word search on Postgres (searchInbox in store.mjs): messages.search_text is inbox_lower(body), stored, with
// a trigram index that answers `LIKE '%word%'`. Running inbox_lower (NFKC normalization) over every message took
// 19 s on 713,000 messages; the index finds a phrase in under 0.1 s. `repairs` in postgres-migrations.mjs adds
// the same to a database made before.
export const messageSearchColumn = 'search_text text COLLATE "C" GENERATED ALWAYS AS (inbox_lower(body)) STORED';
// Subjects and contacts' names, emails and stores are few enough to keep as indexes on inbox_lower itself, in the
// "C" collation that `LIKE` becomes on Postgres (postgres-sql.mjs), or the planner won't use them.
export const searchIndexes = {
  messages_search: 'CREATE INDEX messages_search ON messages USING gin (search_text gin_trgm_ops)',
  conversations_search_subject: 'CREATE INDEX conversations_search_subject ON conversations USING gin ((inbox_lower(subject)) COLLATE "C" gin_trgm_ops)',
  contacts_search_name: 'CREATE INDEX contacts_search_name ON contacts USING gin ((inbox_lower(name)) COLLATE "C" gin_trgm_ops)',
  contacts_search_email: 'CREATE INDEX contacts_search_email ON contacts USING gin ((inbox_lower(email)) COLLATE "C" gin_trgm_ops)',
  contacts_search_store: 'CREATE INDEX contacts_search_store ON contacts USING gin ((inbox_lower(store)) COLLATE "C" gin_trgm_ops)',
};
export const messageSearchIndex = ['CREATE EXTENSION IF NOT EXISTS pg_trgm', ...Object.values(searchIndexes)];
// Each continued Intercom campaign looks for contacts who signed up since its start every few seconds (signedUpSince
// in contact-search.mjs, from the outbound worker). Without this index each look read every contact's JSON: 5 s on
// one with 67,000, inside the jobs process's write transaction, which held up its other writes. SQLite reads
// them fast enough. `repairs` in postgres-migrations.mjs adds it to a database made before.
export const signedUpIndex = "CREATE INDEX contacts_signed_up ON contacts (workspace_id, json_extract(profile_data, '$.signedUpAt'))";

const output = fileURLToPath(new URL('../postgres-schema.mjs', import.meta.url));

// Tables that need SQLite's hidden rowid as a real column: they have no single integer key and the app reads rowid.
export const rowidTables = ['intercom_recovered_file_chunks', 'kb_images',
  'intercom_import_records', 'crm_linked_cases', 'workspace_user_avatars', 'messenger_call_recordings'];

const skipped = name => name.startsWith('sqlite_') || name.startsWith('ai_chunks_fts');

const significant = tokens => tokens.filter(token => token.type !== 'ws' && token.type !== 'comment');
const text = tokens => tokens.map(token => token.value).join('');
const word = token => token && token.type === 'ident' ? token.value.toUpperCase() : null;
const name = token => token.value.replace(/^"|"$/g, '').toLowerCase();

// Splits tokens at top-level commas.
function splitTop(tokens) {
  const parts = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.type === 'op' && token.value === '(') depth++;
    if (token.type === 'op' && token.value === ')') depth--;
    if (depth === 0 && token.type === 'op' && token.value === ',') parts.push([]);
    else parts.at(-1).push(token);
  }
  return parts.filter(part => significant(part).length);
}

// The tokens between the parentheses that start at index `open` of `tokens`, and the index after them.
function group(tokens, open) {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i].type === 'op' && tokens[i].value === '(') depth++;
    if (tokens[i].type === 'op' && tokens[i].value === ')' && --depth === 0) return [tokens.slice(open + 1, i), i + 1];
  }
  throw new Error('Unbalanced parentheses');
}

const affinity = type => {
  const upper = type.toUpperCase();
  if (upper.includes('INT')) return 'bigint';
  if (/CHAR|CLOB|TEXT/.test(upper)) return 'text';
  if (upper.includes('BLOB') || !upper) return 'bytea';
  if (/REAL|FLOA|DOUB/.test(upper)) return 'double precision';
  return 'numeric';
};

const clauseStart = new Set(['CONSTRAINT', 'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'CHECK', 'DEFAULT', 'COLLATE',
  'REFERENCES', 'GENERATED', 'AS']);

function parseReferences(tokens, at) {
  const table = name(tokens[at + 1]);
  let i = at + 2;
  let columns = null;
  if (tokens[i]?.value === '(') {
    const [inner, next] = group(tokens, i);
    columns = splitTop(inner).map(part => name(significant(part)[0]));
    i = next;
  }
  const fk = { table, columns, onDelete: 'NO ACTION', onUpdate: 'NO ACTION', deferred: false };
  while (i < tokens.length) {
    const w = word(tokens[i]);
    if (w === 'ON') {
      const which = word(tokens[i + 1]);
      let action = word(tokens[i + 2]);
      let step = 3;
      if (action === 'SET' || action === 'NO') {
        action += ' ' + word(tokens[i + 3]);
        step = 4;
      }
      if (which === 'DELETE') fk.onDelete = action;
      else fk.onUpdate = action;
      i += step;
    } else if (w === 'MATCH') i += 2;
    else if (w === 'DEFERRABLE' || (w === 'NOT' && word(tokens[i + 1]) === 'DEFERRABLE')) {
      if (w === 'NOT') i++;
      i++;
      if (word(tokens[i]) === 'INITIALLY') {
        fk.deferred = word(tokens[i + 1]) === 'DEFERRED';
        i += 2;
      }
    } else break;
  }
  return [fk, i];
}

function parseColumn(tokens) {
  const sig = significant(tokens);
  const column = { name: name(sig[0]), declared: '', notNull: false, primaryKey: false, autoincrement: false,
    unique: false, checks: [], default: null, nocase: false, references: null, generated: null };
  let i = 1;
  const type = [];
  while (i < sig.length && !clauseStart.has(word(sig[i]))) {
    if (sig[i].value === '(') {
      const [inner, next] = group(sig, i);
      type.push('(' + text(inner) + ')');
      i = next;
    } else type.push(sig[i++].value);
  }
  column.declared = type.join(' ');
  while (i < sig.length) {
    const w = word(sig[i]);
    if (w === 'CONSTRAINT') i += 2;
    else if (w === 'PRIMARY') {
      column.primaryKey = true;
      i += 2;
      if (['ASC', 'DESC'].includes(word(sig[i]))) i++;
      if (word(sig[i]) === 'ON') i += 3;
      if (word(sig[i]) === 'AUTOINCREMENT') {
        column.autoincrement = true;
        i++;
      }
    } else if (w === 'NOT' && word(sig[i + 1]) === 'NULL') {
      column.notNull = true;
      i += 2;
      if (word(sig[i]) === 'ON') i += 3;
    } else if (w === 'NULL') i++;
    else if (w === 'UNIQUE') {
      column.unique = true;
      i++;
      if (word(sig[i]) === 'ON') i += 3;
    } else if (w === 'CHECK') {
      const [inner, next] = group(sig, i + 1);
      column.checks.push(text(inner.map(token => ({ ...token, value: token.value + ' ' }))));
      i = next;
    } else if (w === 'DEFAULT') {
      if (sig[i + 1].value === '(') {
        const [inner, next] = group(sig, i + 1);
        column.default = '(' + text(inner.map(token => ({ ...token, value: token.value + ' ' }))) + ')';
        i = next;
      } else if (sig[i + 1].value === '-' || sig[i + 1].value === '+') {
        column.default = sig[i + 1].value + sig[i + 2].value;
        i += 3;
      } else {
        column.default = sig[i + 1].value;
        i += 2;
      }
    } else if (w === 'COLLATE') {
      if (word(sig[i + 1]) === 'NOCASE') column.nocase = true;
      i += 2;
    } else if (w === 'REFERENCES') {
      const [fk, next] = parseReferences(sig, i);
      column.references = fk;
      i = next;
    } else if (w === 'GENERATED' || w === 'AS') {
      i += w === 'GENERATED' ? 3 : 1;
      const [inner, next] = group(sig, i);
      column.generated = text(inner);
      i = next;
      if (['STORED', 'VIRTUAL'].includes(word(sig[i]))) i++;
    } else throw new Error(`Unexpected ${sig[i].value} in column ${column.name}`);
  }
  return column;
}

function parseTable(sql) {
  const tokens = tokenize(sql);
  const open = tokens.findIndex(token => token.value === '(');
  const [body, after] = group(tokens, open);
  const table = { columns: [], primaryKey: null, uniques: [], checks: [], foreignKeys: [],
    withoutRowid: /WITHOUT\s+ROWID/i.test(text(tokens.slice(after))) };
  for (const part of splitTop(body)) {
    const sig = significant(part);
    let w = word(sig[0]);
    let at = 0;
    if (w === 'CONSTRAINT') {
      at = 2;
      w = word(sig[2]);
    }
    if (w === 'PRIMARY' && word(sig[at + 1]) === 'KEY') {
      const [inner] = group(sig, at + 2);
      table.primaryKey = splitTop(inner).map(item => name(significant(item)[0]));
    } else if (w === 'UNIQUE') {
      const [inner] = group(sig, at + 1);
      table.uniques.push(splitTop(inner).map(item => significant(item)));
    } else if (w === 'CHECK') {
      const [inner] = group(sig, at + 1);
      table.checks.push(text(inner.map(token => ({ ...token, value: token.value + ' ' }))));
    } else if (w === 'FOREIGN') {
      const [inner, next] = group(sig, at + 2);
      const [fk] = parseReferences(sig, next);
      fk.from = splitTop(inner).map(item => name(significant(item)[0]));
      table.foreignKeys.push(fk);
    } else table.columns.push(parseColumn(part));
  }
  for (const column of table.columns) {
    if (column.primaryKey) table.primaryKey = [column.name];
    if (column.references) table.foreignKeys.push({ ...column.references, from: [column.name] });
  }
  return table;
}

const quoteName = value => /^[a-z_][a-z0-9_]*$/.test(value) ? value : '"' + value.replaceAll('"', '""') + '"';
const compact = sql => sql.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').replace(/ ,/g, ',').trim();

export function buildSchema() {
  const db = new DatabaseSync(':memory:');
  migrate(db, { username: 'owner', workspaceName: 'Workspace' }, false);
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  const objects = db.prepare("SELECT type, name, tbl_name AS tableName, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid").all();

  const tables = {};
  const parsed = {};
  for (const object of objects) {
    if (object.type !== 'table' || skipped(object.name)) continue;
    const table = parseTable(object.sql);
    parsed[object.name] = table;
    const pk = table.primaryKey ?? [];
    const pkColumn = pk.length === 1 ? table.columns.find(column => column.name === pk[0]) : null;
    const integerKey = pkColumn && pkColumn.declared.toUpperCase() === 'INTEGER' && !table.withoutRowid ? pkColumn.name : null;
    const referenced = integerKey && table.foreignKeys.some(fk => fk.from.length === 1 && fk.from[0] === integerKey);
    tables[object.name] = {
      columns: table.columns.map(column => column.name),
      types: Object.fromEntries(table.columns.map(column => [column.name, affinity(column.declared)])),
      notNull: table.columns.filter(column => column.notNull || pk.includes(column.name)).map(column => column.name),
      primaryKey: integerKey,
      sequence: integerKey && !referenced ? `${object.name}_${integerKey}_seq` : null,
      keys: pk,
      nocase: table.columns.filter(column => column.nocase).map(column => column.name),
      rowid: rowidTables.includes(object.name),
      // Unique keys (UPDATE OR IGNORE skips rows that would break one); NOCASE columns as sqlite_lower(column).
      uniques: [],
    };
  }
  const catalog = { tables };
  const fragment = (sql, extra = {}) => compact(translate(sql, { ...catalog, ...extra }).text);

  const sequences = [];
  const create = [];
  const keys = [];
  const indexes = [];
  const foreignKeys = [];
  const views = [];
  const triggers = [];
  const rowidFunctions = new Set();

  for (const [tableName, table] of Object.entries(parsed)) {
    const info = tables[tableName];
    const lines = [];
    for (const column of table.columns) {
      const type = info.types[column.name];
      let line = `${quoteName(column.name)} ${type}${type === 'text' ? ' COLLATE "C"' : ''}`;
      if (column.generated) line += ` GENERATED ALWAYS AS (${fragment(column.generated)}) STORED`;
      if (column.notNull || info.keys.includes(column.name)) line += ' NOT NULL';
      if (info.sequence === `${tableName}_${column.name}_seq`) line += ` DEFAULT nextval('${info.sequence}')`;
      else if (column.default !== null) line += ` DEFAULT ${fragment(column.default)}`;
      for (const check of column.checks) line += ` CHECK (${fragment(check, { trigger: tableName })})`;
      if (column.unique && !column.nocase) line += ' UNIQUE';
      lines.push(line);
    }
    if (info.rowid) lines.push(`rowid bigint NOT NULL DEFAULT nextval('${tableName}_rowid_seq') UNIQUE`);
    // Postgres only: each message's text as inbox search compares it, kept so a search needn't normalize every message
    // again (store.mjs). It isn't in `tables`, so the copy and its checks leave it to Postgres.
    if (tableName === 'messages') lines.push(messageSearchColumn);
    if (info.keys.length) lines.push(`PRIMARY KEY (${info.keys.map(quoteName).join(', ')})`);
    for (const check of table.checks) lines.push(`CHECK (${fragment(check, { trigger: tableName })})`);
    if (info.sequence) sequences.push(`CREATE SEQUENCE ${info.sequence}`);
    if (info.rowid) sequences.push(`CREATE SEQUENCE ${tableName}_rowid_seq`);
    create.push(`CREATE TABLE ${quoteName(tableName)} (\n  ${lines.join(',\n  ')}\n)`);
    if (info.sequence) {
      keys.push(`ALTER SEQUENCE ${info.sequence} OWNED BY ${tableName}.${info.primaryKey}`);
      rowidFunctions.add(info.primaryKey);
      triggers.push(`CREATE TRIGGER ${tableName}_next_${info.primaryKey} BEFORE INSERT ON ${tableName} FOR EACH ROW ` +
        `EXECUTE FUNCTION sqlite_next_${info.primaryKey}('${info.sequence}')`);
    }
    if (info.rowid) keys.push(`ALTER SEQUENCE ${tableName}_rowid_seq OWNED BY ${tableName}.rowid`);
    // NOCASE uniqueness, case-insensitive like SQLite's: unique indexes on sqlite_lower(column).
    let unique = 0;
    const uniqueIndex = items => {
      const columns = items.map(item => {
        const column = name(item[0]);
        const nocase = info.nocase.includes(column) || item.some(token => word(token) === 'NOCASE');
        return nocase ? `sqlite_lower(${quoteName(column)})` : quoteName(column);
      });
      if (!columns.some(column => column.startsWith('sqlite_lower('))) {
        keys.push(`ALTER TABLE ${tableName} ADD UNIQUE (${columns.join(', ')})`);
      } else indexes.push(`CREATE UNIQUE INDEX ${tableName}_unique_${++unique} ON ${tableName} (${columns.join(', ')})`);
    };
    for (const column of table.columns) if (column.unique && column.nocase) uniqueIndex([[{ type: 'ident', value: column.name }]]);
    for (const items of table.uniques) uniqueIndex(items);
    const keyOf = items => items.map(item => {
      const column = name(item[0]);
      return info.nocase.includes(column) || item.some(token => word(token) === 'NOCASE') ? `lower:${column}` : column;
    });
    if (info.keys.length) info.uniques.push(info.keys.map(column => info.nocase.includes(column) ? `lower:${column}` : column));
    for (const column of table.columns) if (column.unique) info.uniques.push(keyOf([[{ type: 'ident', value: column.name }]]));
    for (const items of table.uniques) info.uniques.push(keyOf(items));
    let fkNumber = 0;
    for (const fk of table.foreignKeys) {
      const parent = parsed[fk.table];
      if (!parent) throw new Error(`${tableName} references a missing table ${fk.table}`);
      const to = fk.columns ?? parent.primaryKey;
      foreignKeys.push(`ALTER TABLE ${tableName} ADD CONSTRAINT ${tableName}_fk_${++fkNumber} FOREIGN KEY ` +
        `(${fk.from.map(quoteName).join(', ')}) REFERENCES ${fk.table} (${to.map(quoteName).join(', ')})` +
        (fk.onDelete !== 'NO ACTION' ? ` ON DELETE ${fk.onDelete}` : '') +
        (fk.onUpdate !== 'NO ACTION' ? ` ON UPDATE ${fk.onUpdate}` : '') +
        ` DEFERRABLE INITIALLY ${fk.deferred ? 'DEFERRED' : 'IMMEDIATE'}`);
    }
  }

  for (const object of objects) {
    if (skipped(object.name) || skipped(object.tableName)) continue;
    if (object.type === 'index' && /^CREATE\s+UNIQUE/i.test(object.sql) && !/\bWHERE\b/i.test(object.sql)) {
      const tokens = tokenize(object.sql);
      const open = tokens.findIndex(token => token.value === '(');
      const [inner] = group(tokens, open);
      const items = splitTop(inner).map(item => significant(item).filter(token => !['ASC', 'DESC'].includes(word(token))));
      const info = tables[object.tableName];
      if (items.every(item => item.length === 1 || (item.length === 3 && word(item[2]) === 'NOCASE'))) {
        info.uniques.push(items.map(item => {
          const column = name(item[0]);
          return info.nocase.includes(column) || item.length === 3 ? `lower:${column}` : column;
        }));
      }
    }
    if (object.type === 'index') indexes.push(translateIndex(object, tables));
    else if (object.type === 'view') views.push(compact(translate(object.sql, catalog).text));
    else if (object.type === 'trigger') triggers.push(...translateTrigger(object, catalog));
  }
  // Full-text search over AI knowledge chunks, in place of the FTS5 table (ai-retrieval.mjs).
  indexes.push("CREATE INDEX ai_chunks_search ON ai_chunks USING gin (to_tsvector('simple'::regconfig, " +
    "COALESCE(heading, '') || ' ' || COALESCE(content, '')))");
  indexes.push(...messageSearchIndex, signedUpIndex);

  const functions = [...rowidFunctions].sort().map(column => `CREATE FUNCTION sqlite_next_${column}() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.${column} IS NULL THEN
    NEW.${column} := nextval(TG_ARGV[0]::regclass);
  ELSIF NEW.${column} > COALESCE(pg_sequence_last_value(TG_ARGV[0]::regclass), 0) THEN
    PERFORM setval(TG_ARGV[0]::regclass, NEW.${column});
  END IF;
  RETURN NEW;
END $$`);

  return { version, tables, sequences, create, keys, indexes, foreignKeys, views, functions, triggers };
}

function translateIndex(object, tables) {
  const tokens = tokenize(object.sql);
  const sig = significant(tokens);
  const unique = word(sig[1]) === 'UNIQUE';
  const on = sig.findIndex(token => word(token) === 'ON');
  const tableName = name(sig[on + 1]);
  const info = tables[tableName];
  const open = tokens.indexOf(sig[on + 2]);
  const [inner, after] = group(tokens, open);
  const items = splitTop(inner).map(item => {
    const itemSig = significant(item);
    let direction = '';
    if (['ASC', 'DESC'].includes(word(itemSig.at(-1)))) direction = word(itemSig.pop());
    const bare = itemSig.length === 1 && (itemSig[0].type === 'ident' || itemSig[0].type === 'quoted');
    const nocaseWord = itemSig.length === 3 && word(itemSig[1]) === 'COLLATE' && word(itemSig[2]) === 'NOCASE';
    let sql;
    let column = null;
    if (bare || nocaseWord) {
      column = name(itemSig[0]);
      sql = info.nocase.includes(column) || nocaseWord ? `sqlite_lower(${quoteName(column)})` : quoteName(column);
    } else sql = compact(translate(text(itemSig.map(token => ({ ...token, value: token.value + ' ' }))), { tables }).text);
    // NULLs sort first, as in SQLite; a NOT NULL column keeps the default, which its primary-key index shares.
    const nullable = column === null || !info.notNull.includes(column);
    if (direction === 'DESC') sql += nullable ? ' DESC NULLS LAST' : ' DESC';
    else if (nullable) sql += ' NULLS FIRST';
    return sql;
  });
  let where = '';
  const rest = significant(tokens.slice(after));
  if (word(rest[0]) === 'WHERE') {
    where = ' WHERE ' + compact(translate(text(rest.slice(1).map(token => ({ ...token, value: token.value + ' ' }))), { tables, trigger: tableName }).text);
  }
  return `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${object.name} ON ${tableName} (${items.join(', ')})${where}`;
}

function translateTrigger(object, catalog) {
  const tokens = tokenize(object.sql);
  const sig = significant(tokens);
  let i = 2;
  if (word(sig[i]) === 'IF') i += 3;
  i++;
  const timing = ['BEFORE', 'AFTER', 'INSTEAD'].includes(word(sig[i])) ? word(sig[i++]) : 'BEFORE';
  if (timing === 'INSTEAD') throw new Error('INSTEAD OF triggers have no translation: ' + object.name);
  const event = word(sig[i++]);
  let columns = '';
  if (event === 'UPDATE' && word(sig[i]) === 'OF') {
    const of = [];
    i++;
    while (word(sig[i]) !== 'ON') {
      if (sig[i].value !== ',') of.push(quoteName(name(sig[i])));
      i++;
    }
    columns = ' OF ' + of.join(', ');
  }
  const tableName = name(sig[i + 1]);
  i += 2;
  if (word(sig[i]) === 'FOR') i += 3;
  let when = '';
  const begin = sig.findIndex((token, index) => index >= i && word(token) === 'BEGIN');
  if (word(sig[i]) === 'WHEN') {
    const from = tokens.indexOf(sig[i + 1]);
    const to = tokens.indexOf(sig[begin]);
    when = ` WHEN (${compact(translate(text(tokens.slice(from, to)), { ...catalog, trigger: tableName }).text)})`;
  }
  const bodyStart = tokens.indexOf(sig[begin]) + 1;
  const bodyEnd = tokens.lastIndexOf(sig.at(-1));
  const body = text(tokens.slice(bodyStart, bodyEnd));
  const statements = body.split(/;\s*/).map(statement => statement.trim()).filter(Boolean)
    .map(statement => compact(translate(statement, { ...catalog, trigger: tableName }).text) + ';');
  const fn = `trigger_${object.name}`;
  const result = timing === 'BEFORE' ? (event === 'DELETE' ? 'OLD' : 'NEW') : 'NULL';
  return [`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  ${statements.join('\n  ')}
  RETURN ${result};
END $$`, `CREATE TRIGGER ${object.name} ${timing} ${event}${columns} ON ${tableName} FOR EACH ROW${when} EXECUTE FUNCTION ${fn}()`];
}

export function render(schema) {
  const list = items => '[\n' + items.map(item => '  ' + JSON.stringify(item)).join(',\n') + ',\n]';
  return `// Generated by scripts/postgres-schema.mjs from the SQLite schema (schema.mjs). Don't edit it by hand: add the
// SQLite migration, then run \`npm run postgres:schema\`. postgres-store.mjs applies it to an empty database.
export const version = ${schema.version};

// Per table: columns, their Postgres types, the integer key SQLite calls rowid (and its sequence), NOT NULL columns,
// NOCASE columns, and whether the table keeps SQLite's hidden rowid as a column.
export const tables = ${JSON.stringify(schema.tables, null, 1).replace(/\n\s*/g, ' ')};

export const sequences = ${list(schema.sequences)};

export const create = ${list(schema.create)};

export const keys = ${list(schema.keys)};

export const indexes = ${list(schema.indexes)};

export const foreignKeys = ${list(schema.foreignKeys)};

export const views = ${list(schema.views)};

export const functions = ${list(schema.functions)};

export const triggers = ${list(schema.triggers)};
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rendered = render(buildSchema());
  if (process.argv.includes('--check')) {
    const current = readFileSync(output, 'utf8');
    if (current !== rendered) {
      console.error('postgres-schema.mjs is out of date: run npm run postgres:schema');
      process.exit(1);
    }
  } else {
    writeFileSync(output, rendered);
    console.log(`Wrote ${output}`);
  }
}
