import { BlockList, isIP } from 'node:net';
import { sessionSeconds } from './accounts.mjs';

const defaultMinutes = sessionSeconds / 60;
const defaultPolicy = { sessionMinutes: defaultMinutes, deskNetworks: [], apiNetworks: [] };

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function networks(entries) {
  if (!Array.isArray(entries) || entries.length > 100)
    fail(400, 'Use up to 100 IP addresses or CIDR networks.');
  const values = [];
  const rules = new BlockList();
  for (const entry of entries) {
    const cleaned = typeof entry === 'string' ? entry.trim() : '';
    const [address, mask, ...rest] = cleaned.split('/');
    const version = isIP(address);
    const family = version === 6 ? 'ipv6' : 'ipv4';
    const width = version === 6 ? 128 : 32;
    if (!version || address.includes('%') || rest.length || (mask !== undefined && (!/^\d{1,3}$/.test(mask) || Number(mask) > width)))
      fail(400, 'Enter a valid IPv4 or IPv6 address or CIDR network.');
    if (values.includes(cleaned)) continue;
    values.push(cleaned);
    if (mask === undefined) rules.addAddress(address, family);
    else rules.addSubnet(address, Number(mask), family);
  }
  return { values, rules };
}

function match(list, address) {
  if (!list.values.length) return true;
  if (!isIP(address)) return false;
  return list.rules.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

function settingsFor(input) {
  const { sessionMinutes, deskNetworks, apiNetworks } = input;
  if (!Number.isInteger(sessionMinutes) || sessionMinutes < 1 || sessionMinutes > defaultMinutes)
    fail(400, `Set a session duration from 1 to ${defaultMinutes} minutes.`);
  return { sessionMinutes, desk: networks(deskNetworks), api: networks(apiNetworks) };
}

function verdict(policy, client, now) {
  const { type, address, issuedAt } = client;
  if (type !== 'desk' && type !== 'api') return { status: 403, reason: 'Request type is unavailable.' };
  if (!match(policy[type], address)) return { status: 403,
    reason: type === 'desk' ? 'This network is not allowed to open the workspace.' : 'This network is not allowed for this workspace API.' };
  if (type === 'desk' && (!Number.isFinite(issuedAt) || now - issuedAt >= policy.sessionMinutes * 60_000))
    return { status: 401, reason: 'Your workspace session expired. Sign in again.' };
  return null;
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openWorkspaceSecurity(db, transaction) {
  const get = db.prepare(`SELECT session_minutes AS sessionMinutes, desk_networks AS deskNetworks, api_networks AS apiNetworks
    FROM workspace_access_policies WHERE workspace_id = ?`);
  const put = db.prepare(`INSERT INTO workspace_access_policies(workspace_id, session_minutes, desk_networks, api_networks)
    VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET session_minutes = excluded.session_minutes,
    desk_networks = excluded.desk_networks, api_networks = excluded.api_networks`);
  const addAudit = db.prepare(`INSERT INTO workspace_teammate_audit(workspace_id, actor_id, actor_name, action, subject, detail, occurred_at)
    SELECT ?, id, name, ?, ?, ?, ? FROM users WHERE id = ?`);
  const addSystemAudit = db.prepare(`INSERT INTO workspace_teammate_audit(workspace_id, actor_id, actor_name, action, subject, detail, occurred_at)
    VALUES (?, 0, 'PlentyChat', ?, ?, ?, ?)`);
  const lookupAudit = db.prepare(`SELECT id, actor_id AS actorId, actor_name AS actor, action, subject, detail, occurred_at AS occurredAt
    FROM workspace_teammate_audit WHERE workspace_id = $workspace AND id < $before AND
    ($query = '' OR INSTR(LOWER(actor_name || ' ' || action || ' ' || subject || ' ' || detail || ' ' ||
      strftime('%Y-%m-%dT%H:%M:%SZ', occurred_at / 1000, 'unixepoch')), LOWER($query)) > 0)
    ORDER BY id DESC LIMIT 51`);
  const checkedDefault = settingsFor(defaultPolicy);
  const cache = new Map();

  async function current(workspace) {
    const row = await get.get(workspace);
    if (!row) return { view: { ...defaultPolicy }, checked: checkedDefault };
    const stamp = `${row.sessionMinutes}\0${row.deskNetworks}\0${row.apiNetworks}`;
    const previous = cache.get(workspace);
    if (previous?.stamp === stamp) return previous;
    const view = { sessionMinutes: row.sessionMinutes, deskNetworks: JSON.parse(row.deskNetworks), apiNetworks: JSON.parse(row.apiNetworks) };
    const result = { stamp, view, checked: settingsFor(view) };
    cache.set(workspace, result);
    return result;
  }

  async function audit(workspace, actor, action, subject, detail) {
    if (actor !== null && actor !== undefined) await addAudit.run(workspace, action, subject, detail, Date.now(), actor);
  }

  // What the server did by itself.
  async function auditSystem(workspace, action, subject, detail) {
    await addSystemAudit.run(workspace, action, subject, detail, Date.now());
  }

  async function save(workspace, actor, input, client) {
    const checked = settingsFor(input);
    const denial = verdict(checked, client, Date.now());
    if (denial?.status === 401) fail(409, 'Sign in again before shortening this workspace’s session duration.');
    if (denial) fail(400, 'Include your current network for the way you are signed in before saving.');
    const view = { sessionMinutes: checked.sessionMinutes, deskNetworks: checked.desk.values, apiNetworks: checked.api.values };
    return transaction(async () => {
      const previous = (await current(workspace)).view;
      if (JSON.stringify(previous) === JSON.stringify(view)) return view;
      await put.run(workspace, checked.sessionMinutes, JSON.stringify(view.deskNetworks), JSON.stringify(view.apiNetworks));
      const changes = [];
      if (previous.sessionMinutes !== view.sessionMinutes) changes.push(`Session duration set to ${view.sessionMinutes} minutes`);
      if (JSON.stringify(previous.deskNetworks) !== JSON.stringify(view.deskNetworks))
        changes.push(view.deskNetworks.length ? `Desk allowlist set to ${view.deskNetworks.length} entries` : 'Desk allowlist disabled');
      if (JSON.stringify(previous.apiNetworks) !== JSON.stringify(view.apiNetworks))
        changes.push(view.apiNetworks.length ? `API allowlist set to ${view.apiNetworks.length} entries` : 'API allowlist disabled');
      await audit(workspace, actor, 'Changed workspace access rules', 'Workspace security', changes.join(' · '));
      return view;
    });
  }

  async function review(workspace) {
    const policy = (await current(workspace)).view;
    const entryCount = count => `${count} ${count === 1 ? 'entry' : 'entries'} configured.`;
    return { checks: [
      { id: 'sessionMinutes', title: 'Shortened sign-in session', active: policy.sessionMinutes < defaultMinutes,
        detail: policy.sessionMinutes < defaultMinutes ? `Configured for ${policy.sessionMinutes} minutes.` : 'Using the default 14-day session lifetime.' },
      { id: 'deskNetworks', title: 'Desk network allowlist', active: policy.deskNetworks.length > 0,
        detail: policy.deskNetworks.length ? entryCount(policy.deskNetworks.length) : 'Authorized teammates can use the desk from any network.' },
      { id: 'apiNetworks', title: 'Server API network allowlist', active: policy.apiNetworks.length > 0,
        detail: policy.apiNetworks.length ? entryCount(policy.apiNetworks.length) : 'Authorized server API clients can connect from any network.' },
    ] };
  }

  async function findAudit(workspace, query, before) {
    if (typeof query !== 'string' || query.length > 160) fail(400, 'Search the activity log with up to 160 characters.');
    if (!Number.isSafeInteger(before) || before < 1) fail(400, 'Choose a valid audit page.');
    const found = await lookupAudit.all({ workspace, query: query.trim(), before });
    const rows = found.slice(0, 50);
    return { rows, next: found.length > rows.length ? rows.at(-1).id : null };
  }

  return {
    read: async workspace => (await current(workspace)).view, review, save, audit, auditSystem, findAudit,
    refusal: async (workspace, client, now = Date.now()) => verdict((await current(workspace)).checked, client, now),
  };
}
