// SQL functions the Postgres schema adds so the app's SQL means on Postgres what it means on SQLite: SQLite's own
// functions that Postgres lacks or names differently (postgres-sql.mjs sends the calls here), and the app's
// functions that SQLite runs in JavaScript (registered with db.function on SQLite; see read-sql-functions.mjs).
// test/postgres-functions.test.mjs checks each one against SQLite or the JavaScript it replaces.
//
// Text: every column is COLLATE "C" (bytewise, like SQLite's BINARY), so lower() and ILIKE fold ASCII only, as
// SQLite's do. The app's own functions fold Unicode case as JavaScript's toLowerCase does (full case mapping: İ, ß), through
// Postgres 18's pg_unicode_fast.

const unicode = 'COLLATE pg_unicode_fast';
// JavaScript's String.prototype.trim: whitespace and line terminators (after NFKC, most spaces are ' ').
const jsSpace = String.raw`[\t\n\v\f\r    -     　﻿]`;

// contact_contains(value, needle): containsText in contact-search.mjs, the contact list's typed search. One SQL
// expression, so the planner inlines it into the query: no function call for each of a workspace's contacts (it must
// stay inlinable: no SET, no STRICT, no subquery). A database made before it gets it from postgres-migrations.mjs.
export const contactContains = `CREATE FUNCTION contact_contains(value text, needle text) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT COALESCE(value <> '' AND strpos(lower(value ${unicode}), lower(needle ${unicode})) > 0, false) $$`;

// Functions added or rewritten since production's database was made, for the Contacts screen's filters, segments and
// Last seen: postgres-migrations.mjs puts each in a database that has another version. Times are for 64,000 contacts
// on PGlite.
//
// sqlite_json_extract: json_extract without its SET clause, which keeps the planner from inlining it (482 ms as a call
// for every row, 101 ms inlined). The translation (postgres-sql.mjs) uses it only where no index could match, since an
// index on json_extract is built with only pg_catalog on the search path and is matched by the call itself.
export const sqliteJsonExtract = `CREATE FUNCTION sqlite_json_extract(doc text, path text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_json_text(doc::json #> sqlite_json_path(path)) $$`;
// json_quote(json_extract(...)): the JSON value itself, 'null' where there is none, and true and false as 1 and 0
// (json_extract gives SQLite integers for them). One expression, so the planner inlines it, path parsed once, though
// with the value read again for each use of it in sqlite_json_quoted (607 ms to 95 ms).
export const sqliteJsonQuoted = `CREATE FUNCTION sqlite_json_quoted(v json) RETURNS json LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN json_typeof(v) = 'boolean' THEN (CASE WHEN v::text = 'true' THEN '1' ELSE '0' END)::json ELSE COALESCE(v, 'null'::json) END $$`;
export const sqliteJsonRaw = `CREATE FUNCTION sqlite_json_raw(doc text, path text) RETURNS json LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_json_quoted(doc::json #> sqlite_json_path(path)) $$`;
// sqlite_js_time: Date.parse(value) / 1000, NULL where it fails. pg_input_is_valid instead of catching the cast's
// error: an EXCEPTION block starts a subtransaction on every call.
export const sqliteJsTime = `CREATE FUNCTION sqlite_js_time(value text) RETURNS double precision LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  IF pg_input_is_valid(value, 'timestamptz') THEN
    RETURN extract(epoch FROM value::timestamptz);
  END IF;
  RETURN NULL;
END $$`;
// contact_latest: !manual || (chat && Date.parse(chat) > Date.parse(manual)) ? chat : manual
// The app passes it a subquery, so the planner can't inline it: PL/pgSQL runs a call faster than SQL does.
export const contactLatest = `CREATE FUNCTION contact_latest(manual text, chat text) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  IF manual IS NULL OR manual = '' THEN
    RETURN chat;
  END IF;
  IF chat IS NOT NULL AND chat <> '' AND sqlite_js_time(chat) > sqlite_js_time(manual) THEN
    RETURN chat;
  END IF;
  RETURN manual;
END $$`;

