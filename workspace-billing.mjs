import { mapInOrder, flatMapInOrder } from './in-order.mjs';
const metrics = { chat: 'Incoming chat messages', email: 'Incoming email messages' };
const currencyCodes = new Set(['USD', 'CAD', 'EUR', 'GBP', 'AUD']);
const invoiceNumber = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function migrateWorkspaceBilling(db) {
  db.exec(`
    CREATE TABLE workspace_billing_profiles (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      subscription TEXT NOT NULL,
      currency TEXT NOT NULL,
      renewal_on TEXT,
      expected_minor INTEGER
    );
    CREATE TABLE workspace_billing_invoices (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      number TEXT NOT NULL COLLATE NOCASE,
      issued_on TEXT NOT NULL,
      starts_on TEXT NOT NULL,
      ends_on TEXT NOT NULL,
      total_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      UNIQUE(workspace_id, number)
    );
    CREATE INDEX workspace_billing_history ON workspace_billing_invoices(workspace_id, issued_on DESC, id DESC);
    CREATE TABLE workspace_usage_alert_rules (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK(channel IN ('chat', 'email')),
      threshold INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, channel)
    );
    CREATE TABLE workspace_usage_alerts (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK(channel IN ('chat', 'email')),
      month TEXT NOT NULL,
      threshold INTEGER NOT NULL,
      count INTEGER NOT NULL,
      detected_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, channel, month, threshold)
    );
    CREATE INDEX workspace_usage_alert_history ON workspace_usage_alerts(workspace_id, detected_at DESC);
  `);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(at.valueOf()) && at.toISOString().slice(0, 10) === value;
}

function amount(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
}

