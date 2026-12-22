export function migrateSiteGuides(db) {
  db.exec(`
    CREATE TABLE site_guides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('tour', 'tooltip')),
      slug TEXT NOT NULL UNIQUE,
      draft TEXT NOT NULL CHECK(json_valid(draft)),
      revision INTEGER NOT NULL DEFAULT 1,
      version INTEGER,
      active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX site_guides_workspace ON site_guides(workspace_id,active,id);
    CREATE TABLE site_guide_versions (
      guide_id INTEGER NOT NULL REFERENCES site_guides(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      config TEXT NOT NULL CHECK(json_valid(config)),
      published_at INTEGER NOT NULL,
      PRIMARY KEY (guide_id,version)
    );
    CREATE TABLE site_guide_progress (
      guide_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      participant TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('automatic','link')),
      state TEXT NOT NULL CHECK(state IN ('active','completed','dismissed')),
      step_index INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (guide_id,version,participant),
      FOREIGN KEY (guide_id,version) REFERENCES site_guide_versions(guide_id,version) ON DELETE CASCADE
    );
    CREATE TABLE site_guide_events (
      guide_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      participant TEXT NOT NULL,
      step_id TEXT NOT NULL,
      event TEXT NOT NULL CHECK(event IN ('view','click','missing')),
      reason TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (guide_id,version,participant,step_id,event),
      FOREIGN KEY (guide_id,version) REFERENCES site_guide_versions(guide_id,version) ON DELETE CASCADE
    );
    CREATE TABLE site_guide_previews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      origin TEXT NOT NULL,
      page TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('pick','preview')),
      config TEXT CHECK(config IS NULL OR json_valid(config)),
      selector TEXT,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX site_guide_previews_expiry ON site_guide_previews(expires_at);
  `);
}