// contact_matches(actual JSON, operator, expected JSON, now in ms): matches() in contact-search.mjs, the Contacts
// screen's filters and segments, called for every contact. A text condition on one value answers without a query
// (1,020 ms to 230 ms for 64,000 contacts on PGlite).
export const contactMatches = `CREATE FUNCTION contact_matches(actual_json json, operator text, expected_json json, now double precision)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  actual jsonb := actual_json::jsonb;
  expected jsonb := COALESCE(expected_json::jsonb, 'null');
  known boolean;
  kind text := jsonb_typeof(actual);
  values_list jsonb;
  stamp double precision;
  age double precision;
  day text;
  needle text;
  item jsonb;
  text_value text;
BEGIN
  known := actual IS NOT NULL AND kind <> 'null' AND actual <> '""'::jsonb AND NOT (kind = 'array' AND jsonb_array_length(actual) = 0);
  IF operator = 'unknown' THEN RETURN (NOT known); END IF;
  IF operator = 'known' THEN RETURN known; END IF;
  IF operator = 'is_not' THEN RETURN (NOT known OR kind IN ('object', 'array') OR actual <> expected); END IF;
  -- Text matching on one value, not a list, as most filters are: no query for each contact.
  IF kind <> 'array' AND operator IN ('contains', 'not_contains', 'starts', 'ends', 'contains_word') THEN
    IF NOT known THEN RETURN operator = 'not_contains'; END IF;
    text_value := CASE kind WHEN 'string' THEN lower((actual #>> '{}') ${unicode}) ELSE sqlite_js_lower(actual) END;
    needle := CASE jsonb_typeof(expected) WHEN 'string' THEN lower((expected #>> '{}') ${unicode}) ELSE sqlite_js_lower(expected) END;
    RETURN CASE operator WHEN 'not_contains' THEN strpos(text_value, needle) = 0
      WHEN 'starts' THEN starts_with(text_value, needle)
      WHEN 'ends' THEN right(text_value, length(needle)) = needle
      WHEN 'contains_word' THEN sqlite_js_contains_word(text_value, needle)
      ELSE strpos(text_value, needle) > 0 END;
  END IF;
  IF operator = 'lacks' THEN
    RETURN (kind <> 'array' OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(actual) e WHERE sqlite_js_lower(e) = sqlite_js_lower(expected)));
  END IF;
  IF operator = 'not_contains' THEN
    values_list := CASE WHEN kind = 'array' THEN actual ELSE jsonb_build_array(actual) END;
    RETURN (NOT known OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(values_list) e WHERE strpos(sqlite_js_lower(e), sqlite_js_lower(expected)) > 0));
  END IF;
  IF NOT known THEN RETURN false; END IF;
  IF operator = 'is' THEN RETURN (kind NOT IN ('object', 'array') AND actual = expected); END IF;
  IF operator = 'company_is' THEN RETURN (normalize(sqlite_js_lower(actual), NFKC) = normalize(sqlite_js_lower(expected), NFKC)); END IF;
  IF operator IN ('true', 'false') THEN RETURN (actual = to_jsonb(CASE WHEN operator = 'true' THEN 1 ELSE 0 END)); END IF;
  IF operator IN ('more', 'less', 'at_least', 'at_most') THEN
    IF kind = 'number' AND jsonb_typeof(expected) = 'number' THEN
      RETURN CASE operator WHEN 'more' THEN actual::text::numeric > expected::text::numeric
        WHEN 'less' THEN actual::text::numeric < expected::text::numeric
        WHEN 'at_least' THEN actual::text::numeric >= expected::text::numeric
        ELSE actual::text::numeric <= expected::text::numeric END;
    ELSIF kind = 'string' AND jsonb_typeof(expected) = 'string' THEN
      RETURN CASE operator WHEN 'more' THEN (actual #>> '{}') > (expected #>> '{}') COLLATE "C"
        WHEN 'less' THEN (actual #>> '{}') < (expected #>> '{}') COLLATE "C"
        WHEN 'at_least' THEN (actual #>> '{}') >= (expected #>> '{}') COLLATE "C"
        ELSE (actual #>> '{}') <= (expected #>> '{}') COLLATE "C" END;
    END IF;
    RETURN false;
  END IF;
  IF operator = 'has' THEN
    RETURN (kind = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(actual) e WHERE sqlite_js_lower(e) = sqlite_js_lower(expected)));
  END IF;
  IF operator LIKE 'days\\_%' OR operator IN ('before', 'on', 'after') THEN
    stamp := CASE WHEN kind = 'number' THEN actual::text::double precision
      WHEN kind = 'string' THEN sqlite_js_time(actual #>> '{}') * 1000 END;
    IF stamp IS NULL THEN RETURN false; END IF;
    age := (now - stamp) / 86400000;
    IF operator = 'days_exact' THEN RETURN (jsonb_typeof(expected) = 'number' AND floor(age) = expected::text::numeric); END IF;
    IF operator = 'days_less' THEN RETURN (jsonb_typeof(expected) = 'number' AND age < expected::text::double precision); END IF;
    IF operator = 'days_more' THEN RETURN (jsonb_typeof(expected) = 'number' AND age > expected::text::double precision); END IF;
    day := to_char(to_timestamp(stamp / 1000) AT TIME ZONE 'UTC', 'YYYY-MM-DD');
    IF operator = 'on' THEN RETURN (day = expected #>> '{}'); END IF;
    IF operator = 'before' THEN RETURN (day < (expected #>> '{}') COLLATE "C"); END IF;
    RETURN (day > (expected #>> '{}') COLLATE "C");
  END IF;
  values_list := CASE WHEN kind = 'array' THEN actual ELSE jsonb_build_array(actual) END;
  needle := sqlite_js_lower(expected);
  FOR item IN SELECT e FROM jsonb_array_elements(values_list) e LOOP
    text_value := sqlite_js_lower(item);
    IF operator = 'starts' AND starts_with(text_value, needle) THEN RETURN true; END IF;
    IF operator = 'ends' AND right(text_value, length(needle)) = needle THEN RETURN true; END IF;
    IF operator = 'contains_word' AND sqlite_js_contains_word(text_value, needle) THEN RETURN true; END IF;
    IF operator NOT IN ('starts', 'ends', 'contains_word') AND strpos(text_value, needle) > 0 THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END $$`;

