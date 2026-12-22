// PlentyChat's two plans: Free, and Pro at $49 a month per workspace. Pro puts the AI chatbot live in the Messenger,
// runs it on PlentyChat's own AI keys with no usage cap, and lets owners hide "Powered by PlentyChat".
//
// workspace_plans.plan holds the plan in force ('paid' means Pro; no row means Free). Everything else reads it.
// This module works it out from workspace_subscriptions: a complimentary grant, or a Stripe subscription that is
// active, trialing or past due (Stripe is still retrying the card, so the workspace keeps Pro meanwhile).
export const proPriceMinor = 4900;
export const proMessage = 'The AI chatbot answers customers on the Pro plan ($49/month). An owner can upgrade in Settings → Workspace → Billing and usage.';
const paying = new Set(['active', 'trialing', 'past_due']);

export function migrateWorkspacePlans(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_subscriptions (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    complimentary INTEGER NOT NULL DEFAULT 0 CHECK (complimentary IN (0, 1)),
    stripe_customer_id TEXT UNIQUE,
    stripe_subscription_id TEXT UNIQUE,
    stripe_status TEXT,
    renews_at INTEGER,
    ends_at INTEGER,
    updated_at INTEGER NOT NULL
  )`);
  const now = Date.now();
  // Workspaces whose AI agent already answers customers, or that PlentyChat already set to paid, keep Pro at no
  // charge, so the plan change switches nothing off.
  db.prepare(`INSERT INTO workspace_subscriptions(workspace_id, complimentary, updated_at)
    SELECT w.id, 1, ? FROM workspaces w
    WHERE EXISTS (SELECT 1 FROM ai_agents a WHERE a.workspace_id = w.id AND a.status = 'live')
      OR EXISTS (SELECT 1 FROM workspace_plans p WHERE p.workspace_id = w.id AND p.plan = 'paid')
    ON CONFLICT(workspace_id) DO UPDATE SET complimentary = 1`).run(now);
  db.prepare(`INSERT INTO workspace_plans(workspace_id, plan, updated_at)
    SELECT workspace_id, 'paid', ? FROM workspace_subscriptions WHERE complimentary = 1
    ON CONFLICT(workspace_id) DO UPDATE SET plan = 'paid', updated_at = excluded.updated_at`).run(now);
}

const id = workspace => workspace && typeof workspace === 'object' ? workspace.id : workspace;

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {ReturnType<typeof import('./self-hosted-pro.mjs').openSelfHostedPro> | null} [license] On a self-hosted server, what
 *   decides a workspace's plan instead of the tables here.
 */
export function openWorkspacePlans(db, transaction, audit, license = null) {
  const read = db.prepare(`SELECT complimentary, stripe_customer_id AS customerId, stripe_subscription_id AS subscriptionId,
    stripe_status AS status, renews_at AS renewsAt, ends_at AS endsAt FROM workspace_subscriptions WHERE workspace_id = ?`);
  const readPlan = db.prepare('SELECT plan FROM workspace_plans WHERE workspace_id = ?');
  const writePlan = db.prepare(`INSERT INTO workspace_plans(workspace_id, plan, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET plan = excluded.plan, updated_at = excluded.updated_at`);
  const ensure = db.prepare(`INSERT INTO workspace_subscriptions(workspace_id, updated_at) VALUES (?, ?)
    ON CONFLICT(workspace_id) DO NOTHING`);
  const writeComplimentary = db.prepare('UPDATE workspace_subscriptions SET complimentary = ?, updated_at = ? WHERE workspace_id = ?');
  const writeCustomer = db.prepare('UPDATE workspace_subscriptions SET stripe_customer_id = ?, updated_at = ? WHERE workspace_id = ?');
  const writeSubscription = db.prepare(`UPDATE workspace_subscriptions SET stripe_customer_id = ?, stripe_subscription_id = ?,
    stripe_status = ?, renews_at = ?, ends_at = ?, updated_at = ? WHERE workspace_id = ?`);
  const bySubscription = db.prepare('SELECT workspace_id AS id FROM workspace_subscriptions WHERE stripe_subscription_id = ?');
  const byCustomer = db.prepare('SELECT workspace_id AS id FROM workspace_subscriptions WHERE stripe_customer_id = ?');
  const workspaceExists = db.prepare('SELECT 1 FROM workspaces WHERE id = ?');

  const isPro = async workspace => license ? license.isActive(id(workspace)) : (await readPlan.get(id(workspace)))?.plan === 'paid';

  async function summary(workspace) {
    if (license) return license.summary(workspace);
    const row = await read.get(workspace);
    const pro = await isPro(workspace);
    const complimentary = Boolean(row?.complimentary);
    const billed = pro && !complimentary && paying.has(row?.status);
    return {
      plan: pro ? 'pro' : 'free',
      complimentary,
      pastDue: billed && row.status === 'past_due',
      renewsAt: billed && !row.endsAt ? row.renewsAt : null,
      endsAt: billed ? row.endsAt : null,
      canManage: Boolean(row?.customerId),
    };
  }

  // Writes the plan the subscription row allows, and logs a change made by a teammate.
  async function refresh(workspace, actor, now) {
    const row = await read.get(workspace);
    const next = row && (row.complimentary || paying.has(row.status)) ? 'paid' : 'free';
    if (((await readPlan.get(workspace))?.plan ?? 'free') === next) return;
    await writePlan.run(workspace, next, now);
    await audit(workspace, actor, next === 'paid' ? 'Moved to Pro' : 'Moved to Free', 'Plan', next === 'paid' ? 'Pro' : 'Free');
  }

  async function setComplimentary(target, on, actor = null, now = Date.now()) {
    if (license) throw Object.assign(new Error('Pro needs a license on a self-hosted server.'), { status: 402 });
    const workspace = id(target);
    return transaction(async () => {
      await ensure.run(workspace, now);
      await writeComplimentary.run(on ? 1 : 0, now, workspace);
      await refresh(workspace, actor, now);
      return summary(workspace);
    });
  }

  const customerFor = async workspace => (await read.get(workspace))?.customerId ?? null;

  async function linkCustomer(workspace, customerId, now = Date.now()) {
    return transaction(async () => {
      await ensure.run(workspace, now);
      const current = (await read.get(workspace)).customerId;
      if (current) return current;
      await writeCustomer.run(customerId, now, workspace);
      return customerId;
    });
  }

  // The workspace a Stripe subscription or customer belongs to: the links stored here first, then the workspace id
  // PlentyChat wrote into the subscription's metadata at checkout.
  async function workspaceFor({ subscriptionId, customerId, workspaceId }) {
    const linked = (subscriptionId && (await bySubscription.get(subscriptionId))?.id) ?? (customerId && (await byCustomer.get(customerId))?.id);
    if (linked) return linked;
    const named = /^[1-9]\d{0,15}$/.test(String(workspaceId ?? '')) ? Number(workspaceId) : null;
    return named && (await workspaceExists.get(named)) ? named : null;
  }

  // Stores a Stripe subscription (as Stripe's API returns it) for the workspace and updates its plan.
  async function syncSubscription(workspace, subscription, actor = null, now = Date.now()) {
    return transaction(async () => {
      await ensure.run(workspace, now);
      const row = await read.get(workspace);
      const customer = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id ?? null;
      const otherOwner = id => id !== undefined && id !== workspace;
      // A subscription or customer already linked to another workspace is never moved here.
      if (otherOwner((await bySubscription.get(subscription.id))?.id) || (customer && otherOwner((await byCustomer.get(customer))?.id))) return summary(workspace);
      // A second subscription never replaces one that is paying (an abandoned or duplicate checkout, say). The caller
      // reads the stored subscription back from Stripe first, so a stale status here doesn't hold a new one out.
      if (row.subscriptionId && row.subscriptionId !== subscription.id && paying.has(row.status)) return summary(workspace);
      const seconds = value => Number.isSafeInteger(value) && value > 0 ? value * 1000 : null;
      // Newer Stripe API versions keep the billing period on the subscription's items.
      const periodEnd = seconds(subscription.current_period_end ?? subscription.items?.data?.[0]?.current_period_end);
      const endsAt = subscription.cancel_at_period_end ? periodEnd : seconds(subscription.cancel_at);
      await writeSubscription.run(customer ?? row.customerId, subscription.id, String(subscription.status ?? ''), periodEnd, endsAt, now, workspace);
      await refresh(workspace, actor, now);
      return summary(workspace);
    });
  }

  // The stored subscription when it's paying and isn't this one: the caller refreshes it before syncing another.
  async function otherPayingSubscription(workspace, subscriptionId) {
    const row = await read.get(workspace);
    return row?.subscriptionId && row.subscriptionId !== subscriptionId && paying.has(row.status) ? row.subscriptionId : null;
  }

  return { isPro, summary, setComplimentary, customerFor, linkCustomer, workspaceFor, syncSubscription, otherPayingSubscription };
}
