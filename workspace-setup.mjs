// The Get started guide: which setup steps a workspace has finished, detected from its data where possible.
export const setupSteps = ['company-name', 'messenger-look', 'messenger-install', 'ai-agent', 'email', 'teammates', 'office-hours', 'help-article', 'first-reply'];

const siteLimit = 10;
const siteRefreshMs = 60 * 60 * 1000;
// Reserved names (RFC 2606) that are never a real customer website, e.g. test requests.
const placeholderHost = /(^|\.)(invalid|example|example\.(com|net|org))\.?$/i;

function realSite(origin) {
  if (typeof origin !== 'string' || !/^https?:\/\/[^/\s]{1,253}$/i.test(origin)) return false;
  try { return !placeholderHost.test(new URL(origin).hostname); }
  catch { return false; }
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateWorkspaceSetup(db) {
  db.exec(`
    CREATE TABLE workspace_setup (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0, 1)),
      steps TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(steps))
    );
    CREATE TABLE workspace_messenger_sites (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      origin TEXT NOT NULL,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, origin)
    );
  `);
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openWorkspaceSetup(db, now = Date.now) {
  const saved = db.prepare('SELECT hidden, steps FROM workspace_setup WHERE workspace_id = ?');
  const save = db.prepare(`INSERT INTO workspace_setup(workspace_id, hidden, steps) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET hidden = excluded.hidden, steps = excluded.steps`);
  const sites = db.prepare(`SELECT origin, last_seen_at AS seenAt FROM workspace_messenger_sites
    WHERE workspace_id = ? ORDER BY last_seen_at DESC, origin`);
  const siteCount = db.prepare('SELECT COUNT(*) AS count FROM workspace_messenger_sites WHERE workspace_id = ?');
  const touchSite = db.prepare(`INSERT INTO workspace_messenger_sites(workspace_id, origin, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace_id, origin) DO UPDATE SET last_seen_at = excluded.last_seen_at`);
  const knownSite = db.prepare('SELECT 1 FROM workspace_messenger_sites WHERE workspace_id = ? AND origin = ?');
  const detect = db.prepare(`SELECT
      EXISTS(SELECT 1 FROM workspace_messenger_home WHERE workspace_id = $workspace)
        OR EXISTS(SELECT 1 FROM messenger_brands WHERE workspace_id = $workspace) AS look,
      (SELECT COUNT(*) FROM active_memberships WHERE workspace_id = $workspace) > 1
        OR EXISTS(SELECT 1 FROM invitations WHERE workspace_id = $workspace AND expires_at > $now) AS teammates,
      EXISTS(SELECT 1 FROM office_hours WHERE workspace_id = $workspace AND team_scope = 0) AS hours,
      EXISTS(SELECT 1 FROM kb_articles a JOIN kb_translations t ON t.article_id = a.id
        WHERE a.workspace_id = $workspace AND a.kind = 'public' AND a.archived = 0 AND t.published_at IS NOT NULL) AS article,
      EXISTS(SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.workspace_id = $workspace AND m.sender = 'agent') AS reply,
      EXISTS(SELECT 1 FROM ai_agents a WHERE a.workspace_id = $workspace AND a.slug = 'default' AND a.status = 'live'
        AND EXISTS(SELECT 1 FROM ai_sources s WHERE s.workspace_id = $workspace AND s.agent_id = a.id
          AND s.enabled = 1 AND s.chunk_count > 0)) AS agent`);
  const recent = new Map();

  async function choices(workspace) {
    const row = await saved.get(workspace);
    return { hidden: Boolean(row?.hidden), steps: row ? JSON.parse(row.steps) : {} };
  }

  // pro: the AI agent answers customers only on Pro, so on Free a Live agent isn't done (see aiAgents.isLive).
  async function status(workspace, { emailConnected = false, named = true, pro = false } = {}) {
    const found = await detect.get({ workspace, now: now() });
    const site = (await sites.all(workspace)).find(row => realSite(row.origin)) ?? null;
    const detected = {
      'company-name': Boolean(named), 'messenger-look': Boolean(found.look), 'messenger-install': Boolean(site),
      'ai-agent': Boolean(found.agent) && Boolean(pro), email: Boolean(emailConnected),
      teammates: Boolean(found.teammates), 'office-hours': Boolean(found.hours), 'help-article': Boolean(found.article),
      'first-reply': Boolean(found.reply),
    };
    const { hidden, steps: marked } = await choices(workspace);
    const steps = setupSteps.map(id => ({
      id, detected: detected[id], choice: marked[id] ?? null,
      done: detected[id] || marked[id] === 'done', skipped: !detected[id] && marked[id] === 'skipped',
    }));
    return { hidden, steps, completed: steps.filter(step => step.done).length, total: steps.length, site, pro: Boolean(pro) };
  }

  async function update(workspace, input, context) {
    if (!input || typeof input !== 'object') fail(400, 'Choose a setup change.');
    const current = await choices(workspace);
    if (input.hidden !== undefined) {
      if (typeof input.hidden !== 'boolean') fail(400, 'Choose whether to hide the setup guide.');
      current.hidden = input.hidden;
    }
    if (input.step !== undefined) {
      if (!setupSteps.includes(input.step)) fail(400, 'Choose a setup step.');
      if (![null, 'done', 'skipped'].includes(input.choice)) fail(400, 'Mark the step as done or skipped, or clear it.');
      if (input.choice === null) delete current.steps[input.step];
      else current.steps[input.step] = input.choice;
    }
    await save.run(workspace, current.hidden ? 1 : 0, JSON.stringify(current.steps));
    return status(workspace, context);
  }

  // Called when Messenger loads on a customer's website. Writes at most hourly per site.
  async function recordSite(workspace, origin) { return db.transaction(async () => {
    if (!realSite(origin)) return;
    const key = workspace + ' ' + origin;
    const at = now();
    if (recent.has(key) && at - recent.get(key) < siteRefreshMs) return;
    if (!(await knownSite.get(workspace, origin)) && (await siteCount.get(workspace)).count >= siteLimit) return;
    recent.set(key, at);
    if (recent.size > 5000) recent.clear();
    await touchSite.run(workspace, origin, at, at);
  }); }

  return { status, update, recordSite };
}