export const functions = [
  // Case: SQLite's lower() and upper() change ASCII letters only, and so do NOCASE comparisons.
  `CREATE FUNCTION sqlite_lower(value text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN lower(value COLLATE "C")`,
  `CREATE FUNCTION sqlite_upper(value text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN upper(value COLLATE "C")`,
  // CAST(x AS INTEGER) and CAST(x AS REAL): text gives the number it starts with ('' and 'abc' give 0), a real number is
  // truncated toward zero, and a result past the 64-bit range is clamped to it.
  `CREATE FUNCTION sqlite_integer(value numeric) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN trunc(LEAST(GREATEST(value, -9223372036854775808), 9223372036854775807))::bigint`,
  `CREATE FUNCTION sqlite_integer(value text) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN COALESCE(sqlite_integer(substring(value from '^\\s*([+-]?[0-9]+)')::numeric), 0)`,
  `CREATE FUNCTION sqlite_integer(value bigint) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN value`,
  `CREATE FUNCTION sqlite_integer(value double precision) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN CASE WHEN value = 'NaN' THEN 0 ELSE sqlite_integer(LEAST(GREATEST(value, -1e19), 1e19)::numeric) END`,
  `CREATE FUNCTION sqlite_integer(value json) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN CASE json_typeof(value) WHEN 'number' THEN sqlite_integer((value #>> '{}')::numeric)
  WHEN 'string' THEN sqlite_integer(value #>> '{}') WHEN 'boolean' THEN (value #>> '{}')::boolean::integer END`,
  `CREATE FUNCTION sqlite_real(value text) RETURNS double precision LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN COALESCE(substring(value from '^\\s*([+-]?([0-9]+\\.?[0-9]*|\\.[0-9]+)([eE][+-]?[0-9]+)?)')::double precision, 0)`,
  `CREATE FUNCTION sqlite_real(value double precision) RETURNS double precision LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN value`,
  `CREATE FUNCTION sqlite_real(value numeric) RETURNS double precision LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN value::double precision`,
  `CREATE FUNCTION sqlite_real(value json) RETURNS double precision LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN CASE json_typeof(value) WHEN 'number' THEN (value #>> '{}')::double precision
  WHEN 'string' THEN sqlite_real(value #>> '{}') WHEN 'boolean' THEN (value #>> '{}')::boolean::integer END`,
  // JSON. Paths are SQLite's: $, .key, ."key", [n].
  `CREATE FUNCTION sqlite_json_path(path text) RETURNS text[] LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
  parts text[] := '{}';
  i integer := 2;
  n integer := length(path);
  c text;
  j integer;
BEGIN
  IF left(path, 1) <> '$' THEN
    RAISE EXCEPTION 'JSON path error near ''%''', path;
  END IF;
  WHILE i <= n LOOP
    c := substr(path, i, 1);
    IF c = '.' AND substr(path, i + 1, 1) = '"' THEN
      j := strpos(substr(path, i + 2), '"');
      parts := parts || substr(path, i + 2, j - 1);
      i := i + 2 + j;
    ELSIF c = '.' THEN
      j := i + 1;
      WHILE j <= n AND substr(path, j, 1) NOT IN ('.', '[') LOOP
        j := j + 1;
      END LOOP;
      parts := parts || substr(path, i + 1, j - i - 1);
      i := j;
    ELSIF c = '[' THEN
      j := strpos(substr(path, i), ']');
      parts := parts || substr(path, i + 1, j - 2);
      i := i + j;
    ELSE
      RAISE EXCEPTION 'JSON path error near ''%''', path;
    END IF;
  END LOOP;
  RETURN parts;
END $$`,
  // A JSON value as json_extract returns it: strings unquoted, true/false as 1/0, null as NULL, the rest as JSON.
  `CREATE FUNCTION sqlite_json_text(v json) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE json_typeof(v) WHEN 'string' THEN v #>> '{}' WHEN 'null' THEN NULL
  WHEN 'boolean' THEN CASE WHEN v::text = 'true' THEN '1' ELSE '0' END ELSE v::text END $$`,
  `CREATE FUNCTION json_valid(doc text) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT doc IS JSON $$`,
  // Indexes use it, and Postgres builds indexes with only pg_catalog on the search path.
  `CREATE FUNCTION json_extract(doc text, path text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path FROM CURRENT AS $$
SELECT sqlite_json_text(doc::json #> sqlite_json_path(path)) $$`,
  sqliteJsonExtract,
  // json_extract where SQLite's result is a number: in arithmetic, sums and comparisons with numbers.
  `CREATE FUNCTION sqlite_json_number(doc text, path text) RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE json_typeof(v) WHEN 'number' THEN v::text::double precision
  WHEN 'boolean' THEN CASE WHEN v::text = 'true' THEN 1 ELSE 0 END
  WHEN 'string' THEN CASE WHEN v #>> '{}' ~ '^\\s*[-+]?([0-9]+\\.?[0-9]*|\\.[0-9]+)([eE][-+]?[0-9]+)?' THEN
    substring(v #>> '{}' from '^\\s*([-+]?([0-9]+\\.?[0-9]*|\\.[0-9]+)([eE][-+]?[0-9]+)?)')::double precision ELSE 0 END
  END FROM (SELECT doc::json #> sqlite_json_path(path) AS v) x $$`,
  // json_extract as a result column: the driver turns json into what SQLite returns (see postgres-store.mjs).
  `CREATE FUNCTION sqlite_json_value(doc text, path text) RETURNS json LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT doc::json #> sqlite_json_path(path) $$`,
  sqliteJsonQuoted,
  sqliteJsonRaw,
  `CREATE FUNCTION json_quote(value text) RETURNS json LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT COALESCE(to_json(value), 'null') $$`,
  `CREATE FUNCTION json_quote(value double precision) RETURNS json LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT COALESCE(to_json(value), 'null') $$`,
  `CREATE FUNCTION json_quote(value bigint) RETURNS json LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT COALESCE(to_json(value), 'null') $$`,
  `CREATE FUNCTION json_quote(value json) RETURNS json LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT COALESCE(value, 'null') $$`,
  `CREATE FUNCTION sqlite_json_type(v json) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE json_typeof(v) WHEN 'string' THEN 'text' WHEN 'boolean' THEN v::text
  WHEN 'number' THEN CASE WHEN v::text ~ '^-?[0-9]+$' THEN 'integer' ELSE 'real' END ELSE json_typeof(v) END $$`,
  `CREATE FUNCTION json_type(doc text, path text DEFAULT '$') RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_json_type(doc::json #> sqlite_json_path(path)) $$`,
  // json_each(doc[, path]): value as text (as json_extract gives it), type as json_type names it.
  `CREATE FUNCTION sqlite_json_each(doc text, path text DEFAULT '$')
RETURNS TABLE (key text, value text, type text, atom text, id bigint, fullkey text)
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT e.key, sqlite_json_text(e.value), sqlite_json_type(e.value),
  CASE WHEN json_typeof(e.value) IN ('object', 'array') THEN NULL ELSE sqlite_json_text(e.value) END, e.n, NULL::text
FROM (SELECT doc::json #> sqlite_json_path(path) AS v) x
CROSS JOIN LATERAL (
  SELECT o.key, o.value, o.n FROM json_each(CASE WHEN json_typeof(x.v) = 'object' THEN x.v END) WITH ORDINALITY o(key, value, n)
  UNION ALL
  SELECT (a.n - 1)::text, a.value, a.n FROM json_array_elements(CASE WHEN json_typeof(x.v) = 'array' THEN x.v END) WITH ORDINALITY a(value, n)
  UNION ALL
  SELECT NULL, x.v, 1 WHERE json_typeof(x.v) NOT IN ('object', 'array')
) e
ORDER BY e.n $$`,
  // json_set, json_remove and json_patch as SQLite's: keys keep their places, a new key goes last, and the result is
  // compact JSON text. sqlite_json_put sets (creating missing objects on the way) or removes the value at a path.
  `CREATE FUNCTION sqlite_json_put(doc json, path text[], value json, remove boolean) RETURNS json LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  head text := path[1];
  rest text[] := path[2:];
  kind text := json_typeof(doc);
  item record;
  child json;
  found boolean := false;
  parts text[] := '{}';
  position integer := 0;
BEGIN
  IF cardinality(path) = 0 THEN
    RETURN CASE WHEN remove THEN NULL ELSE value END;
  END IF;
  IF kind = 'object' THEN
    FOR item IN SELECT e.key, e.value FROM json_each(doc) e LOOP
      child := item.value;
      IF item.key = head AND NOT found THEN
        found := true;
        IF remove AND cardinality(rest) = 0 THEN
          CONTINUE;
        END IF;
        child := sqlite_json_put(item.value, rest, value, remove);
      END IF;
      parts := parts || (to_json(item.key)::text || ':' || child::text);
    END LOOP;
    IF NOT found AND NOT remove THEN
      parts := parts || (to_json(head)::text || ':' || sqlite_json_put('{}'::json, rest, value, remove)::text);
    END IF;
    RETURN ('{' || array_to_string(parts, ',') || '}')::json;
  ELSIF kind = 'array' AND head ~ '^[0-9]+$' THEN
    FOR item IN SELECT e.value FROM json_array_elements(doc) e LOOP
      child := item.value;
      IF position = head::integer THEN
        found := true;
        IF remove AND cardinality(rest) = 0 THEN
          position := position + 1;
          CONTINUE;
        END IF;
        child := sqlite_json_put(item.value, rest, value, remove);
      END IF;
      parts := parts || child::text;
      position := position + 1;
    END LOOP;
    IF NOT found AND NOT remove AND head::integer = position THEN
      parts := parts || sqlite_json_put('{}'::json, rest, value, remove)::text;
    END IF;
    RETURN ('[' || array_to_string(parts, ',') || ']')::json;
  END IF;
  RETURN doc;
END $$`,
  `CREATE FUNCTION sqlite_json_set(doc text, path text, value json) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_json_put(doc::json, sqlite_json_path(path), COALESCE(value, 'null'), false)::text $$`,
  `CREATE FUNCTION sqlite_json_set(doc text, p1 text, v1 json, p2 text, v2 json) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_json_set(sqlite_json_set(doc, p1, v1), p2, v2) $$`,
  `CREATE FUNCTION sqlite_json_set(doc text, p1 text, v1 json, p2 text, v2 json, p3 text, v3 json) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_json_set(sqlite_json_set(sqlite_json_set(doc, p1, v1), p2, v2), p3, v3) $$`,
  `CREATE FUNCTION json_remove(doc text, path text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_json_put(doc::json, sqlite_json_path(path), NULL, true)::text $$`,
  // RFC 7396 merge patch, as SQLite's json_patch.
  `CREATE FUNCTION sqlite_merge_patch(target json, patch json) RETURNS json LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  item record;
  given json;
  parts text[] := '{}';
BEGIN
  IF patch IS NULL OR json_typeof(patch) <> 'object' THEN
    RETURN patch;
  END IF;
  IF target IS NULL OR json_typeof(target) <> 'object' THEN
    target := '{}';
  END IF;
  FOR item IN SELECT e.key, e.value FROM json_each(target) e LOOP
    given := patch -> item.key;
    IF given IS NULL THEN
      parts := parts || (to_json(item.key)::text || ':' || item.value::text);
    ELSIF json_typeof(given) <> 'null' THEN
      parts := parts || (to_json(item.key)::text || ':' || sqlite_merge_patch(item.value, given)::text);
    END IF;
  END LOOP;
  FOR item IN SELECT e.key, e.value FROM json_each(patch) e LOOP
    IF target -> item.key IS NULL AND json_typeof(item.value) <> 'null' THEN
      parts := parts || (to_json(item.key)::text || ':' || sqlite_merge_patch(NULL, item.value)::text);
    END IF;
  END LOOP;
  RETURN ('{' || array_to_string(parts, ',') || '}')::json;
END $$`,
  `CREATE FUNCTION json_patch(target text, patch text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_merge_patch(target::json, patch::json)::text $$`,

  // Aggregates over truth values, which SQLite counts as 1 and 0.
  `CREATE FUNCTION sqlite_add_truth(total bigint, value boolean) RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT COALESCE(total, 0) + CASE WHEN value THEN 1 ELSE 0 END $$`,
  `CREATE AGGREGATE sum(boolean) (SFUNC = sqlite_add_truth, STYPE = bigint)`,
  `CREATE AGGREGATE max(boolean) (SFUNC = boolor_statefunc, STYPE = boolean)`,
  `CREATE AGGREGATE min(boolean) (SFUNC = booland_statefunc, STYPE = boolean)`,
  `CREATE AGGREGATE sqlite_total(double precision) (SFUNC = float8pl, STYPE = double precision, INITCOND = '0')`,
  // SQLite's round(x, n): to 0 places, trunc(x ± 0.5) in floating point; to more, half away from zero on the exact
  // binary value of x (2.675 is 2.67499999999999982..., so 2.67), which numeric's round (it sees 2.675) would not give.
  `CREATE FUNCTION round(value double precision, digits integer) RETURNS double precision LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
  magnitude double precision := abs(value);
  e integer;
  mantissa numeric;
  scaled numeric;
  unit numeric;
  quotient numeric;
BEGIN
  IF digits <= 0 OR magnitude >= 4503599627370496 THEN
    IF magnitude >= 4503599627370496 OR value = 'NaN' THEN
      RETURN value;
    END IF;
    RETURN trunc(value + CASE WHEN value < 0 THEN -0.5 ELSE 0.5 END);
  END IF;
  IF magnitude = 0 THEN
    RETURN value;
  END IF;
  -- value = mantissa * 2^(e - 52) exactly, with 2^52 <= mantissa < 2^53.
  e := floor(ln(magnitude) / ln(2));
  WHILE magnitude / 2.0 ^ e >= 2 LOOP e := e + 1; END LOOP;
  WHILE magnitude / 2.0 ^ e < 1 LOOP e := e - 1; END LOOP;
  mantissa := (magnitude / 2.0 ^ e * 4503599627370496)::bigint;
  e := e - 52;
  IF e >= 0 THEN
    RETURN value;
  END IF;
  scaled := mantissa * 10::numeric ^ digits;
  unit := 2::numeric ^ (-e);
  quotient := floor(scaled / unit);
  IF 2 * (scaled - quotient * unit) >= unit THEN
    quotient := quotient + 1;
  END IF;
  RETURN sign(value) * (quotient / 10::numeric ^ digits)::double precision;
END $$`,
  `CREATE FUNCTION sqlite_glob(value text, pattern text) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT value ~ ('^' || replace(replace(replace(regexp_replace(pattern, '([.+(){}|^$\\\\])', '\\\\\\1', 'g'), '*', '.*'), '?', '.'), '[^', '[^') || '$') $$`,
  // Dates and times, in UTC, in SQLite's text forms.
  // A time: 'now', a Julian day number, or text Postgres reads as a time (SQLite's formats); NULL otherwise, as in SQLite.
  `CREATE FUNCTION sqlite_timestamp(value text) RETURNS timestamp LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT CASE WHEN value = 'now' THEN statement_timestamp() AT TIME ZONE 'UTC'
  WHEN value ~ '^\\s*[+-]?[0-9]+(\\.[0-9]+)?\\s*$' THEN timestamp '4714-11-24 12:00:00 BC' + value::double precision * interval '1 day'
  WHEN pg_input_is_valid(value, 'timestamptz') THEN (value::timestamptz AT TIME ZONE 'UTC') END $$`,
  // SQLite's modifiers: ±N days (hours, minutes, seconds, months, years) and start of day, month or year. An unknown
  // modifier gives NULL, as in SQLite. Times are UTC, so utc and localtime change nothing.
  `CREATE FUNCTION sqlite_modify(t timestamp, modifiers text[]) RETURNS timestamp LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  m text;
  parts text[];
BEGIN
  FOREACH m IN ARRAY COALESCE(modifiers, '{}') LOOP
    m := lower(btrim(m));
    IF m = 'start of day' THEN t := date_trunc('day', t);
    ELSIF m = 'start of month' THEN t := date_trunc('month', t);
    ELSIF m = 'start of year' THEN t := date_trunc('year', t);
    ELSIF m IN ('utc', 'localtime') THEN NULL;
    ELSE
      parts := regexp_match(m, '^([+-]?[0-9]+(\\.[0-9]+)?)\\s*(year|month|day|hour|minute|second)s?$');
      IF parts IS NULL THEN
        RETURN NULL;
      END IF;
      t := t + parts[1]::double precision * ('1 ' || parts[3])::interval;
    END IF;
  END LOOP;
  RETURN t;
END $$`,
  `CREATE FUNCTION sqlite_timestamp(value double precision, VARIADIC modifiers text[]) RETURNS timestamp LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN lower(modifiers[1]) = 'unixepoch' THEN sqlite_modify(to_timestamp(value) AT TIME ZONE 'UTC', modifiers[2:])
  ELSE sqlite_modify(timestamp '4714-11-24 12:00:00 BC' + value * interval '1 day', modifiers) END $$`,
  `CREATE FUNCTION sqlite_timestamp(value text, VARIADIC modifiers text[]) RETURNS timestamp LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT CASE WHEN value ~ '^\\s*[+-]?[0-9]+(\\.[0-9]+)?\\s*$' THEN sqlite_timestamp(value::double precision, VARIADIC modifiers)
  ELSE sqlite_modify(sqlite_timestamp(value), modifiers) END $$`,
  `CREATE FUNCTION sqlite_format(fmt text, t timestamp) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  out text := '';
  i integer := 1;
  c text;
BEGIN
  IF t IS NULL THEN
    RETURN NULL;
  END IF;
  WHILE i <= length(fmt) LOOP
    c := substr(fmt, i, 1);
    IF c = '%' AND i < length(fmt) THEN
      i := i + 1;
      c := substr(fmt, i, 1);
      out := out || CASE c
        WHEN 'Y' THEN to_char(t, 'YYYY') WHEN 'm' THEN to_char(t, 'MM') WHEN 'd' THEN to_char(t, 'DD')
        WHEN 'H' THEN to_char(t, 'HH24') WHEN 'M' THEN to_char(t, 'MI') WHEN 'S' THEN to_char(t, 'SS')
        WHEN 'f' THEN to_char(t, 'SS.MS') WHEN 's' THEN floor(extract(epoch FROM t))::bigint::text
        WHEN 'j' THEN to_char(t, 'DDD') WHEN 'w' THEN extract(dow FROM t)::integer::text
        WHEN 'J' THEN (extract(epoch FROM t) / 86400 + 2440587.5)::text WHEN '%' THEN '%'
        ELSE '%' || c END;
    ELSE
      out := out || c;
    END IF;
    i := i + 1;
  END LOOP;
  RETURN out;
END $$`,
  `CREATE FUNCTION strftime(fmt text, value text) RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT sqlite_format(fmt, sqlite_timestamp(value)) $$`,
  `CREATE FUNCTION strftime(fmt text, value double precision, VARIADIC modifiers text[]) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_format(fmt, sqlite_timestamp(value, VARIADIC modifiers)) $$`,
  `CREATE FUNCTION strftime(fmt text, value text, VARIADIC modifiers text[]) RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT sqlite_format(fmt, sqlite_timestamp(value, VARIADIC modifiers)) $$`,
  `CREATE FUNCTION datetime(value text DEFAULT 'now') RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT sqlite_format('%Y-%m-%d %H:%M:%S', sqlite_timestamp(value)) $$`,
  `CREATE FUNCTION datetime(value double precision, VARIADIC modifiers text[]) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_format('%Y-%m-%d %H:%M:%S', sqlite_timestamp(value, VARIADIC modifiers)) $$`,
  `CREATE FUNCTION datetime(value text, VARIADIC modifiers text[]) RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT sqlite_format('%Y-%m-%d %H:%M:%S', sqlite_timestamp(value, VARIADIC modifiers)) $$`,
  `CREATE FUNCTION sqlite_date(value text DEFAULT 'now') RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT sqlite_format('%Y-%m-%d', sqlite_timestamp(value)) $$`,
  `CREATE FUNCTION sqlite_date(value double precision, VARIADIC modifiers text[]) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT sqlite_format('%Y-%m-%d', sqlite_timestamp(value, VARIADIC modifiers)) $$`,
  `CREATE FUNCTION sqlite_date(value text, VARIADIC modifiers text[]) RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT sqlite_format('%Y-%m-%d', sqlite_timestamp(value, VARIADIC modifiers)) $$`,
  `CREATE FUNCTION sqlite_time(value text DEFAULT 'now') RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT sqlite_format('%H:%M:%S', sqlite_timestamp(value)) $$`,
  `CREATE FUNCTION unixepoch(value text DEFAULT 'now') RETURNS bigint LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT floor(extract(epoch FROM sqlite_timestamp(value)))::bigint $$`,
  `CREATE FUNCTION sqlite_current_timestamp() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') $$`,
  `CREATE FUNCTION sqlite_current_date() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD') $$`,
  `CREATE FUNCTION sqlite_current_time() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC', 'HH24:MI:SS') $$`,

  // The app's functions (JavaScript on SQLite).
  `CREATE FUNCTION sqlite_js_trim(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT regexp_replace(value, '^${jsSpace}+|${jsSpace}+$', '', 'g') $$`,
  // inbox_lower: String(value ?? '').normalize('NFKC').toLowerCase()
  // messages.search_text stores this for every message, and the conversations_search_subject and contacts_search_*
  // indexes store it too (scripts/postgres-schema.mjs): changing it needs a migration that rewrites that column and
  // REINDEXes those indexes (and the function can't be dropped while they use it).
  `CREATE FUNCTION inbox_lower(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT lower(normalize(COALESCE(value, ''), NFKC) ${unicode}) $$`,
  // company_key and contact_tag_key: value.normalize('NFKC').trim().toLowerCase(), '' for anything but text.
  `CREATE FUNCTION company_key(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN value IS NULL THEN '' ELSE lower(sqlite_js_trim(normalize(value, NFKC)) ${unicode}) END $$`,
  `CREATE FUNCTION contact_tag_key(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT company_key(value) $$`,
  // contact_given_name / contact_family_name: name.trim().split(/\\s+/), first word and the rest.
  `CREATE FUNCTION contact_given_name(name text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT (regexp_split_to_array(sqlite_js_trim(name), '${jsSpace}+'))[1] $$`,
  `CREATE FUNCTION contact_family_name(name text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT array_to_string((regexp_split_to_array(sqlite_js_trim(name), '${jsSpace}+'))[2:], ' ') $$`,
  // contact_domain: email.split('@').at(1)?.toLowerCase() || null
  `CREATE FUNCTION contact_domain(email text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN strpos(email, '@') = 0 THEN NULL ELSE NULLIF(lower(split_part(email, '@', 2) ${unicode}), '') END $$`,
  sqliteJsTime,
  contactLatest,
  // contact_phone_key: digits of a value made only of digits, spaces, + ( ) . -
  `CREATE FUNCTION contact_phone_key(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN value ~ '^([+().0-9-]|${jsSpace})+$' THEN regexp_replace(value, '[^0-9]', '', 'g') ELSE '' END $$`,
  // sms_phone: an E.164 number from what someone typed, or NULL.
  `CREATE FUNCTION sms_phone(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN value IS NULL OR length(value) > 64 THEN NULL ELSE (
  SELECT CASE WHEN n ~ '^\\+[1-9][0-9]{7,14}$' THEN n END
  FROM (SELECT regexp_replace(regexp_replace(sqlite_js_trim(normalize(value, NFKC)), '([()./-]|${jsSpace})', '', 'g'), '^00', '+') AS n) x
) END $$`,
  // contact_matches's helpers (contactMatches above): String(value).toLowerCase() of a JSON value, as JavaScript writes it.
  `CREATE FUNCTION sqlite_js_lower(value jsonb) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT lower((CASE jsonb_typeof(value) WHEN 'string' THEN value #>> '{}' WHEN 'null' THEN 'null'
  WHEN 'array' THEN (SELECT string_agg(CASE jsonb_typeof(e) WHEN 'string' THEN e #>> '{}' WHEN 'null' THEN '' ELSE e::text END, ',' ORDER BY n)
    FROM jsonb_array_elements(value) WITH ORDINALITY a(e, n))
  WHEN 'object' THEN '[object Object]' ELSE value::text END) ${unicode}) $$`,
  // containsWord: the needle with no letter, digit or underscore right before or after it.
  `CREATE FUNCTION sqlite_js_contains_word(value text, expected text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  len integer := length(expected);
  start integer := 1;
  pos integer;
  before text;
  after text;
BEGIN
  IF len = 0 THEN
    RETURN true;
  END IF;
  LOOP
    pos := strpos(substr(value, start), expected);
    EXIT WHEN pos = 0;
    pos := start + pos - 1;
    before := CASE WHEN pos > 1 THEN substr(value, pos - 1, 1) ELSE '' END;
    after := substr(value, pos + len, 1);
    IF (before = '' OR (before ${unicode}) !~ '[[:alnum:]_]') AND (after = '' OR (after ${unicode}) !~ '[[:alnum:]_]') THEN
      RETURN true;
    END IF;
    start := pos + len;
  END LOOP;
  RETURN false;
END $$`,
  contactMatches,
  contactContains,
];
