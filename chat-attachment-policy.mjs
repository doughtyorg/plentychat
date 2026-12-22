const types = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/gif': 'GIF', 'image/webp': 'WebP', 'application/pdf': 'PDF' };

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateChatAttachmentPolicy(db) {
  db.exec(`ALTER TABLE chat_attachments ADD COLUMN safety_state TEXT NOT NULL DEFAULT 'permitted'
    CHECK(safety_state IN ('permitted','quarantined'));
    ALTER TABLE chat_attachments ADD COLUMN received_size INTEGER;
    CREATE TABLE workspace_chat_upload_policy (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      segment TEXT,
      allowed TEXT NOT NULL CHECK(json_type(allowed)='array'),
      revision INTEGER NOT NULL DEFAULT 1
    );`);
}

/**
 * @param {ReturnType<typeof import('./contact-search.mjs').openContactSearch>} contacts
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openChatAttachmentPolicy(db, transaction, contacts, audit) {
  const select = db.prepare('SELECT segment,allowed,revision FROM workspace_chat_upload_policy WHERE workspace_id = ?');
  const update = db.prepare(`INSERT INTO workspace_chat_upload_policy(workspace_id,segment,allowed) VALUES(?,?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET segment=excluded.segment, allowed=excluded.allowed, revision=revision+1`);

  async function read(workspace) {
    const row = await select.get(workspace);
    return { segment: row?.segment ?? '', allowed: row ? JSON.parse(row.allowed) : Object.keys(types), revision: row?.revision ?? 0 };
  }

  async function view(workspace, user) {
    return { ...await read(workspace.id), types, segments: (await contacts.catalog(workspace, user)).segments };
  }

  async function save(workspace, user, payload) {
    const { segment = '', allowed, revision } = payload ?? {};
    if (typeof segment !== 'string' || !Array.isArray(allowed) || allowed.length > Object.keys(types).length ||
        allowed.some(mime => typeof mime !== 'string' || !Object.hasOwn(types, mime)) || !Number.isSafeInteger(revision) || revision < 0)
      fail(400, 'Choose a saved segment and supported file types.');
    return transaction(async () => {
      if ((await read(workspace.id)).revision !== revision) fail(412, 'Upload settings changed. Reopen them before saving.');
      if (segment) await contacts.segmentFilterFor(workspace.id, segment, Date.now());
      await update.run(workspace.id, segment || null, JSON.stringify([...new Set(allowed)]));
      await audit(workspace.id, user, 'Changed Messenger upload policy', 'Messenger uploads',
        `${segment ? 'Restricted audience' : 'All visitors'} · ${allowed.map(type => types[type]).join(', ') || 'All uploads quarantined'}`);
      return view(workspace, user);
    });
  }

  async function screen(workspace, verifiedContact, uploads, now) {
    if (!uploads.length) return uploads;
    const policy = await read(workspace);
    if (policy.segment) {
      let accepted = false;
      if (verifiedContact) {
        try { accepted = await contacts.matchesSegmentContact(workspace, policy.segment, verifiedContact, now); }
        catch (error) { if (![400, 404, 422].includes(error.status)) throw error; }
      }
      if (!accepted) fail(403, 'File uploads are limited to eligible signed-in customers. You can still send a text message.');
    }
    return uploads.map(upload => policy.allowed.includes(upload.mime) ? upload : ({
      ...upload, receivedSize: upload.content.length, content: Buffer.alloc(0), safety: 'quarantined',
    }));
  }

  return { view, save, screen, allowed: async workspace => (await read(workspace)).allowed };
}