function period(now) {
  const date = new Date(now);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const from = new Date(Date.UTC(year, month, 1)).toISOString();
  const to = new Date(Date.UTC(year, month + 1, 1)).toISOString();
  return { month: from.slice(0, 7), from, to };
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openWorkspaceBilling(db, transaction, audit) {
  const profile = db.prepare(`SELECT subscription, currency, renewal_on AS renewalOn, expected_minor AS expectedMinor
    FROM workspace_billing_profiles WHERE workspace_id=?`);
  const saveProfile = db.prepare(`INSERT INTO workspace_billing_profiles VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET subscription=excluded.subscription, currency=excluded.currency,
      renewal_on=excluded.renewal_on,expected_minor=excluded.expected_minor`);
  const invoiceColumns = 'id, number, issued_on AS issuedOn, starts_on AS startsOn, ends_on AS endsOn, total_minor AS totalMinor, currency';
  const invoices = db.prepare(`SELECT ${invoiceColumns} FROM workspace_billing_invoices
    WHERE workspace_id=? ORDER BY issued_on DESC,id DESC LIMIT 120`);
  const invoice = db.prepare(`SELECT ${invoiceColumns} FROM workspace_billing_invoices WHERE workspace_id=? AND id=?`);
  const addInvoice = db.prepare(`INSERT INTO workspace_billing_invoices(workspace_id,number,issued_on,starts_on,ends_on,total_minor,currency)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(workspace_id,number) DO NOTHING RETURNING id`);
  const usageCount = db.prepare(`SELECT COUNT(*) AS count FROM conversations c JOIN messages m ON m.conversation_id=c.id
    WHERE c.workspace_id=? AND c.channel=? AND m.sender='customer' AND m.created_at>=? AND m.created_at<?`);
  const readRules = db.prepare('SELECT channel,threshold FROM workspace_usage_alert_rules WHERE workspace_id=? ORDER BY channel');
  const pendingRules = db.prepare(`SELECT r.workspace_id AS workspace,r.channel,r.threshold FROM workspace_usage_alert_rules r
    WHERE NOT EXISTS(SELECT 1 FROM workspace_usage_alerts h
      WHERE h.workspace_id=r.workspace_id AND h.channel=r.channel AND h.month=? AND h.threshold=r.threshold)`);
  const upsertRule = db.prepare(`INSERT INTO workspace_usage_alert_rules VALUES (?,?,?)
    ON CONFLICT(workspace_id,channel) DO UPDATE SET threshold=excluded.threshold`);
  const removeRule = db.prepare('DELETE FROM workspace_usage_alert_rules WHERE workspace_id=? AND channel=?');
  const alertHistory = db.prepare(`SELECT channel, month, threshold, count, detected_at AS detectedAt FROM workspace_usage_alerts
    WHERE workspace_id=? AND month=? ORDER BY detected_at DESC LIMIT 50`);
  const recordAlert = db.prepare(`INSERT OR IGNORE INTO workspace_usage_alerts VALUES (?,?,?,?,?,?)
    RETURNING workspace_id AS workspace,channel,month,threshold,count,detected_at AS detectedAt`);

  async function view(workspace, now = Date.now()) {
    const scope = period(now);
    const configured = new Map((await readRules.all(workspace)).map(rule => [rule.channel, rule.threshold]));
    return {
      profile: (await profile.get(workspace)) || null,
      invoices: await invoices.all(workspace),
      month: scope.month,
      usage: (await mapInOrder(Object.entries(metrics), async ([channel, label]) => ({
        channel, label, count: (await usageCount.get(workspace, channel, scope.from, scope.to)).count,
        threshold: configured.get(channel) ?? null,
      }))),
      alerts: await alertHistory.all(workspace, scope.month),
    };
  }

  async function setProfile(workspace, actor, input) {
    const { subscription, currency, renewalOn, expectedMinor } = input ?? {};
    if (typeof subscription !== 'string' || !subscription.trim() || subscription.length > 80 || !currencyCodes.has(currency) ||
        (renewalOn !== null && !validDate(renewalOn)) || (expectedMinor !== null && !amount(expectedMinor)))
      fail(400, 'Enter a subscription name, supported currency, and valid renewal details.');
    return transaction(async () => {
      await saveProfile.run(workspace, subscription.trim(), currency, renewalOn, expectedMinor);
      await audit(workspace, actor, 'Updated billing record', 'Subscription', subscription.trim());
      return profile.get(workspace);
    });
  }

  async function record(workspace, actor, input) {
    const { number, issuedOn, startsOn, endsOn, totalMinor, currency } = input ?? {};
    if (typeof number !== 'string' || !invoiceNumber.test(number) || !currencyCodes.has(currency) || !amount(totalMinor) ||
        ![issuedOn, startsOn, endsOn].every(validDate) || endsOn < startsOn)
      fail(400, 'Enter a valid invoice number, period, issue date, currency, and total.');
    return transaction(async () => {
      const added = await addInvoice.get(workspace, number, issuedOn, startsOn, endsOn, totalMinor, currency);
      if (!added) fail(409, 'An invoice already uses this number in the workspace.');
      await audit(workspace, actor, 'Recorded billing invoice', 'Invoice', number);
      return invoice.get(workspace, added.id);
    });
  }

  async function findInvoice(workspace, id) {
    const row = await invoice.get(workspace, id);
    if (!row) fail(404, 'Invoice not found in this workspace.');
    return row;
  }

  async function detect(workspace, channel, threshold, scope, now) {
    const { count } = await usageCount.get(workspace, channel, scope.from, scope.to);
    return count >= threshold ? recordAlert.get(workspace, channel, scope.month, threshold, count, now) : undefined;
  }

  async function setAlert(workspace, actor, channel, threshold, now = Date.now()) {
    if (!Object.hasOwn(metrics, channel) || (threshold !== null &&
        (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > 10_000_000)))
      fail(400, 'Choose a channel and a whole-number threshold from 1 to 10,000,000.');
    return transaction(async () => {
      let alert;
      if (threshold === null) await removeRule.run(workspace, channel);
      else {
        await upsertRule.run(workspace, channel, threshold);
        alert = await detect(workspace, channel, threshold, period(now), now);
      }
      await audit(workspace, actor, threshold === null ? 'Removed usage alert' : 'Set usage alert', metrics[channel], String(threshold ?? 'Disabled'));
      return { alert: alert || null, view: await view(workspace, now) };
    });
  }

  async function evaluateAlerts(now = Date.now()) {
    const scope = period(now);
    if (!(await pendingRules.get(scope.month))) return [];
    return transaction(async () => (await flatMapInOrder((await pendingRules.all(scope.month)), async rule => {
      const alert = await detect(rule.workspace, rule.channel, rule.threshold, scope, now);
      return alert ? [alert] : [];
    })));
  }

  return { view, setProfile, record, findInvoice, setAlert, evaluateAlerts };
}
