// Upgrades for a Postgres database already in use. A new database gets the whole schema at once
// (postgres-schema.mjs, generated from schema.mjs); one made by an older release is brought up to date here, one
// schema version at a time, in the same transaction as the check.
//
// Each SQLite migration after `firstVersion` in schema.mjs needs its Postgres statements here, under the version it
// brings the database to, leaving the database as postgres-schema.mjs creates a new one (run
// `npm run postgres:schema` and compare). test/postgres-schema.test.mjs fails while one is missing.
//
//   189: ['ALTER TABLE contacts ADD COLUMN nickname text COLLATE "C"'],
//
// test/postgres-schema.test.mjs builds a database at the first version (test/fixtures/postgres-schema-187.mjs),
// upgrades it and compares it with a new one.

import { contactContains, contactLatest, contactMatches, sqliteJsonExtract, sqliteJsonQuoted, sqliteJsonRaw, sqliteJsTime }
  from './postgres-functions.mjs';

// The first schema version Bettercom ran on Postgres: databases start here or later.
export const firstVersion = 187;

/** @type {Record<number, string[]>} */
export const migrations = {
  // Call recordings move to the file store (file-store.mjs): their key and size, and the rowid the mover goes by.
  188: [
    'CREATE SEQUENCE messenger_call_recordings_rowid_seq',
    `ALTER TABLE messenger_call_recordings ADD COLUMN audio_key text COLLATE "C", ADD COLUMN audio_size bigint,
      ADD COLUMN rowid bigint NOT NULL DEFAULT nextval('messenger_call_recordings_rowid_seq') UNIQUE`,
    'ALTER SEQUENCE messenger_call_recordings_rowid_seq OWNED BY messenger_call_recordings.rowid',
    'CREATE INDEX messenger_call_recordings_unstored ON messenger_call_recordings (call_id) WHERE audio_key IS NULL AND length (audio) > 0',
    `CREATE FUNCTION trigger_messenger_call_recordings_file_deleted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO stored_file_deletions(key, queued_at) VALUES (OLD.audio_key, unixepoch() * 1000) ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$`,
    `CREATE TRIGGER messenger_call_recordings_file_deleted AFTER DELETE ON messenger_call_recordings FOR EACH ROW
      WHEN (OLD.audio_key IS NOT NULL) EXECUTE FUNCTION trigger_messenger_call_recordings_file_deleted()`,
    `CREATE FUNCTION trigger_messenger_call_recordings_file_replaced() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO stored_file_deletions(key, queued_at) VALUES (OLD.audio_key, unixepoch() * 1000) ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$`,
    `CREATE TRIGGER messenger_call_recordings_file_replaced AFTER UPDATE OF audio_key ON messenger_call_recordings FOR EACH ROW
      WHEN (OLD.audio_key IS NOT NULL AND NEW.audio_key IS DISTINCT FROM OLD.audio_key)
      EXECUTE FUNCTION trigger_messenger_call_recordings_file_replaced()`,
    `CREATE FUNCTION trigger_messenger_call_recordings_file_rewritten() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE messenger_call_recordings SET audio_key = NULL, audio_size = NULL WHERE rowid = NEW.rowid;
  RETURN NULL;
END $$`,
    `CREATE TRIGGER messenger_call_recordings_file_rewritten AFTER UPDATE OF audio ON messenger_call_recordings FOR EACH ROW
      WHEN (OLD.audio_key IS NOT NULL AND NEW.audio_key IS NOT DISTINCT FROM OLD.audio_key AND NEW.audio IS DISTINCT FROM OLD.audio)
      EXECUTE FUNCTION trigger_messenger_call_recordings_file_rewritten()`,
  ],
  // Messenger files can be PDFs (chat-attachments.mjs). Checking the existing rows reads only their file types.
  189: [
    'ALTER TABLE chat_attachments DROP CONSTRAINT chat_attachments_mime_check',
    `ALTER TABLE chat_attachments ADD CONSTRAINT chat_attachments_mime_check
      CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'))`,
  ],
  // Signing up with an email address: each address waits here for its owner to open the link sent to it.
  190: [
    `CREATE TABLE account_signups (
  token_hash text COLLATE "C" NOT NULL,
  email text COLLATE "C" NOT NULL,
  expires_at bigint NOT NULL,
  PRIMARY KEY (token_hash)
)`,
    'CREATE INDEX account_signups_by_email ON account_signups (sqlite_lower(email))',
  ],
  // Claude Connector (Remote MCP over Streamable HTTP + OAuth 2.1 + revocable direct connector tokens).
  191: [
    'CREATE SEQUENCE claude_oauth_grants_id_seq',
    'CREATE SEQUENCE claude_connector_tokens_id_seq',
    `CREATE TABLE claude_oauth_clients (
  client_id text COLLATE "C" NOT NULL,
  client_name text COLLATE "C" NOT NULL,
  redirect_uris text COLLATE "C" NOT NULL CHECK (json_valid (redirect_uris)),
  auth_method text COLLATE "C" NOT NULL CHECK (auth_method IN ('none', 'client_secret_post', 'client_secret_basic')),
  secret_hash text COLLATE "C",
  is_dynamic bigint NOT NULL DEFAULT 1 CHECK (is_dynamic IN (0, 1)),
  created_at bigint NOT NULL,
  PRIMARY KEY (client_id)
)`,
    `CREATE TABLE claude_oauth_grants (
  id bigint NOT NULL DEFAULT nextval('claude_oauth_grants_id_seq'),
  client_id text COLLATE "C" NOT NULL,
  client_name text COLLATE "C" NOT NULL,
  user_id bigint NOT NULL,
  workspace_id bigint,
  all_owned bigint NOT NULL DEFAULT 0 CHECK (all_owned IN (0, 1)),
  saml_revision bigint,
  scope text COLLATE "C" NOT NULL,
  resource text COLLATE "C" NOT NULL,
  created_at bigint NOT NULL,
  last_used_at bigint,
  revoked_at bigint,
  PRIMARY KEY (id)
)`,
    `CREATE TABLE claude_oauth_codes (
  digest text COLLATE "C" NOT NULL,
  grant_id bigint NOT NULL,
  client_id text COLLATE "C" NOT NULL,
  redirect_uri text COLLATE "C" NOT NULL,
  challenge text COLLATE "C" NOT NULL,
  resource text COLLATE "C" NOT NULL,
  expires_at bigint NOT NULL,
  used_at bigint,
  PRIMARY KEY (digest)
)`,
    `CREATE TABLE claude_oauth_tokens (
  digest text COLLATE "C" NOT NULL,
  grant_id bigint NOT NULL,
  kind text COLLATE "C" NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at bigint NOT NULL,
  revoked_at bigint,
  PRIMARY KEY (digest)
)`,
    `CREATE TABLE claude_connector_tokens (
  id bigint NOT NULL DEFAULT nextval('claude_connector_tokens_id_seq'),
  workspace_id bigint,
  user_id bigint NOT NULL,
  all_owned bigint NOT NULL DEFAULT 0 CHECK (all_owned IN (0, 1)),
  saml_revision bigint,
  name text COLLATE "C" NOT NULL,
  token_hash text COLLATE "C" NOT NULL UNIQUE,
  last_four text COLLATE "C" NOT NULL,
  scope text COLLATE "C" NOT NULL,
  created_at bigint NOT NULL,
  last_used_at bigint,
  revoked_at bigint,
  PRIMARY KEY (id)
)`,
    'ALTER SEQUENCE claude_oauth_grants_id_seq OWNED BY claude_oauth_grants.id',
    'ALTER SEQUENCE claude_connector_tokens_id_seq OWNED BY claude_connector_tokens.id',
    'CREATE INDEX claude_oauth_clients_created ON claude_oauth_clients (created_at DESC)',
    'CREATE INDEX claude_oauth_grants_user ON claude_oauth_grants (user_id, revoked_at NULLS FIRST, id DESC)',
    'CREATE INDEX claude_oauth_grants_workspace ON claude_oauth_grants (workspace_id NULLS FIRST, revoked_at NULLS FIRST, id DESC)',
    'CREATE INDEX claude_oauth_codes_expiry ON claude_oauth_codes (expires_at)',
    'CREATE INDEX claude_oauth_tokens_grant ON claude_oauth_tokens (grant_id, kind, revoked_at NULLS FIRST)',
    'CREATE INDEX claude_oauth_tokens_expiry ON claude_oauth_tokens (expires_at)',
    'CREATE INDEX claude_connector_tokens_workspace ON claude_connector_tokens (workspace_id NULLS FIRST, revoked_at NULLS FIRST, id DESC)',
    'CREATE INDEX claude_connector_tokens_user ON claude_connector_tokens (user_id, revoked_at NULLS FIRST, id DESC)',
    'ALTER TABLE claude_oauth_grants ADD CONSTRAINT claude_oauth_grants_fk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE',
    'ALTER TABLE claude_oauth_grants ADD CONSTRAINT claude_oauth_grants_fk_2 FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE',
    'ALTER TABLE claude_oauth_codes ADD CONSTRAINT claude_oauth_codes_fk_1 FOREIGN KEY (grant_id) REFERENCES claude_oauth_grants (id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE',
    'ALTER TABLE claude_oauth_tokens ADD CONSTRAINT claude_oauth_tokens_fk_1 FOREIGN KEY (grant_id) REFERENCES claude_oauth_grants (id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE',
    'ALTER TABLE claude_connector_tokens ADD CONSTRAINT claude_connector_tokens_fk_1 FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE',
    'ALTER TABLE claude_connector_tokens ADD CONSTRAINT claude_connector_tokens_fk_2 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE',
    "CREATE TRIGGER claude_oauth_grants_next_id BEFORE INSERT ON claude_oauth_grants FOR EACH ROW EXECUTE FUNCTION sqlite_next_id('claude_oauth_grants_id_seq')",
    "CREATE TRIGGER claude_connector_tokens_next_id BEFORE INSERT ON claude_connector_tokens FOR EACH ROW EXECUTE FUNCTION sqlite_next_id('claude_connector_tokens_id_seq')",
  ],
  // Whether an account's address is proven, and how much new mail a Free workspace sent each day (mail-allowance.mjs).
  192: [
    'ALTER TABLE users ADD COLUMN email_verified bigint',
    `CREATE TABLE workspace_mail_days (
  workspace_id bigint NOT NULL,
  day bigint NOT NULL,
  kind text COLLATE "C" NOT NULL,
  sent bigint NOT NULL,
  PRIMARY KEY (workspace_id, day, kind)
)`,
    'ALTER TABLE workspace_mail_days ADD CONSTRAINT workspace_mail_days_fk_1 FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE',
  ],
  // Suggested replies written ahead of time (reply-suggestion-store.mjs).
  193: [
    `CREATE TABLE reply_suggestions (
  workspace_id bigint NOT NULL,
  conversation_id bigint NOT NULL,
  draft_key text COLLATE "C",
  body text COLLATE "C",
  written_at bigint,
  writing_until bigint,
  due_at bigint,
  attempts bigint NOT NULL DEFAULT 0,
  updated_at bigint NOT NULL,
  PRIMARY KEY (workspace_id, conversation_id)
)`,
    'CREATE INDEX reply_suggestions_due ON reply_suggestions (due_at NULLS FIRST) WHERE due_at IS NOT NULL',
    'ALTER TABLE reply_suggestions ADD CONSTRAINT reply_suggestions_fk_1 FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations (workspace_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE',
  ],
  // Who each email was addressed to, and which conversations continue one email thread (related-emails.mjs), with the
  // links between the emails already here. Text can't hold what \u0000 or half an emoji stands for, so emails whose
  // references have one are passed over.
  194: [
    `ALTER TABLE email_items ADD COLUMN recipients_json text COLLATE "C"
      CONSTRAINT email_items_recipients_json_check CHECK (recipients_json IS NULL OR json_valid (recipients_json))`,
    'CREATE INDEX email_items_by_wire ON email_items (workspace_id, wire_id NULLS FIRST) WHERE wire_id IS NOT NULL',
    'CREATE INDEX email_items_by_provider ON email_items (workspace_id, provider_id NULLS FIRST) WHERE provider_id IS NOT NULL',
    `CREATE TABLE related_email_conversations (
  workspace_id bigint NOT NULL,
  conversation_id bigint NOT NULL,
  related_id bigint NOT NULL,
  PRIMARY KEY (workspace_id, conversation_id, related_id),
  CHECK (conversation_id <> related_id)
)`,
    'CREATE INDEX related_email_by_related ON related_email_conversations (workspace_id, related_id)',
    `INSERT INTO related_email_conversations(workspace_id, conversation_id, related_id)
      WITH sent AS (SELECT e.workspace_id, e.wire_id AS ref, m.conversation_id FROM email_items e JOIN messages m ON m.id = e.message_id
          WHERE e.wire_id IS NOT NULL
        UNION SELECT e.workspace_id, e.provider_id, m.conversation_id FROM email_items e JOIN messages m ON m.id = e.message_id
          WHERE e.provider_id IS NOT NULL),
      threads AS (SELECT workspace_id, ref FROM sent GROUP BY workspace_id, ref HAVING COUNT(*) <= 20)
      SELECT r.workspace_id, r.conversation_id, s.conversation_id
      FROM (SELECT e.workspace_id, m.conversation_id, json_array_elements_text(e.references_json::json) AS ref
        FROM email_items e JOIN messages m ON m.id = e.message_id
        WHERE e.ingest_key IS NOT NULL AND e.references_json !~ '\\\\u(0000|[dD][89a-fA-F])') r
      JOIN threads t ON t.workspace_id = r.workspace_id AND t.ref = r.ref
      JOIN sent s ON s.workspace_id = t.workspace_id AND s.ref = t.ref
      WHERE s.conversation_id <> r.conversation_id ON CONFLICT DO NOTHING`,
    `ALTER TABLE related_email_conversations ADD CONSTRAINT related_email_conversations_fk_1 FOREIGN KEY (workspace_id, conversation_id)
      REFERENCES conversations (workspace_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE`,
    `ALTER TABLE related_email_conversations ADD CONSTRAINT related_email_conversations_fk_2 FOREIGN KEY (workspace_id, related_id)
      REFERENCES conversations (workspace_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE`,
  ],
  // Pro on self-hosted servers (self-hosting-schema.mjs).
  195: [
    `CREATE TABLE pro_licenses (
  workspace_id bigint NOT NULL,
  license text COLLATE "C" NOT NULL UNIQUE,
  secret text COLLATE "C" NOT NULL,
  token text COLLATE "C",
  elsewhere text COLLATE "C",
  turn text COLLATE "C",
  checkout_at bigint NOT NULL DEFAULT 0,
  known_pro bigint NOT NULL DEFAULT 0 CHECK (known_pro IN (0, 1)),
  past_due bigint NOT NULL DEFAULT 0 CHECK (past_due IN (0, 1)),
  can_manage bigint NOT NULL DEFAULT 0 CHECK (can_manage IN (0, 1)),
  renews_at bigint,
  ends_at bigint,
  checked_at bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id)
)`,
    `CREATE TABLE pro_engine (
  version text COLLATE "C" NOT NULL,
  signature text COLLATE "C" NOT NULL,
  code text COLLATE "C" NOT NULL,
  PRIMARY KEY (version)
)`,
    `CREATE TABLE self_hosted_licenses (
  license text COLLATE "C" NOT NULL,
  secret_hash text COLLATE "C" NOT NULL,
  workspace bigint NOT NULL,
  origin text COLLATE "C" NOT NULL,
  turn text COLLATE "C",
  previous_turn text COLLATE "C",
  renewed_at bigint,
  covered_until bigint NOT NULL DEFAULT 0,
  moves text COLLATE "C" NOT NULL DEFAULT '[]',
  stripe_customer_id text COLLATE "C" UNIQUE,
  created_at bigint NOT NULL,
  PRIMARY KEY (license)
)`,
    'ALTER TABLE pro_licenses ADD CONSTRAINT pro_licenses_fk_1 FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE',
  ],
};

