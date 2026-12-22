// Turns the app's SQL, written for SQLite, into Postgres SQL. The app keeps one SQL text per query; on Postgres each
// statement is translated once, when it is prepared (db.mjs caches the result with the statement).
//
// What changes, and why:
// - Parameters: `?`, `?NNN`, `$name`, `:name` and `@name` become `$1`, `$2`, ... (named ones keep one number each).
// - Identifiers in mixed case (aliases such as `created_at AS createdAt`) are quoted: Postgres folds unquoted names to
//   lower case, SQLite keeps them as written. Backtick and [bracket] identifiers become "double-quoted".
// - SQLite-only syntax: INSERT OR IGNORE (ON CONFLICT DO NOTHING), `a IS b` / `a IS NOT b` on values (IS [NOT]
//   DISTINCT FROM), GLOB (a regular expression), LIKE (ILIKE: SQLite's LIKE ignores ASCII case), COLLATE NOCASE
//   (lower() on both sides), scalar max()/min() (GREATEST/LEAST), CAST(... AS REAL/INTEGER/BLOB), `==`, LIMIT -1,
//   unary `+` (SQLite's "don't use an index" hint), INDEXED BY / NOT INDEXED.
// - SQLite functions: renamed where Postgres has its own (ifnull, instr, group_concat, json_object, json_group_array,
//   json_group_object, json_quote, json(), char, trim with two arguments); date(), time(), CURRENT_TIMESTAMP and
//   json_each() go to sqlite_* functions in the schema, which return what SQLite returns. json_extract, json_valid,
//   json_type, json_set, json_patch, json_remove, strftime, datetime, unixepoch, typeof and round(x, n) keep their
//   names: the Postgres schema defines them (postgres-functions.mjs).
// - `rowid` becomes the table's integer primary key when the statement names one table that has one.
// What it can't do is listed in the hand-off notes: queries whose meaning differs (an integer used as a truth value,
// GROUP BY with bare columns, a parameter whose type Postgres can't infer) are fixed in the query itself.

const keywords = new Set(`ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT BEFORE BEGIN
BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS CURRENT CURRENT_DATE
CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DETACH DISTINCT DO DROP EACH ELSE END
ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXISTS EXPLAIN FAIL FILTER FIRST FOLLOWING FOR FOREIGN FROM FULL GENERATED GLOB GROUP
GROUPS HAVING IF IGNORE IMMEDIATE IN INDEX INDEXED INITIALLY INNER INSERT INSTEAD INTERSECT INTO IS ISNULL JOIN KEY
LAST LEFT LIKE LIMIT MATCH MATERIALIZED NATURAL NO NOT NOTHING NOTNULL NULL NULLS OF OFFSET ON OR ORDER OTHERS OUTER
OVER PARTITION PLAN PRAGMA PRECEDING PRIMARY QUERY RAISE RANGE RECURSIVE REFERENCES REGEXP REINDEX RELEASE RENAME
REPLACE RESTRICT RETURNING RIGHT ROLLBACK ROW ROWS SAVEPOINT SELECT SET TABLE TEMP TEMPORARY THEN TIES TO TRANSACTION
TRIGGER TRUE FALSE UNBOUNDED UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT
ILIKE GREATEST LEAST`.split(/\s+/));

// Tokens: { type, value }. Types: ws, comment, string, ident, quoted, number, param, op.
export function tokenize(sql) {
  const tokens = [];
  let i = 0;
  const push = (type, end) => {
    tokens.push({ type, value: sql.slice(i, end) });
    i = end;
  };
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (/\s/.test(c)) {
      let j = i + 1;
      while (j < sql.length && /\s/.test(sql[j])) j++;
      push('ws', j);
    } else if (c === '-' && next === '-') {
      const j = sql.indexOf('\n', i);
      push('comment', j === -1 ? sql.length : j);
    } else if (c === '/' && next === '*') {
      const j = sql.indexOf('*/', i + 2);
      push('comment', j === -1 ? sql.length : j + 2);
    } else if (c === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") j += 2;
          else break;
        } else j++;
      }
      push('string', j + 1);
    } else if (c === '"' || c === '`') {
      let j = i + 1;
      while (j < sql.length && sql[j] !== c) j++;
      tokens.push({ type: 'quoted', value: '"' + sql.slice(i + 1, j).replaceAll('"', '""') + '"' });
      i = j + 1;
    } else if (c === '[' && /[A-Za-z_]/.test(next ?? '')) {
      const j = sql.indexOf(']', i);
      tokens.push({ type: 'quoted', value: '"' + sql.slice(i + 1, j) + '"' });
      i = j + 1;
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(next ?? ''))) {
      const match = /^(0x[0-9a-f]+|[0-9]*\.?[0-9]+(e[+-]?[0-9]+)?)/i.exec(sql.slice(i));
      push('number', i + match[0].length);
    } else if (/[A-Za-z_]/.test(c)) {
      const match = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i));
      push('ident', i + match[0].length);
    } else if (c === '?') {
      const match = /^\?[0-9]*/.exec(sql.slice(i));
      push('param', i + match[0].length);
    } else if ((c === '$' || c === '@' || (c === ':' && next !== ':' && sql[i - 1] !== ':')) && /[A-Za-z_]/.test(next ?? '')) {
      const match = /^.[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i));
      push('param', i + match[0].length);
    } else if (c === '$' && /[0-9]/.test(next ?? '')) {
      // Already Postgres-style ($1): kept, numbered as written.
      const match = /^\$[0-9]+/.exec(sql.slice(i));
      push('param', i + match[0].length);
    } else {
      const three = sql.slice(i, i + 3);
      const two = sql.slice(i, i + 2);
      if (three === '->>') push('op', i + 3);
      else if (['<=', '>=', '<>', '!=', '==', '||', '::', '->', '<<', '>>'].includes(two)) push('op', i + 2);
      else push('op', i + 1);
    }
  }
  return tokens;
}

const upper = token => token && token.type === 'ident' ? token.value.toUpperCase() : null;
const isWord = (token, word) => upper(token) === word;

// The SQLite GLOB pattern as a POSIX regular expression (the whole value must match).
export function globToRegex(pattern) {
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') out += '.*';
    else if (c === '?') out += '.';
    else if (c === '[') {
      const end = pattern.indexOf(']', i + 2);
      if (end === -1) {
        out += '\\[';
        continue;
      }
      let body = pattern.slice(i + 1, end);
      if (body[0] === '^') body = '^' + body.slice(1).replace(/\\/g, '\\\\');
      else body = body.replace(/\\/g, '\\\\');
      out += '[' + body + ']';
      i = end;
    } else if (/[.+(){}|^$\\]/.test(c)) out += '\\' + c;
    else out += c;
  }
  return out + '$';
}

