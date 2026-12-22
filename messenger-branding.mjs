// "Powered by PlentyChat" in the Messenger, and the plan that decides whether a workspace may hide it.
// Every workspace is on the free plan until its row in workspace_plans says 'paid' (Pro), which workspace-plans.mjs
// keeps in step with the workspace's subscription. A free workspace always shows the link; a Pro one shows it
// unless an owner turns on "Hide Powered by PlentyChat".
export const plans = ['free', 'paid'];
export const upgradeMessage = 'Upgrade to Pro to hide “Powered by PlentyChat”.';

export function migrateMessengerBranding(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_plans (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      plan TEXT NOT NULL CHECK (plan IN ('free', 'paid')),
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspace_messenger_branding (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      hide_powered_by INTEGER NOT NULL CHECK (hide_powered_by IN (0, 1)),
      updated_at INTEGER NOT NULL
    );
  `);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {((workspace: number) => Promise<boolean>) | null} [licensed] On a self-hosted server, whether the workspace has a
 *   Pro license (self-hosted-pro.mjs).
 */
export function openMessengerBranding(db, transaction, audit, licensed = null) {
  const readPlan = db.prepare('SELECT plan FROM workspace_plans WHERE workspace_id = ?');
  const writePlan = db.prepare(`INSERT INTO workspace_plans(workspace_id, plan, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET plan = excluded.plan, updated_at = excluded.updated_at`);
  const readHidden = db.prepare('SELECT hide_powered_by AS hidden FROM workspace_messenger_branding WHERE workspace_id = ?');
  const writeHidden = db.prepare(`INSERT INTO workspace_messenger_branding(workspace_id, hide_powered_by, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET hide_powered_by = excluded.hide_powered_by, updated_at = excluded.updated_at`);

  const plan = async workspace => licensed ? ((await licensed(workspace)) ? 'paid' : 'free') : (await readPlan.get(workspace))?.plan ?? 'free';

  async function setPlan(workspace, value, now = Date.now()) {
    if (!plans.includes(value)) fail(400, 'Choose the free or paid plan.');
    await writePlan.run(workspace, value, now);
    return value;
  }

  async function settings(workspace) {
    const current = await plan(workspace);
    return { plan: current, canHide: current === 'paid', hidePoweredBy: (await readHidden.get(workspace))?.hidden === 1 };
  }

  async function save(workspace, actor, input, now = Date.now()) {
    const hidePoweredBy = input?.hidePoweredBy;
    if (typeof hidePoweredBy !== 'boolean') fail(400, 'Choose whether to hide “Powered by PlentyChat”.');
    return transaction(async () => {
      if (hidePoweredBy && (await plan(workspace)) !== 'paid') fail(402, upgradeMessage);
      // Saving the value it already has changes nothing, so it writes and logs nothing.
      if (((await readHidden.get(workspace))?.hidden === 1) !== hidePoweredBy) {
        await writeHidden.run(workspace, hidePoweredBy ? 1 : 0, now);
        await audit(workspace, actor, hidePoweredBy ? 'Hid Powered by PlentyChat' : 'Showed Powered by PlentyChat', 'Messenger', 'PlentyChat branding');
      }
      return settings(workspace);
    });
  }

  // A workspace that moves back to the free plan shows the link again, whatever it saved while paid.
  async function showPoweredBy(workspace) {
    const { canHide, hidePoweredBy } = await settings(workspace);
    return !(canHide && hidePoweredBy);
  }

  return { plan, setPlan, settings, save, showPoweredBy };
}