// A function of postgres-functions.mjs added or rewritten since databases were made: created, or replaced where the
// database has another body or a SET clause (which CREATE OR REPLACE removes).
function rewritten(signature, definition) {
  const body = definition.slice(definition.indexOf('$$') + 2, definition.lastIndexOf('$$'));
  return `DO $repair$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('${signature}') AND prosrc = $body$${body}$body$ AND proconfig IS NULL) THEN
      ${definition.replace(/^CREATE FUNCTION /, 'CREATE OR REPLACE FUNCTION ')};
    END IF;
  END $repair$`;
}

// Run every time a database that already has the schema opens, after the migrations: Postgres-only additions that
// came after a schema version some databases already have. Each checks the catalog first, so on a database that has
// it the statement changes nothing and takes no lock on the table.
export const repairs = [
  // Inbox word search's stored message text and its trigram indexes (messageSearchColumn and searchIndexes in
  // scripts/postgres-schema.mjs), added at schema 188 after bettercom_rehearsal had been made at 188.
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'messages'::regclass AND attname = 'search_text' AND NOT attisdropped) THEN
      ALTER TABLE messages ADD COLUMN search_text text COLLATE "C" GENERATED ALWAYS AS (inbox_lower(body)) STORED;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
      CREATE EXTENSION pg_trgm;
    END IF;
    IF to_regclass('messages_search') IS NULL THEN
      CREATE INDEX messages_search ON messages USING gin (search_text gin_trgm_ops);
    END IF;
    IF to_regclass('conversations_search_subject') IS NULL THEN
      CREATE INDEX conversations_search_subject ON conversations USING gin ((inbox_lower(subject)) COLLATE "C" gin_trgm_ops);
    END IF;
    IF to_regclass('contacts_search_name') IS NULL THEN
      CREATE INDEX contacts_search_name ON contacts USING gin ((inbox_lower(name)) COLLATE "C" gin_trgm_ops);
    END IF;
    IF to_regclass('contacts_search_email') IS NULL THEN
      CREATE INDEX contacts_search_email ON contacts USING gin ((inbox_lower(email)) COLLATE "C" gin_trgm_ops);
    END IF;
    IF to_regclass('contacts_search_store') IS NULL THEN
      CREATE INDEX contacts_search_store ON contacts USING gin ((inbox_lower(store)) COLLATE "C" gin_trgm_ops);
    END IF;
  END $$`,
  // The index continued Intercom campaigns' scans need (signedUpIndex in scripts/postgres-schema.mjs), added at 188.
  `DO $$ BEGIN
    IF to_regclass('contacts_signed_up') IS NULL THEN
      CREATE INDEX contacts_signed_up ON contacts (workspace_id, json_extract(profile_data, '$.signedUpAt'));
    END IF;
  END $$`,
  // The contact list's typed search (contact_contains in postgres-functions.mjs), added at 188.
  `DO $repair$ BEGIN
    IF to_regprocedure('contact_contains(text, text)') IS NULL THEN
      ${contactContains};
    END IF;
  END $repair$`,
  // Contact filters, segments and the Contacts screen's Last seen without a function call per contact for every
  // profile field, and without a subtransaction per date (postgres-functions.mjs), at schema 190.
  rewritten('sqlite_json_extract(text, text)', sqliteJsonExtract),
  rewritten('sqlite_json_quoted(json)', sqliteJsonQuoted),
  rewritten('sqlite_json_raw(text, text)', sqliteJsonRaw),
  rewritten('sqlite_js_time(text)', sqliteJsTime),
  rewritten('contact_latest(text, text)', contactLatest),
  rewritten('contact_matches(json, text, json, double precision)', contactMatches),
];
