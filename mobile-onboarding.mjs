export function migrateMobileOnboarding(db) {
  db.exec(`CREATE TABLE workspace_mobile_onboarding (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    draft TEXT NOT NULL CHECK(json_valid(draft)),
    published TEXT CHECK(published IS NULL OR json_valid(published)),
    published_at INTEGER
  );`);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function content(input) {
  if (!Array.isArray(input?.pages) || input.pages.length < 2 || input.pages.length > 6 ||
      !['none', 'notifications'].includes(input.permission))
    fail(400, 'Choose two to six onboarding pages and a supported final action.');
  const pages = input.pages.map(page => {
    const title = typeof page?.title === 'string' ? page.title.trim() : '';
    const body = typeof page?.body === 'string' ? page.body.trim() : '';
    if (!title || title.length > 80 || !body || body.length > 400)
      fail(400, 'Enter a title and description for every onboarding page.');
    return { title, body };
  });
  return { pages, permission: input.permission };
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openMobileOnboarding(db, transaction, audit) {
  const read = db.prepare('SELECT revision,draft,published,published_at AS publishedAt FROM workspace_mobile_onboarding WHERE workspace_id=?');
  const insert = db.prepare('INSERT INTO workspace_mobile_onboarding(workspace_id,revision,draft) VALUES (?,1,?)');
  const update = db.prepare('UPDATE workspace_mobile_onboarding SET revision=revision+1,draft=? WHERE workspace_id=?');
  const release = db.prepare(`UPDATE workspace_mobile_onboarding SET revision=revision+1,
    published=draft,published_at=? WHERE workspace_id=?`);
  const unpublish = db.prepare(`UPDATE workspace_mobile_onboarding SET revision=revision+1,published=NULL,published_at=NULL WHERE workspace_id=?`);

  async function view(workspace) {
    const row = await read.get(workspace);
    return row ? { revision: row.revision, draft: JSON.parse(row.draft), publishedAt: row.publishedAt }
      : { revision: 0, draft: { pages: [], permission: 'none' }, publishedAt: null };
  }

  async function save(workspace, actor, input) {
    const draft = content(input);
    return transaction(async () => {
      const row = await read.get(workspace);
      if ((row?.revision ?? 0) !== input.revision) fail(412, 'This carousel changed. Reopen the editor.');
      if (row) await update.run(JSON.stringify(draft), workspace);
      else await insert.run(workspace, JSON.stringify(draft));
      await audit(workspace, actor, 'Saved mobile onboarding', 'Mobile onboarding', String(draft.pages.length) + ' pages');
      return view(workspace);
    });
  }

  async function publish(workspace, actor, input, now = Date.now()) {
    return transaction(async () => {
      const row = await read.get(workspace);
      if (!row) fail(409, 'Save the carousel before publishing.');
      if (row.revision !== input?.revision) fail(412, 'This carousel changed. Reopen the editor.');
      if (typeof input.live !== 'boolean') fail(400, 'Choose whether this carousel is live.');
      if (input.live) await release.run(now, workspace);
      else await unpublish.run(workspace);
      await audit(workspace, actor, input.live ? 'Published mobile onboarding' : 'Unpublished mobile onboarding', 'Mobile onboarding', '');
      return view(workspace);
    });
  }

  return { view, save, publish, async live(workspace) {
    const row = await read.get(workspace);
    return row?.published ? { ...JSON.parse(row.published), publishedAt: row.publishedAt } : null;
  } };
}
