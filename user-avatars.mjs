import { rasterMimeType } from './chat-attachments.mjs';
import { sha256 } from './file-store.mjs';

export const maxAvatarBytes = 2 * 1024 * 1024;
export const maxAvatarRequestBytes = 3 * 1024 * 1024;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateUserAvatars(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_avatars (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      mime TEXT NOT NULL,
      content BLOB NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspace_user_avatars (
      workspace_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      mime TEXT NOT NULL,
      content BLOB NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, user_id),
      FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
  `);
}

export function validateAvatarBuffer(buffer, declaredType = null) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > maxAvatarBytes) {
    fail(400, 'Choose a PNG, JPEG, GIF, or WebP profile picture up to 2 MB.');
  }
  const detected = rasterMimeType(buffer);
  if (!detected || (declaredType && declaredType !== detected)) {
    fail(400, 'Choose a valid PNG, JPEG, GIF, or WebP profile picture up to 2 MB.');
  }
  return { mime: detected, content: buffer };
}

export function parseAvatarImage(input) {
  if (!input || typeof input !== 'object') {
    fail(400, 'Choose a PNG, JPEG, GIF, or WebP profile picture up to 2 MB.');
  }
  const { type = null, encoded } = input;
  const maxEncoded = Math.ceil(maxAvatarBytes * 4 / 3) + 4;
  if (typeof encoded !== 'string' || !encoded.length || encoded.length > maxEncoded ||
      encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    fail(400, 'Choose a PNG, JPEG, GIF, or WebP profile picture up to 2 MB.');
  }
  const normalizedType = typeof type === 'string' && type.trim() ? type.trim().toLowerCase() : null;
  return validateAvatarBuffer(Buffer.from(encoded, 'base64'), normalizedType);
}

export function workspaceAvatarUrl(workspaceId, userId, version) {
  return version ? `/api/workspaces/${workspaceId}/avatars/${userId}?v=${encodeURIComponent(version)}` : null;
}

export function accountAvatarUrl(revision) {
  return revision ? `/api/account/avatar?v=g${revision}` : null;
}

export function widgetAvatarUrl(workspaceSlug, userId, version) {
  return version
    ? `/api/widget/agent-avatar?workspace=${encodeURIComponent(workspaceSlug)}&id=${userId}&v=${encodeURIComponent(version)}`
    : null;
}

export function helpAuthorAvatarUrl(workspaceSlug, centerSlug, userId, version, mappedDomain = false) {
  if (!version) return null;
  if (mappedDomain) return `/author-avatar/${userId}-${version}`;
  return `/help/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(centerSlug)}/author-avatar/${userId}?v=${encodeURIComponent(version)}`;
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openUserAvatars(db, transaction, accounts, audit) {
  // A picture moved to the file store has an empty content, its key and size, and a checksum (file-store.mjs).
  const pictureColumns = 'mime, content, revision, content_key AS contentKey, content_size AS contentSize, content_sha256 AS contentSha256';
  const getGlobal = db.prepare(`SELECT ${pictureColumns} FROM user_avatars WHERE user_id = ?`);
  const getGlobalMeta = db.prepare('SELECT revision FROM user_avatars WHERE user_id = ?');
  const getWorkspace = db.prepare(`SELECT ${pictureColumns} FROM workspace_user_avatars WHERE workspace_id = ? AND user_id = ?`);
  const getWorkspaceMeta = db.prepare('SELECT revision FROM workspace_user_avatars WHERE workspace_id = ? AND user_id = ?');
  const upsertGlobal = db.prepare(`INSERT INTO user_avatars (user_id, mime, content, revision, updated_at)
    VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(user_id) DO UPDATE SET mime = excluded.mime, content = excluded.content,
      revision = user_avatars.revision + 1, updated_at = excluded.updated_at
    RETURNING revision`);
  const deleteGlobal = db.prepare('DELETE FROM user_avatars WHERE user_id = ?');
  const upsertWorkspace = db.prepare(`INSERT INTO workspace_user_avatars (workspace_id, user_id, mime, content, revision, updated_at)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(workspace_id, user_id) DO UPDATE SET mime = excluded.mime, content = excluded.content,
      revision = workspace_user_avatars.revision + 1, updated_at = excluded.updated_at
    RETURNING revision`);
  const deleteWorkspace = db.prepare('DELETE FROM workspace_user_avatars WHERE workspace_id = ? AND user_id = ?');
  const activeWorkspaceCount = db.prepare('SELECT COUNT(*) AS count FROM active_memberships WHERE user_id = ?');

  const associatedWithWorkspace = db.prepare(`SELECT 1 WHERE
    EXISTS (SELECT 1 FROM memberships WHERE workspace_id = $workspace AND user_id = $user)
    OR EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.workspace_id = $workspace AND m.author_id = $user)
    OR EXISTS (SELECT 1 FROM kb_articles WHERE workspace_id = $workspace
      AND (author_id = $user OR editor_id = $user OR byline_id = $user))
    OR EXISTS (SELECT 1 FROM tickets WHERE workspace_id = $workspace
      AND (author_id = $user OR assignee_id = $user))
    OR EXISTS (SELECT 1 FROM contact_notes WHERE workspace_id = $workspace AND author_id = $user)`);

  const allowedInWidget = db.prepare(`SELECT 1 WHERE
    EXISTS (SELECT 1 FROM active_memberships WHERE workspace_id = $workspace AND user_id = $user AND seat = 'full')
    OR EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.workspace_id = $workspace AND m.sender = 'agent' AND m.author_id = $user)`);

  const allowedInHelpCenter = db.prepare(`SELECT 1 FROM kb_centers c
    WHERE c.workspace_id = $workspace AND c.slug = $center
      AND ($agent = 1 OR (c.enabled = 1 AND c.show_author = 1))
      AND (
        EXISTS (SELECT 1 FROM active_memberships WHERE workspace_id = $workspace AND user_id = $user)
        OR EXISTS (SELECT 1 FROM kb_placements p JOIN kb_articles a ON a.id = p.article_id
          JOIN kb_translations t ON t.article_id = a.id
          WHERE p.center_id = c.id AND a.workspace_id = $workspace AND a.kind = 'public' AND a.archived = 0
            AND t.published_at IS NOT NULL AND COALESCE(t.published_byline_id, a.author_id) = $user)
      ) LIMIT 1`);

  // messages has no author index, so a per-teammate lookup read the workspace's whole chat history
  // (about 20s on a large import, with the server blocked). Every reply bumps its conversation's
  // updated_at, so only conversations touched within the window can hold a recent reply.
  const recentWidgetTeam = db.prepare(`WITH recent AS (
      SELECT m.author_id, MAX(m.created_at) AS repliedAt
      FROM conversations c JOIN messages m ON m.conversation_id = c.id
      WHERE c.workspace_id = $workspace AND c.updated_at >= $since AND c.channel = 'chat'
        AND m.sender = 'agent' AND m.created_at >= $since AND m.author_id IS NOT NULL
      GROUP BY m.author_id)
    SELECT u.id, COALESCE(p.alias, u.name) AS name,
      COALESCE('w' || wa.revision, 'g' || ua.revision) AS version, r.repliedAt AS recentReply
    FROM active_memberships mship
    JOIN users u ON u.id = mship.user_id
    LEFT JOIN recent r ON r.author_id = u.id
    LEFT JOIN messenger_agent_profiles p ON p.workspace_id = mship.workspace_id AND p.user_id = u.id
    LEFT JOIN workspace_user_avatars wa ON wa.workspace_id = mship.workspace_id AND wa.user_id = u.id
    LEFT JOIN user_avatars ua ON ua.user_id = u.id
    WHERE mship.workspace_id = $workspace AND mship.seat = 'full' AND (wa.user_id IS NOT NULL OR ua.user_id IS NOT NULL)
    ORDER BY recentReply IS NULL ASC, recentReply DESC, u.id ASC
    LIMIT 3`);

  async function versionFor(workspaceId, userId) {
    if (!Number.isSafeInteger(userId) || userId < 1) return null;
    if (workspaceId) {
      const ws = await getWorkspaceMeta.get(workspaceId, userId);
      if (ws) return 'w' + ws.revision;
    }
    const g = await getGlobalMeta.get(userId);
    return g ? 'g' + g.revision : null;
  }

  async function info(workspaceId, userId) {
    const g = await getGlobalMeta.get(userId);
    const w = workspaceId ? (await getWorkspaceMeta.get(workspaceId, userId)) : null;
    const effectiveVersion = w ? 'w' + w.revision : g ? 'g' + g.revision : null;
    return {
      userId,
      avatarUrl: workspaceId ? workspaceAvatarUrl(workspaceId, userId, effectiveVersion) : accountAvatarUrl(g?.revision),
      hasGlobal: Boolean(g),
      hasWorkspace: Boolean(w),
      globalUrl: accountAvatarUrl(g?.revision),
      workspaceUrl: w && workspaceId ? `/api/workspaces/${workspaceId}/avatars/${userId}?scope=workspace&v=w${w.revision}` : null,
    };
  }

  // The picture to show, with its key when its bytes are in the file store: callers read it with storedFiles.load.
  function picture(row, version) {
    if (!row) return null;
    return { mime: row.mime, content: Buffer.from(row.content), version,
      ...(row.contentKey && { contentKey: row.contentKey, contentSize: row.contentSize }) };
  }

  async function readImage(workspaceId, userId, scope = 'effective') {
    if (!Number.isSafeInteger(userId) || userId < 1) return null;
    if (scope === 'workspace') {
      if (!workspaceId) return null;
      const row = await getWorkspace.get(workspaceId, userId);
      return picture(row, row && 'w' + row.revision);
    }
    if (scope === 'account') {
      const row = await getGlobal.get(userId);
      return picture(row, row && 'g' + row.revision);
    }
    if (workspaceId) {
      const ws = await getWorkspace.get(workspaceId, userId);
      if (ws) return picture(ws, 'w' + ws.revision);
    }
    const g = await getGlobal.get(userId);
    return picture(g, g && 'g' + g.revision);
  }

  // A moved picture is compared by its checksum, so an import can skip it without reading the file store.
  const samePicture = (row, content) => row.contentKey ? row.contentSha256 === sha256(content) : Buffer.from(row.content).equals(content);

  async function saveAccount(userId, imageInput) {
    const { mime, content } = parseAvatarImage(imageInput);
    const { revision } = await upsertGlobal.get(userId, mime, content, new Date().toISOString());
    return { revision, avatarUrl: accountAvatarUrl(revision) };
  }

  async function removeAccount(userId) {
    return (await deleteGlobal.run(userId)).changes > 0;
  }

  async function saveWorkspace(workspaceId, actorId, targetUserId, imageInput) {
    const { mime, content } = parseAvatarImage(imageInput);
    return transaction(async () => {
      if (!(await accounts.member(workspaceId, targetUserId))) fail(404, 'Teammate not found in this workspace.');
      const { revision } = await upsertWorkspace.get(workspaceId, targetUserId, mime, content, new Date().toISOString());
      if (actorId && actorId !== targetUserId) {
        const target = await accounts.user(targetUserId);
        await audit?.(workspaceId, actorId, 'Updated teammate profile picture', target?.name || `User #${targetUserId}`, 'Workspace profile picture');
      }
      return info(workspaceId, targetUserId);
    });
  }

  async function removeWorkspace(workspaceId, actorId, targetUserId) {
    return transaction(async () => {
      if (!(await accounts.member(workspaceId, targetUserId))) fail(404, 'Teammate not found in this workspace.');
      const removed = (await deleteWorkspace.run(workspaceId, targetUserId)).changes > 0;
      if (removed && actorId && actorId !== targetUserId) {
        const target = await accounts.user(targetUserId);
        await audit?.(workspaceId, actorId, 'Removed teammate profile picture', target?.name || `User #${targetUserId}`, 'Workspace profile picture');
      }
      return info(workspaceId, targetUserId);
    });
  }

  async function saveFromBuffer(workspaceId, targetUserId, buffer, { scope = 'auto' } = {}) {
    const { mime, content } = validateAvatarBuffer(buffer);
    return transaction(async () => {
      if (workspaceId && !(await accounts.member(workspaceId, targetUserId))) {
        fail(404, 'Teammate not found in this workspace.');
      }
      const existingWs = workspaceId ? (await getWorkspace.get(workspaceId, targetUserId)) : null;
      const existingGlobal = await getGlobal.get(targetUserId);
      let targetScope = scope;
      if (targetScope === 'auto') {
        if (existingWs) targetScope = 'workspace';
        else if (!workspaceId || (await activeWorkspaceCount.get(targetUserId)).count <= 1) targetScope = 'account';
        else targetScope = 'workspace';
      }
      const now = new Date().toISOString();
      if (targetScope === 'account') {
        if (existingGlobal && samePicture(existingGlobal, content)) {
          return { status: 'skipped', mime: existingGlobal.mime, version: 'g' + existingGlobal.revision };
        }
        const { revision } = await upsertGlobal.get(targetUserId, mime, content, now);
        return { status: existingGlobal ? 'updated' : 'created', mime, version: 'g' + revision };
      }
      if (existingWs && samePicture(existingWs, content)) {
        return { status: 'skipped', mime: existingWs.mime, version: 'w' + existingWs.revision };
      }
      const { revision } = await upsertWorkspace.get(workspaceId, targetUserId, mime, content, now);
      return { status: existingWs ? 'updated' : 'created', mime, version: 'w' + revision };
    });
  }

  async function widgetTeamAvatars(workspace) {
    if (!workspace) return [];
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    return (await recentWidgetTeam.all({ since, workspace: workspace.id })).map(row => ({
      name: row.name,
      avatarUrl: widgetAvatarUrl(workspace.slug, row.id, row.version),
    }));
  }

  return {
    versionFor,
    info,
    readImage,
    saveAccount,
    removeAccount,
    saveWorkspace,
    removeWorkspace,
    saveFromBuffer,
    widgetTeamAvatars,
    canServeInWorkspace: async (workspaceId, userId) => Boolean((await associatedWithWorkspace.get({ workspace: workspaceId, user: userId }))),
    canServeInWidget: async (workspaceId, userId) => Boolean((await allowedInWidget.get({ workspace: workspaceId, user: userId }))),
    canServeInHelpCenter: async (workspaceId, centerSlug, userId, isAgent = false) =>
      Boolean((await allowedInHelpCenter.get({ workspace: workspaceId, center: centerSlug, user: userId, agent: isAgent ? 1 : 0 }))),
  };
}