// '$.a.b[0]' as a Postgres text-array path ('{a,b,0}'), or null when it isn't a plain path.
export function jsonPath(path) {
  if (path === '$') return '{}';
  if (!path.startsWith('$')) return null;
  const parts = [];
  let i = 1;
  while (i < path.length) {
    if (path[i] === '.') {
      if (path[i + 1] === '"') {
        const end = path.indexOf('"', i + 2);
        if (end === -1) return null;
        parts.push(path.slice(i + 2, end));
        i = end + 1;
      } else {
        const match = /^[^.[]+/.exec(path.slice(i + 1));
        if (!match) return null;
        parts.push(match[0]);
        i += 1 + match[0].length;
      }
    } else if (path[i] === '[') {
      const end = path.indexOf(']', i);
      const index = path.slice(i + 1, end);
      if (!/^[0-9]+$/.test(index)) return null;
      parts.push(index);
      i = end + 1;
    } else return null;
  }
  return '{' + parts.map(part => /^[A-Za-z0-9_]+$/.test(part) ? part : '"' + part.replace(/["\\]/g, '\\$&') + '"').join(',') + '}';
}

const quoteLiteral = text => "'" + text.replaceAll("'", "''") + "'";
const unquoteLiteral = token => token.value.slice(1, -1).replaceAll("''", "'");
const bare = value => value.replace(/^"|"$/g, '');

// Words that end an expression (a LIKE pattern, an operand) at the depth they appear.
const expressionEnd = new Set(['AND', 'OR', 'THEN', 'ELSE', 'END', 'WHEN', 'ESCAPE', 'ORDER', 'GROUP', 'LIMIT',
  'OFFSET', 'HAVING', 'UNION', 'EXCEPT', 'INTERSECT', 'WHERE', 'FROM', 'ON', 'JOIN', 'LEFT', 'INNER', 'CROSS', 'AS',
  'ASC', 'DESC', 'RETURNING', 'SET', 'NOT', 'IS', 'IN', 'BETWEEN', 'LIKE', 'ILIKE', 'GLOB', 'COLLATE', 'NULLS',
  'DO', 'VALUES', 'USING', 'WINDOW', 'FILTER', 'OVER']);
// Words before '(' that aren't function names.
const notFunctions = new Set(['AND', 'OR', 'NOT', 'IN', 'EXISTS', 'WHERE', 'ON', 'SELECT', 'FROM', 'WHEN', 'THEN',
  'ELSE', 'CASE', 'BY', 'AS', 'VALUES', 'JOIN', 'SET', 'HAVING', 'IS', 'LIKE', 'ILIKE', 'GLOB', 'BETWEEN', 'USING',
  'RETURNING', 'LIMIT', 'OFFSET', 'UNION', 'ALL', 'DISTINCT', 'INTO', 'WITH', 'MATERIALIZED', 'CONFLICT', 'DO',
  'UPDATE', 'OVER', 'FILTER', 'TABLE', 'RECURSIVE', 'CHECK', 'DEFAULT', 'KEY', 'REFERENCES', 'UNIQUE', 'EXCEPT',
  'INTERSECT', 'END']);
const comparison = new Set(['=', '==', '!=', '<>', '<', '>', '<=', '>=']);
const arithmetic = new Set(['+', '-', '*', '/', '%']);
const booleanBefore = new Set(['WHERE', 'AND', 'OR', 'NOT', 'WHEN', 'HAVING', 'ON']);
const booleanAfter = new Set(['AND', 'OR', 'THEN', 'ORDER', 'GROUP', 'LIMIT', 'HAVING', 'UNION', 'RETURNING']);

// A statement's significant tokens with their depth and matching parentheses; edits are applied by toString().
class Statement {
  constructor(text, catalog) {
    this.catalog = catalog;
    this.all = tokenize(text);
    this.sig = this.all.filter(token => token.type !== 'ws' && token.type !== 'comment');
    this.depth = [];
    this.close = new Map();
    this.open = new Map();
    const stack = [];
    this.sig.forEach((token, k) => {
      if (token.type === 'op' && token.value === ')') {
        const open = stack.pop();
        this.close.set(open, k);
        this.open.set(k, open);
      }
      this.depth[k] = stack.length;
      if (token.type === 'op' && token.value === '(') stack.push(k);
    });
    this.before = new Map();
    this.after = new Map();
    this.tables = this.#tables();
  }
  at(k) {
    return this.sig[k];
  }
  word(k) {
    return upper(this.sig[k]);
  }
  is(k, value) {
    const token = this.sig[k];
    return token?.type === 'op' && token.value === value;
  }
  set(k, value, type = 'ident') {
    this.sig[k].value = value;
    this.sig[k].type = type;
  }
  drop(k) {
    this.set(k, '', 'ws');
  }
  wrapBefore(k, text) {
    this.before.set(k, text + (this.before.get(k) ?? ''));
  }
  wrapAfter(k, text) {
    this.after.set(k, (this.after.get(k) ?? '') + text);
  }
  toString() {
    const index = new Map(this.sig.map((token, k) => [token, k]));
    return this.all.map(token => {
      const k = index.get(token);
      if (k === undefined) return token.value;
      return (this.before.get(k) ?? '') + token.value + (this.after.get(k) ?? '');
    }).join('');
  }
  // A function call starts at k: a name followed by '('.
  isCall(k) {
    const token = this.at(k);
    return (token?.type === 'ident' || token?.type === 'quoted') && this.is(k + 1, '(') &&
      !notFunctions.has(this.word(k)) && !this.is(k - 1, '.');
  }
  // The arguments of the call at k, as [first, last] index pairs.
  args(k) {
    const open = k + 1;
    const close = this.close.get(open);
    const list = [];
    let start = open + 1;
    for (let j = open + 1; j <= close; j++) {
      if (j === close || (this.is(j, ',') && this.depth[j] === this.depth[open] + 1)) {
        if (j > start) list.push([start, j - 1]);
        start = j + 1;
      }
    }
    return list;
  }
  // The call whose parentheses contain k, if any.
  enclosingCall(k) {
    for (let j = k - 1; j >= 0; j--) {
      if (this.is(j, '(') && this.close.get(j) > k) return this.isCall(j - 1) ? j - 1 : null;
    }
    return null;
  }
  // The first token of the operand that ends at k.
  operandStart(k) {
    let j = k;
    if (this.is(j, ')')) {
      j = this.open.get(j);
      if (this.at(j - 1) && (this.at(j - 1).type === 'ident' || this.at(j - 1).type === 'quoted') && !notFunctions.has(this.word(j - 1))) j--;
      if (this.word(j - 1) === 'CAST' || this.word(j - 1) === 'EXISTS') j--;
      return j;
    }
    while (this.is(j - 1, '.') && this.at(j - 2)) j -= 2;
    return j;
  }
  // The last token of the operand that starts at k.
  operandEnd(k) {
    let j = k;
    if (this.word(j) === 'CAST' || this.word(j) === 'EXISTS') j++;
    if (this.isCall(j)) return this.close.get(j + 1);
    if (this.is(j, '(')) return this.close.get(j);
    if (this.word(j) === 'CASE') {
      let depth = 0;
      for (let i = j; i < this.sig.length; i++) {
        if (this.word(i) === 'CASE') depth++;
        if (this.word(i) === 'END' && --depth === 0) return i;
      }
    }
    while (this.is(j + 1, '.') && this.at(j + 2)) j += 2;
    if (this.is(j + 1, '::')) j += 2;
    return j;
  }
  // The last token of the expression that starts at k (to the next AND, comma, closing parenthesis...).
  expressionEnd(k) {
    const depth = this.depth[k];
    let j = k;
    for (; j < this.sig.length; j++) {
      if (this.depth[j] < depth || (this.depth[j] === depth && (this.is(j, ',') || this.is(j, ';') ||
        this.is(j, ')') || comparison.has(this.at(j).value) || (expressionEnd.has(this.word(j)) && j > k)))) break;
    }
    return j - 1;
  }
  // Whether the expression from first to last is a whole truth value: a WHERE, AND, OR, WHEN or ON operand.
  isBooleanTerm(first, last) {
    let before = first - 1;
    let after = last + 1;
    while (this.is(before, '(') && this.is(after, ')') && this.open.get(after) === before && !this.isCall(before - 1)) {
      before--;
      after++;
    }
    // Nothing outside binds tighter than the term: it is a whole operand of AND, OR, NOT, WHERE, WHEN or ON.
    const free = (j, side) => j < 0 || j >= this.sig.length || this.is(j, ',') || this.is(j, ';') ||
      (this.is(j, '(') && !this.isCall(j - 1) && !['IN', 'VALUES'].includes(this.word(j - 1))) || this.is(j, ')') ||
      (this.at(j).type !== 'op' && !['IS', 'IN', 'NOT', 'BETWEEN', 'LIKE', 'ILIKE', 'GLOB', 'COLLATE', 'ESCAPE', 'CASE',
        'VALUES', 'DEFAULT', 'SET', ...(side === 'before' ? ['LIMIT', 'OFFSET', 'BY'] : [])].includes(this.word(j)) &&
        this.at(j).type !== 'number' && this.at(j).type !== 'string' && this.at(j).type !== 'param');
    // CASE x WHEN 1 THEN ...: a value to compare, not a condition.
    if (this.word(before) === 'WHEN') {
      const start = this.caseStart(before);
      if (start !== null && this.word(start + 1) !== 'WHEN') return false;
    }
    if (free(before, 'before') && free(after, 'after') && (booleanBefore.has(this.word(before)) || ['AND', 'OR', 'THEN'].includes(this.word(after)))) return true;
    if (this.word(before) === 'NOT' && free(before - 1, 'before') && free(after, 'after')) return true;
    // A branch of a CASE that is itself a truth value.
    if (['THEN', 'ELSE'].includes(this.word(before)) && ['WHEN', 'ELSE', 'END'].includes(this.word(after))) {
      const start = this.caseStart(before);
      if (start !== null) return this.isBooleanTerm(start, this.operandEnd(start));
    }
    return false;
  }
  // The CASE that a THEN, ELSE, WHEN or END at k belongs to.
  caseStart(k) {
    let depth = 0;
    for (let j = k - 1; j >= 0; j--) {
      if (this.depth[j] !== this.depth[k]) continue;
      if (this.word(j) === 'END') depth++;
      else if (this.word(j) === 'CASE') {
        if (depth === 0) return j;
        depth--;
      }
    }
    return null;
  }
  // Tables the statement names, with their aliases and the depth they appear at.
  #tables() {
    const found = [];
    const tables = this.catalog.tables ?? {};
    for (let k = 0; k < this.sig.length - 1; k++) {
      const w = this.word(k);
      if (!['FROM', 'JOIN', 'INTO', 'UPDATE', 'ON', 'TABLE'].includes(w) && !(this.is(k, ',') && found.length)) continue;
      const token = this.at(k + 1);
      if (token.type !== 'ident' && token.type !== 'quoted') continue;
      const table = bare(token.value).toLowerCase();
      if (!tables[table] || this.is(k + 2, '(') || this.is(k + 2, '.')) continue;
      let alias = table;
      let next = this.at(k + 2);
      if (upper(next) === 'AS') next = this.at(k + 3);
      if (next && (next.type === 'ident' || next.type === 'quoted') && !keywords.has(next.value.toUpperCase())) alias = bare(next.value);
      found.push({ table, alias, depth: this.depth[k + 1], at: k + 1 });
    }
    return found;
  }
  tableFor(qualifier) {
    if (['NEW', 'OLD'].includes(qualifier.toUpperCase()) && this.catalog.trigger) return this.catalog.trigger;
    return this.tables.find(entry => entry.alias === qualifier || entry.table === qualifier)?.table ?? null;
  }
  // The table and column a column reference at k (its last token) names, when the catalog knows it.
  column(k) {
    const token = this.at(k);
    if (!token || (token.type !== 'ident' && token.type !== 'quoted') || this.is(k + 1, '(')) return null;
    const name = bare(token.value);
    const tables = this.catalog.tables ?? {};
    if (this.is(k - 1, '.')) {
      const table = this.tableFor(bare(this.at(k - 2).value));
      return table && tables[table].types?.[name] ? { table, name } : null;
    }
    const depth = this.depth[k];
    const candidates = this.tables.filter(entry => tables[entry.table].types?.[name]);
    const near = candidates.filter(entry => entry.depth === depth);
    const pick = near.length ? near : candidates.filter(entry => entry.depth < depth);
    const tablesFound = [...new Set(pick.map(entry => entry.table))];
    if (tablesFound.length === 1) return { table: tablesFound[0], name };
    if (!pick.length && this.catalog.trigger && tables[this.catalog.trigger]?.types?.[name]) return { table: this.catalog.trigger, name };
    return null;
  }
  columnType(k) {
    const found = this.column(k);
    return found ? this.catalog.tables[found.table].types[found.name] : null;
  }
}

/**
 * @typedef {{ tables: Record<string, { primaryKey: string | null, columns: string[], types: Record<string, string>,
 *   notNull: string[], nocase: string[], rowid?: boolean }>, trigger?: string }} Catalog
 * @typedef {{ text: string, names: string[] | null, count: number, jsonParams: number[], insertInto: string | null,
 *   returning: boolean, command: string }} Translation
 */

/**
 * @param {string} sql
 * @param {Catalog} [catalog]
 * @returns {Translation}
 */
export function translate(sql, catalog = { tables: {} }) {
  if (/^\s*PRAGMA\s+defer_foreign_keys\s*=\s*(ON|1|TRUE)\s*;?\s*$/i.test(sql)) {
    return { text: 'SET CONSTRAINTS ALL DEFERRED', names: null, count: 0, jsonParams: [], insertInto: null, returning: false, command: 'SET' };
  }
  // Result columns are named as SQLite names them: an expression without an alias by its text.
  const resultNames = [];
  sql = nameResults(new Statement(sql, catalog), resultNames);
  // Parameters, quoting and literals.
  const tokens = tokenize(sql);
  const names = [];
  let positional = 0;
  let named = false;
  let numbered = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'param') {
      if (token.value === '?') token.value = '$' + (++positional);
      else if (token.value[0] === '?') {
        token.value = '$' + token.value.slice(1);
        numbered = Math.max(numbered, Number(token.value.slice(1)));
      } else if (/^\$[0-9]/.test(token.value)) numbered = Math.max(numbered, Number(token.value.slice(1)));
      else {
        named = true;
        const name = token.value.slice(1);
        let at = names.indexOf(name);
        if (at === -1) at = names.push(name) - 1;
        token.value = '$' + (at + 1);
      }
    } else if (token.type === 'ident' && /[a-z]/.test(token.value) && /[A-Z]/.test(token.value) && !keywords.has(token.value.toUpperCase())) {
      token.type = 'quoted';
      token.value = '"' + token.value + '"';
    } else if (token.type === 'ident' && /^x$/i.test(token.value) && tokens[i + 1]?.type === 'string') {
      // X'hex': a blob literal.
      token.value = "'\\x" + tokens[i + 1].value.slice(1, -1) + "'::bytea";
      token.type = 'string';
      tokens[i + 1].value = '';
      tokens[i + 1].type = 'ws';
    }
  }
  if (named && positional) throw new Error('A statement mixes named and positional parameters: ' + sql);
  const count = named ? names.length : Math.max(positional, numbered);
  let text = tokens.map(token => token.value).join('');
  const jsonParams = new Set();

  text = structure(new Statement(text, catalog));
  text = functions(new Statement(text, catalog), jsonParams);
  text = jsonValues(new Statement(text, catalog), jsonParams);
  text = operators(new Statement(text, catalog));
  text = ordering(new Statement(text, catalog));

  text = text.replace(/\/\*sqlite-name:(\d+)\*\//g, (_, at) => ' AS "' + resultNames[Number(at)].replaceAll('"', '""') + '"');
  const final = new Statement(text, catalog);
  const command = final.word(0) ?? '';
  const write = final.sig.some(token => ['INSERT', 'UPDATE', 'DELETE'].includes(upper(token)));
  let insertInto = null;
  const insert = final.sig.findIndex(token => upper(token) === 'INSERT');
  if (insert !== -1 && final.word(insert + 1) === 'INTO') insertInto = bare(final.at(insert + 2).value).toLowerCase();
  const returning = final.sig.some((token, k) => upper(token) === 'RETURNING' && final.depth[k] === 0);
  return { text, names: named ? names : null, count, jsonParams: [...jsonParams].sort((a, b) => a - b), insertInto, returning, command, write };
}

// Marks each result column of the statement's own SELECT that SQLite names by its text (an expression without an
// alias); translate() gives it that name with AS. Postgres would call count(*) "count" and 1 "?column?".
// Words that stand for a value, not a column.
const valueWords = new Set(['NULL', 'TRUE', 'FALSE', 'CURRENT_TIMESTAMP', 'CURRENT_DATE', 'CURRENT_TIME']);

function nameResults(s, resultNames) {
  let select = -1;
  for (let k = 0; k < s.sig.length; k++) {
    if (s.depth[k] !== 0) continue;
    const w = s.word(k);
    if (w === 'SELECT') {
      select = k;
      break;
    }
    if (!['WITH', 'RECURSIVE', 'AS', 'MATERIALIZED', 'NOT'].includes(w) && !s.is(k, ',') && !s.is(k, '(') && !s.is(k, ')') &&
      s.at(k).type !== 'ident' && s.at(k).type !== 'quoted') return s.toString();
  }
  if (select === -1) return s.toString();
  let first = select + 1;
  if (['DISTINCT', 'ALL'].includes(s.word(first))) first++;
  const items = [];
  let start = first;
  for (let j = first; j <= s.sig.length; j++) {
    const ends = j === s.sig.length || (s.depth[j] === 0 && (s.is(j, ',') || s.is(j, ';') ||
      ['FROM', 'WHERE', 'GROUP', 'ORDER', 'LIMIT', 'UNION', 'EXCEPT', 'INTERSECT', 'WINDOW', 'HAVING'].includes(s.word(j))));
    if (!ends) continue;
    if (j > start) items.push([start, j - 1]);
    if (j === s.sig.length || !s.is(j, ',')) break;
    start = j + 1;
  }
  const identifier = token => token && (token.type === 'ident' || token.type === 'quoted') && !keywords.has(token.value.toUpperCase());
  for (const [from, to] of items) {
    if (s.word(to - 1) === 'AS') continue;
    if (to > from && identifier(s.at(to)) && !s.is(to - 1, '.') && (s.at(to - 1).type !== 'op' || s.is(to - 1, ')'))) continue;
    if (s.is(to, '*')) continue;
    // A column, even one named like a keyword (key, value, type): SQLite names it by itself, and so does Postgres.
    const column = token => token && (token.type === 'ident' || token.type === 'quoted') && !valueWords.has(token.value.toUpperCase());
    if (from === to && column(s.at(from))) continue;
    if (to - from === 2 && s.is(from + 1, '.') && column(s.at(to))) continue;
    const sourceTokens = s.all.slice(s.all.indexOf(s.at(from)), s.all.indexOf(s.at(to)) + 1);
    resultNames.push(sourceTokens.map(token => token.value).join(''));
    s.wrapAfter(to, `/*sqlite-name:${resultNames.length - 1}*/`);
  }
  return s.toString();
}

// ->> and ->, joins without ON, INSERT OR IGNORE, INDEXED BY, LIMIT -1.
function structure(s) {
  let orIgnore = false;
  for (let k = 0; k < s.sig.length; k++) {
    const w = s.word(k);
    if (w === 'UPDATE' && s.word(k + 1) === 'OR' && s.word(k + 2) === 'IGNORE' && k === 0) {
      updateOrIgnore(s);
    } else if (w === 'INSERT' && s.word(k + 1) === 'OR') {
      const action = s.word(k + 2);
      s.drop(k + 1);
      s.drop(k + 2);
      if (action === 'IGNORE') orIgnore = true;
      else if (!['ABORT', 'FAIL', 'ROLLBACK'].includes(action)) throw new Error('INSERT OR ' + action + ' has no Postgres form');
    } else if (s.is(k, '->>') || s.is(k, '->')) {
      // SQLite's JSON operators on text: json_extract (->> gives SQL values; -> gives JSON, used here only as text).
      const start = s.operandStart(k - 1);
      const right = s.at(k + 1);
      let path = right.value;
      if (right.type === 'string' && !unquoteLiteral(right).startsWith('$')) path = quoteLiteral('$.' + unquoteLiteral(right));
      else if (right.type === 'number') path = quoteLiteral('$[' + right.value + ']');
      s.wrapBefore(start, 'json_extract(');
      s.set(k, ',', 'op');
      s.set(k + 1, path, right.type);
      s.wrapAfter(k + 1, ')');
    } else if (w === 'JOIN' && s.word(k - 1) === 'CROSS') {
      // SQLite's CROSS JOIN fixes the join order and may have an ON clause; Postgres's may not.
      const depth = s.depth[k];
      for (let j = k + 1; j < s.sig.length; j++) {
        if (s.depth[j] < depth) break;
        if (s.depth[j] > depth) continue;
        if (s.word(j) === 'ON' || s.word(j) === 'USING') {
          s.drop(k - 1);
          break;
        }
        if (['JOIN', 'WHERE', 'GROUP', 'ORDER', 'LIMIT', 'UNION'].includes(s.word(j)) || s.is(j, ',')) break;
      }
    } else if (w === 'JOIN' && !['CROSS', 'NATURAL'].includes(s.word(k - 1))) {
      // SQLite allows a join with no ON clause (a cross join).
      const depth = s.depth[k];
      let hasOn = false;
      for (let j = k + 1; j < s.sig.length; j++) {
        if (s.depth[j] < depth) break;
        if (s.depth[j] > depth) continue;
        const v = s.word(j);
        if (v === 'ON' || v === 'USING') {
          hasOn = true;
          break;
        }
        if (['JOIN', 'WHERE', 'GROUP', 'ORDER', 'LIMIT', 'UNION', 'EXCEPT', 'INTERSECT', 'WINDOW'].includes(v) || s.is(j, ',') || s.is(j, ';')) break;
      }
      if (!hasOn) {
        if (['INNER', 'LEFT'].includes(s.word(k - 1)) && s.word(k - 1) === 'INNER') s.drop(k - 1);
        if (s.word(k - 1) !== 'LEFT') s.set(k, 'CROSS JOIN');
      }
    } else if (w === 'INDEXED' && s.word(k - 1) === 'NOT') {
      s.drop(k - 1);
      s.drop(k);
    } else if (w === 'INDEXED' && s.word(k + 1) === 'BY') {
      s.drop(k);
      s.drop(k + 1);
      s.drop(k + 2);
    } else if (w === 'LIMIT' && s.is(k + 1, '-') && s.at(k + 2)?.value === '1') {
      s.drop(k + 1);
      s.set(k + 2, 'ALL');
    }
  }
  if (orIgnore && !s.sig.some((token, k) => upper(token) === 'CONFLICT' && s.word(k - 1) === 'ON')) {
    const returning = s.sig.findIndex((token, k) => upper(token) === 'RETURNING' && s.depth[k] === 0);
    if (returning === -1) {
      let last = s.sig.length - 1;
      while (last > 0 && s.is(last, ';')) last--;
      s.wrapAfter(last, ' ON CONFLICT DO NOTHING');
    } else s.wrapBefore(returning, 'ON CONFLICT DO NOTHING ');
  }
  return s.toString();
}

// UPDATE OR IGNORE skips a row whose new values would break a unique key: here the rows are left out up front.
function updateOrIgnore(s) {
  s.drop(1);
  s.drop(2);
  const tableName = bare(s.at(3).value).toLowerCase();
  const table = s.catalog.tables?.[tableName];
  if (!table) throw new Error('UPDATE OR IGNORE on a table the catalog lacks: ' + tableName);
  const setAt = s.sig.findIndex((token, k) => upper(token) === 'SET' && s.depth[k] === 0);
  const values = new Map();
  let k = setAt + 1;
  let end = s.sig.length;
  while (k < s.sig.length) {
    const column = bare(s.at(k).value);
    const from = k + 2;
    let j = from;
    while (j < s.sig.length && !(s.depth[j] === 0 && (s.is(j, ',') || ['WHERE', 'RETURNING', 'FROM'].includes(s.word(j))))) j++;
    values.set(column, s.sig.slice(from, j).map(token => token.value).join(' '));
    if (!s.is(j, ',')) {
      end = j;
      break;
    }
    k = j + 1;
  }
  const conflicts = (table.uniques ?? []).filter(key => key.some(entry => values.has(entry.replace(/^lower:/, '')))).map(key =>
    'NOT EXISTS (SELECT 1 FROM ' + tableName + ' sqlite_conflict WHERE sqlite_conflict.ctid <> ' + tableName + '.ctid AND ' +
    key.map(entry => {
      const column = entry.replace(/^lower:/, '');
      const value = values.has(column) ? '(' + values.get(column) + ')' : tableName + '.' + column;
      return entry.startsWith('lower:') ? `sqlite_lower(sqlite_conflict.${column}) = sqlite_lower(${value})` : `sqlite_conflict.${column} = ${value}`;
    }).join(' AND ') + ')');
  if (!conflicts.length) return;
  const where = s.word(end) === 'WHERE' ? end : -1;
  if (where === -1) {
    const before = end < s.sig.length ? end : s.sig.length - 1;
    if (end < s.sig.length) s.wrapBefore(before, 'WHERE ' + conflicts.join(' AND ') + ' ');
    else s.wrapAfter(before, ' WHERE ' + conflicts.join(' AND '));
    return;
  }
  let last = where + 1;
  while (last + 1 < s.sig.length && !(s.depth[last + 1] === 0 && (s.word(last + 1) === 'RETURNING' || s.is(last + 1, ';')))) last++;
  s.wrapBefore(where + 1, '(');
  s.wrapAfter(last, ') AND ' + conflicts.join(' AND '));
}

// SQLite functions: renamed, or sent to the sqlite_* functions of the schema (postgres-functions.mjs).
function functions(s, jsonParams) {
  // A value SQLite stores as whatever type it has, as JSON for Postgres: a parameter goes as JSON text.
  const asJson = ([first, last]) => {
    if (first === last && s.at(first).type === 'param') {
      jsonParams.add(Number(s.at(first).value.slice(1)));
      s.wrapAfter(first, '::json');
    } else if (first === last && s.at(first).type === 'string') {
      s.wrapBefore(first, 'to_json(');
      s.wrapAfter(first, '::text)');
    } else if (!(s.word(first) === 'JSON' && s.isCall(first) && s.close.get(first + 1) === last)) {
      s.wrapBefore(first, 'to_json(');
      s.wrapAfter(last, ')');
    }
  };
  for (let k = 0; k < s.sig.length; k++) {
    const token = s.at(k);
    const w = s.word(k);
    if (w === 'CAST' && s.is(k + 1, '(')) {
      const close = s.close.get(k + 1);
      for (let j = k + 2; j < close; j++) {
        if (s.word(j) === 'AS' && s.depth[j] === s.depth[k + 1] + 1) {
          const type = s.word(j + 1);
          // SQLite's CAST to a number never fails: it reads the number a text starts with ('' and 'abc' are 0) and
          // truncates toward zero. sqlite_integer and sqlite_real (postgres-functions.mjs) do the same.
          if (type === 'REAL' || type === 'INTEGER' || type === 'INT') {
            s.set(k, type === 'REAL' ? 'sqlite_real' : 'sqlite_integer');
            s.drop(j);
            s.drop(j + 1);
          } else if (type === 'BLOB') s.set(j + 1, 'bytea');
          else if (type === 'NUMERIC') s.set(j + 1, 'numeric');
        }
      }
      continue;
    }
    if (w === 'CURRENT_TIMESTAMP' || w === 'CURRENT_DATE' || w === 'CURRENT_TIME') {
      s.set(k, 'sqlite_' + w.toLowerCase() + '()');
      continue;
    }
    if (s.is(k, '==')) {
      token.value = '=';
      continue;
    }
    if (token.type === 'op' && token.value === '+' && s.at(k + 1) && ['ident', 'quoted'].includes(s.at(k + 1).type) &&
      (k === 0 || (s.at(k - 1).type === 'op' && ['(', ',', '='].includes(s.at(k - 1).value)) ||
        ['BY', 'SELECT', 'WHERE', 'AND', 'OR', 'ON', 'THEN', 'ELSE', 'WHEN'].includes(s.word(k - 1)))) {
      // Unary + (SQLite's way to keep a column off an index).
      token.value = '';
      continue;
    }
    if (!s.isCall(k) || token.type !== 'ident') continue;
    const fn = token.value.toLowerCase();
    const args = s.args(k);
    const close = s.close.get(k + 1);
    if ((fn === 'max' || fn === 'min') && args.length > 1) s.set(k, fn === 'max' ? 'GREATEST' : 'LEAST');
    else if (fn === 'ifnull') s.set(k, 'COALESCE');
    // SQLite folds ASCII case only, whatever the text's collation.
    else if (fn === 'lower' || fn === 'upper') s.set(k, 'sqlite_' + fn);
    else if (fn === 'instr') s.set(k, 'strpos');
    // Postgres' round(x) rounds halves to even; SQLite's, away from zero (postgres-functions.mjs).
    else if (fn === 'round' && args.length === 1) s.wrapAfter(args[0][1], ', 0');
    else if (fn === 'group_concat') {
      s.set(k, 'string_agg');
      if (args.length === 1) {
        s.wrapAfter(args[0][1], "::text, ','");
      } else s.wrapAfter(args[0][1], '::text');
    } else if (fn === 'json_object') {
      // Postgres can't type a bare parameter here: a key goes as text, a value as JSON.
      s.set(k, 'json_build_object');
      args.forEach(([first, last], i) => {
        if (first !== last || s.at(first).type !== 'param') return;
        if (i % 2) asJson([first, last]);
        else s.wrapAfter(first, '::text');
      });
    }
    else if (fn === 'json_group_array' || fn === 'json_group_object') {
      const distinct = s.word(k + 2) === 'DISTINCT';
      const kind = distinct ? 'jsonb' : 'json';
      if (distinct) {
        for (let j = k + 3; j < close; j++) if (s.word(j) === 'JSON_OBJECT' && s.isCall(j)) s.set(j, 'jsonb_build_object');
      }
      s.set(k, fn === 'json_group_array' ? `${kind}_agg` : `${kind}_object_agg`);
      s.wrapBefore(k, 'COALESCE(');
      s.wrapAfter(close, fn === 'json_group_array' ? `, '[]'::${kind})` : `, '{}'::${kind})`);
    } else if (fn === 'json') {
      s.set(k, '');
      s.wrapAfter(close, '::json');
    } else if (fn === 'json_set') {
      s.set(k, 'sqlite_json_set');
      for (let i = 2; i < args.length; i += 2) asJson(args[i]);
    } else if (fn === 'json_quote' && args.length === 1 && s.word(args[0][0]) === 'JSON_EXTRACT' && s.isCall(args[0][0]) &&
      s.close.get(args[0][0] + 1) === args[0][1]) {
      s.set(k, '');
      s.set(args[0][0], 'sqlite_json_raw');
    } else if (fn === 'contact_matches' && args.length === 4) asJson(args[2]);
    else if (fn === 'contact_latest') {
      // A contact's last-seen time for every contact a filter or sort reads: json_extract without its SET clause, which
      // the planner inlines (sqlite_json_extract in postgres-functions.mjs). No index matches an argument.
      for (const [first, last] of args) {
        if (s.word(first) === 'JSON_EXTRACT' && s.isCall(first) && s.close.get(first + 1) === last) s.set(first, 'sqlite_json_extract');
      }
    }
    else if (fn === 'char' && args.length === 1) s.set(k, 'chr');
    else if (fn === 'trim' && args.length === 2) s.set(k, 'btrim');
    else if (['date', 'time', 'json_each', 'json_tree', 'julianday', 'total', 'printf'].includes(fn)) s.set(k, 'sqlite_' + fn);
    else if (fn === 'likely' || fn === 'unlikely') s.set(k, '');
  }
  return s.toString();
}

// json_extract returns text on Postgres. Where SQLite's result would be a number, or a column the app reads, it
// takes the forms that keep SQLite's types.
function jsonValues(s, jsonParams) {
  const statementWords = new Set(s.sig.filter((token, k) => s.depth[k] === 0).map(token => upper(token)));
  const plainSelect = !['DISTINCT', 'UNION', 'GROUP', 'INTERSECT', 'EXCEPT'].some(word => statementWords.has(word));
  for (let k = 0; k < s.sig.length; k++) {
    if (!(s.word(k) === 'JSON_EXTRACT' && s.isCall(k))) continue;
    const close = s.close.get(k + 1);
    const before = s.at(k - 1);
    const after = s.at(close + 1);
    const enclosing = s.enclosingCall(k);
    const outer = enclosing === null ? null : s.word(enclosing);
    const number = j => s.at(j)?.type === 'number' || (s.is(j, '-') && s.at(j + 1)?.type === 'number');
    let numeric = false;
    if (outer && ['SUM', 'AVG', 'TOTAL', 'SQLITE_TOTAL', 'ROUND', 'ABS'].includes(outer) && s.is(k - 1, '(') && s.is(close + 1, ')')) numeric = true;
    if (before?.type === 'op' && arithmetic.has(before.value) && !s.is(k - 2, '(') && !s.is(k - 2, ',') && s.word(k - 2) !== 'SELECT') numeric = true;
    if (after?.type === 'op' && arithmetic.has(after.value)) numeric = true;
    if (before?.type === 'op' && comparison.has(before.value) && s.at(k - 2)?.type === 'number') numeric = true;
    // Compared with a number column, SQLite compares as numbers.
    const numberColumn = j => ['bigint', 'double precision'].includes(s.columnType(j));
    if (before?.type === 'op' && comparison.has(before.value) && numberColumn(k - 2)) numeric = true;
    if (after?.type === 'op' && comparison.has(after.value) && s.operandEnd(close + 2) === close + 2 + (s.is(close + 3, '.') ? 2 : 0) &&
      numberColumn(s.operandEnd(close + 2))) numeric = true;
    if (after?.type === 'op' && comparison.has(after.value) && number(close + 2)) numeric = true;
    if (outer && ['COALESCE', 'IFNULL', 'GREATEST', 'LEAST', 'NULLIF'].includes(outer) &&
      s.args(enclosing).some(([first, last]) => (first === last && s.at(first).type === 'number') || (last === first + 1 && number(first)))) numeric = true;
    if (numeric) {
      s.set(k, 'sqlite_json_number');
      continue;
    }
    // Compared with a parameter: as text, whatever type the parameter has elsewhere.
    const paramAfter = after?.type === 'op' && ['=', '<>', '!='].includes(after.value) && s.at(close + 2)?.type === 'param' &&
      !s.is(close + 3, '::');
    if (paramAfter) {
      s.wrapBefore(close + 2, 'CAST(');
      s.wrapAfter(close + 2, ' AS text)');
      continue;
    }
    // Compared with json(...): as JSON values.
    if (after?.type === 'op' && after.value === '=' && s.is(close + 2, '(') && s.is(s.close.get(close + 2) + 1, '::')) {
      s.set(k, 'sqlite_json_value');
      s.wrapAfter(close, '::jsonb');
      s.wrapAfter(s.close.get(close + 2) + 2, 'b');
      continue;
    }
    // A column of the result: typed as SQLite returns it (the driver reads json; see postgres-store.mjs).
    const item = (s.word(k - 1) === 'SELECT' || s.is(k - 1, ',')) && (upper(after) === 'AS' || s.is(close + 1, ',') || upper(after) === 'FROM');
    if (item && s.depth[k] === 0 && plainSelect && s.word(0) !== 'INSERT') {
      const alias = upper(after) === 'AS' ? bare(s.at(close + 2).value) : null;
      const ordered = alias && s.sig.some((token, j) => s.depth[j] === 0 && j > close + 2 && bare(token.value) === alias);
      if (!ordered) s.set(k, 'sqlite_json_value');
    }
  }
  return s.toString();
}

// IS, GLOB, LIKE, COLLATE NOCASE, rowid, ON CONFLICT scoping, truth values and untyped parameters.
function operators(s) {
  const tables = s.catalog.tables ?? {};
  // Assignment targets of SET lists, which keep their case.
  const assigned = new Set();
  for (let k = 0; k < s.sig.length; k++) {
    if (s.word(k) !== 'SET') continue;
    const depth = s.depth[k];
    let expectTarget = true;
    for (let j = k + 1; j < s.sig.length; j++) {
      if (s.depth[j] < depth) break;
      if (s.depth[j] === depth && ['WHERE', 'FROM', 'RETURNING', 'ON'].includes(s.word(j))) break;
      if (s.depth[j] !== depth) continue;
      if (expectTarget && (s.at(j).type === 'ident' || s.at(j).type === 'quoted')) {
        assigned.add(j);
        expectTarget = false;
      } else if (s.is(j, ',')) expectTarget = true;
    }
  }
  const nocaseColumn = k => {
    const found = s.column(k);
    return Boolean(found && tables[found.table].nocase?.includes(found.name));
  };
  const lower = (first, last) => {
    s.wrapBefore(first, 'sqlite_lower(');
    s.wrapAfter(last, ')');
  };
  for (let k = 0; k < s.sig.length; k++) {
    const token = s.at(k);
    const w = s.word(k);
    const next = s.at(k + 1);
    if (w === 'IS' && !['NULL', 'NOT', 'TRUE', 'FALSE', 'DISTINCT'].includes(upper(next))) {
      s.set(k, 'IS NOT DISTINCT FROM');
    } else if (w === 'IS' && upper(next) === 'NOT' && !['NULL', 'TRUE', 'FALSE', 'DISTINCT'].includes(s.word(k + 2))) {
      s.set(k, 'IS DISTINCT FROM');
      s.drop(k + 1);
    } else if (w === 'GLOB') {
      const negated = s.word(k - 1) === 'NOT';
      if (next?.type === 'string') {
        s.set(k, negated ? '!~' : '~', 'op');
        if (negated) s.drop(k - 1);
        next.value = quoteLiteral(globToRegex(unquoteLiteral(next)));
      } else {
        const start = s.operandStart(k - (negated ? 2 : 1));
        const end = s.expressionEnd(k + 1);
        s.wrapBefore(start, (negated ? 'NOT ' : '') + 'sqlite_glob(');
        s.set(k, ',', 'op');
        if (negated) s.drop(k - 1);
        s.wrapAfter(end, ')');
      }
    } else if (w === 'LIKE') {
      // SQLite's LIKE ignores ASCII case and has no escape character unless one is given.
      // Under the "C" collation ILIKE folds ASCII only; a pattern made of parameters would otherwise take the
      // database's default collation.
      s.set(k, 'ILIKE');
      const end = s.expressionEnd(k + 1);
      s.wrapAfter(end, s.word(end + 1) === 'ESCAPE' ? ' COLLATE "C"' : ` COLLATE "C" ESCAPE ''`);
    } else if (w === 'COLLATE') {
      const collation = (upper(next) ?? bare(next.value)).toUpperCase();
      s.drop(k);
      s.drop(k + 1);
      if (collation === 'NOCASE') {
        const start = s.operandStart(k - 1);
        lower(start, k - 1);
        if (s.at(start - 1)?.type === 'op' && comparison.has(s.at(start - 1).value)) {
          lower(s.operandStart(start - 2), start - 2);
        } else if (s.at(k + 2)?.type === 'op' && comparison.has(s.at(k + 2).value)) {
          lower(k + 3, s.operandEnd(k + 3));
        }
      } else if (collation !== 'BINARY' && collation !== 'RTRIM') throw new Error('Unknown collation ' + collation);
    } else if (token.type === 'op' && ['=', '!=', '<>'].includes(token.value)) {
      // A column declared COLLATE NOCASE compares without case, as in SQLite.
      const leftStart = s.operandStart(k - 1);
      if (assigned.has(leftStart) || assigned.has(k - 1)) continue;
      const rightEnd = s.operandEnd(k + 1);
      if (s.word(rightEnd + 1) === 'COLLATE' || s.word(s.operandStart(k - 1) - 1) === 'COLLATE') continue;
      const simple = (from, to) => to - from <= 2 && nocaseColumn(to);
      if (simple(leftStart, k - 1) || simple(k + 1, rightEnd)) {
        lower(leftStart, k - 1);
        lower(k + 1, rightEnd);
      }
    } else if (w === 'ROWID' && !s.is(k + 1, '(')) {
      let table = null;
      if (s.is(k - 1, '.')) table = s.tableFor(bare(s.at(k - 2).value));
      else {
        const depth = s.depth[k];
        const near = [...new Set(s.tables.filter(entry => entry.depth === depth).map(entry => entry.table))];
        const all = [...new Set(s.tables.map(entry => entry.table))];
        table = near.length === 1 ? near[0] : all.length === 1 ? all[0] : s.catalog.trigger ?? null;
      }
      const key = table && tables[table]?.primaryKey;
      if (key) s.set(k, key);
    } else if ((token.type === 'number' && ['0', '1'].includes(token.value)) || (s.isCall(k) && ['STRPOS', 'INSTR'].includes(w))) {
      // A number where SQLite takes a truth value: WHERE 1, AND (0), OR instr(...), ELSE 1 in a CASE condition.
      const end = token.type === 'number' ? k : s.close.get(k + 1);
      if (s.isBooleanTerm(k, end)) {
        if (token.type === 'number') s.set(k, token.value === '1' ? 'TRUE' : 'FALSE');
        else s.wrapAfter(end, ' > 0');
      }
    } else if (w === 'EXISTS' && s.is(k + 1, '(')) {
      // SQLite's EXISTS is 0 or 1; where it is a value rather than a condition, it stays a number.
      const end = s.close.get(k + 1);
      const first = s.word(k - 1) === 'NOT' ? k - 1 : k;
      if (!s.isBooleanTerm(first, end)) {
        s.wrapBefore(first, '(');
        s.wrapAfter(end, ')::integer');
      }
    } else if (token.type === 'param' && s.word(k + 1) === 'IS' && (s.word(k + 2) === 'NULL' || (s.word(k + 2) === 'NOT' && s.word(k + 3) === 'NULL')) &&
      !s.is(k - 1, '::')) {
      // `? IS NULL` gives Postgres no type for the parameter: take it from where else it's used, or text.
      let type = 'text';
      for (let j = 0; j < s.sig.length; j++) {
        if (j === k || s.at(j).type !== 'param' || s.at(j).value !== token.value) continue;
        const other = s.at(j - 1)?.type === 'op' && comparison.has(s.at(j - 1).value) ? s.columnType(j - 2)
          : s.at(j + 1)?.type === 'op' && comparison.has(s.at(j + 1).value) ? s.columnType(s.operandEnd(j + 2)) : null;
        if (other) {
          type = other;
          break;
        }
      }
      s.wrapAfter(k, '::' + type);
    }
  }
  // ON CONFLICT (columns): Postgres takes the target only if it names a unique index exactly, and a NOCASE column's is
  // on sqlite_lower(column).
  const conflictAt = s.sig.findIndex((token, k) => upper(token) === 'CONFLICT' && s.word(k - 1) === 'ON' && s.depth[k] === 0);
  const intoAt = s.sig.findIndex(token => upper(token) === 'INSERT');
  if (conflictAt !== -1 && intoAt !== -1 && s.is(conflictAt + 1, '(')) {
    const table = tables[bare(s.at(intoAt + 2).value).toLowerCase()];
    const targets = [];
    for (let j = conflictAt + 2; j < s.close.get(conflictAt + 1); j++)
      if (['ident', 'quoted'].includes(s.at(j).type) && s.depth[j] === s.depth[conflictAt] + 1) targets.push(j);
    const names = targets.map(j => bare(s.at(j).value));
    const key = table?.uniques?.find(entries => entries.length === names.length &&
      entries.every(entry => names.includes(entry.replace(/^lower:/, ''))));
    for (const j of key ? targets : []) {
      // (A target written `name COLLATE NOCASE` is folded already.)
      if (!key.includes('lower:' + bare(s.at(j).value)) || (s.before.get(j) ?? '').endsWith('sqlite_lower(')) continue;
      s.wrapBefore(j, 'sqlite_lower(');
      s.wrapAfter(j, ')');
    }
  }
  // ON CONFLICT ... DO UPDATE: Postgres sees both the table and `excluded`, so the table's own columns are qualified.
  const doAt = s.sig.findIndex((token, k) => upper(token) === 'DO' && s.word(k + 1) === 'UPDATE' && s.depth[k] === 0);
  const insertAt = s.sig.findIndex(token => upper(token) === 'INSERT');
  if (doAt !== -1 && insertAt !== -1) {
    const table = bare(s.at(insertAt + 2).value).toLowerCase();
    const alias = s.word(insertAt + 3) === 'AS' ? bare(s.at(insertAt + 4).value) : table;
    const columns = new Set(tables[table]?.columns ?? []);
    for (let j = doAt + 3; j < s.sig.length; j++) {
      const t = s.at(j);
      if (s.depth[j] === 0 && upper(t) === 'RETURNING') break;
      if ((t.type !== 'ident' && t.type !== 'quoted') || !columns.has(bare(t.value)) || assigned.has(j)) continue;
      if (s.is(j - 1, '.') || s.is(j + 1, '.') || s.is(j + 1, '(')) continue;
      s.wrapBefore(j, alias + '.');
    }
  }
  return s.toString();
}

// SQLite sorts NULLs first; Postgres last. A nullable sort key gets NULLS FIRST (or NULLS LAST, descending).
function ordering(s) {
  const tables = s.catalog.tables ?? {};
  const notNull = (first, last) => {
    if (first === last || (last - first === 2 && s.is(first + 1, '.'))) {
      const found = s.column(last);
      if (found) return tables[found.table].notNull.includes(found.name);
      if (s.at(last).type === 'number' && first === last) return true;
      // An alias of the select list.
      const name = bare(s.at(last).value);
      const as = s.sig.findIndex((token, k) => upper(token) === 'AS' && bare(s.at(k + 1)?.value ?? '') === name && s.depth[k] === s.depth[first]);
      if (as > 0) {
        const start = s.operandStart(as - 1);
        if (start !== as - 1 || s.at(as - 1).type === 'number' || s.at(as - 1).type === 'string') {
          return s.at(as - 1).type === 'number' || s.at(as - 1).type === 'string' ? true : notNull(start, as - 1);
        }
        return notNull(start, as - 1);
      }
      return false;
    }
    if (s.isCall(first) && s.close.get(first + 1) === last) {
      const fn = s.word(first);
      const args = s.args(first);
      if (['LOWER', 'UPPER', 'INBOX_LOWER'].includes(fn) && args.length === 1) return notNull(...args[0]);
      if (['COUNT', 'TOTAL', 'SQLITE_TOTAL'].includes(fn)) return true;
      if (['COALESCE', 'IFNULL'].includes(fn)) return args.some(([a, b]) => a === b && ['number', 'string'].includes(s.at(a).type)) || args.some(arg => notNull(...arg));
    }
    return false;
  };
  // The select list's aliases, for the SELECT that an ORDER BY at k belongs to.
  const aliases = k => {
    const depth = s.depth[k];
    let select = -1;
    for (let j = k - 1; j >= 0; j--) {
      if (s.depth[j] < depth) break;
      if (s.depth[j] === depth && s.word(j) === 'SELECT') {
        select = j;
        break;
      }
    }
    const found = new Map();
    if (select === -1) return found;
    let first = select + 1;
    if (s.word(first) === 'DISTINCT' || s.word(first) === 'ALL') first++;
    for (let j = first; j < k; j++) {
      if (s.depth[j] !== depth) continue;
      if (s.is(j, ',') || s.word(j) === 'FROM') {
        if (s.word(j - 2) === 'AS' && j - 2 > first) {
          found.set(bare(s.at(j - 1).value), s.sig.slice(first, j - 2).map(token => token.value).join(' '));
        }
        first = j + 1;
        if (s.word(j) === 'FROM') break;
      }
    }
    return found;
  };
  for (let k = 0; k < s.sig.length; k++) {
    if (!(s.word(k) === 'ORDER' && s.word(k + 1) === 'BY')) continue;
    const depth = s.depth[k];
    const named = aliases(k);
    let start = k + 2;
    for (let j = k + 2; j <= s.sig.length; j++) {
      const end = j === s.sig.length || s.depth[j] < depth ||
        (s.depth[j] === depth && (s.is(j, ',') || s.is(j, ';') || ['LIMIT', 'OFFSET', 'ROWS', 'RANGE', 'GROUPS', 'UNION', 'EXCEPT', 'INTERSECT'].includes(s.word(j))));
      if (!end) continue;
      let last = j - 1;
      let direction = 'ASC';
      if (['ASC', 'DESC'].includes(s.word(last))) direction = s.word(last--);
      // Postgres takes an output column's name only on its own, not inside an expression.
      if (last > start) {
        for (let i = start; i <= last; i++) {
          const token = s.at(i);
          if ((token.type !== 'ident' && token.type !== 'quoted') || s.is(i - 1, '.') || s.is(i + 1, '.') || s.is(i + 1, '(')) continue;
          const expression = named.get(bare(token.value));
          if (expression !== undefined && !s.column(i)) token.value = '(' + expression + ')';
        }
      }
      const hasNulls = s.sig.slice(start, j).some(token => upper(token) === 'NULLS');
      if (!hasNulls && last >= start && !notNull(start, last)) s.wrapAfter(j - 1, direction === 'ASC' ? ' NULLS FIRST' : ' NULLS LAST');
      if (j === s.sig.length || !s.is(j, ',') || s.depth[j] !== depth) break;
      start = j + 1;
    }
  }
  return s.toString();
}
