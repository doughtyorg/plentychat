import { Resolver } from 'node:dns/promises';
import { domainToASCII } from 'node:url';
import { hostnamePattern } from './help-domains.mjs';

// Workspace owners connect their own subdomain (help.acme.com) to a Help Center. PlentyChat registers it as a
// Cloudflare for SaaS custom hostname, which issues the certificate once the customer's CNAME points at us.
const cloudflareApi = 'https://api.cloudflare.com/client/v4';
const maxPerWorkspace = 10;
const pendingRecheck = 15_000;
const liveRecheck = 6 * 3_600_000;
// Cloudflare backs off between validation attempts. Once DNS shows the CNAME, ask it to validate now, this often.
const validationNudge = 5 * 60_000;
const failedCertificate = /timed_out$|^(expired|deleted|inactive|deactivating|pending_deletion)$/;
const issuingCertificate = new Set(['pending_issuance', 'pending_deployment', 'staging_deployment', 'staging_active',
  'holding_deployment', 'backup_issued']);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateHelpCustomDomains(db) {
  db.exec(`CREATE TABLE help_custom_domains (
    id INTEGER PRIMARY KEY,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    center_id INTEGER NOT NULL UNIQUE,
    hostname TEXT NOT NULL UNIQUE,
    provider_id TEXT UNIQUE,
    status TEXT NOT NULL,
    ssl_status TEXT NOT NULL,
    problem TEXT,
    dns_target TEXT,
    created_at INTEGER NOT NULL,
    checked_at INTEGER,
    nudged_at INTEGER,
    FOREIGN KEY (workspace_id, center_id) REFERENCES kb_centers(workspace_id, id) ON DELETE CASCADE
  )`);
}

// What the owner sees: where setup is, in plain terms, from Cloudflare's hostname and certificate states.
export function domainPhase({ status, sslStatus }) {
  if (status === 'active' && sslStatus === 'active') return 'live';
  if (['blocked', 'pending_blocked', 'deleted', 'pending_deletion'].includes(status) || failedCertificate.test(sslStatus)) return 'failed';
  if (status === 'active' || issuingCertificate.has(sslStatus)) return 'certificate';
  return 'dns';
}

// Accepts what people paste ("https://Help.Acme.com/"), returns the lowercase ASCII hostname or ''.
export function normalizeHostname(input) {
  if (typeof input !== 'string' || input.length > 300) return '';
  const value = input.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/\.$/, '');
  if (!value || /[\s@:\\]/.test(value)) return '';
  const ascii = domainToASCII(value);
  return hostnamePattern.test(ascii) ? ascii : '';
}

export function configureCustomDomains(env, { fetch = globalThis.fetch } = {}) {
  const target = env.SUPPORT_HELP_CNAME_TARGET;
  const zone = env.SUPPORT_CLOUDFLARE_ZONE_ID;
  const token = env.SUPPORT_CLOUDFLARE_API_TOKEN;
  if (!target && !zone && !token) return null;
  if (!hostnamePattern.test(target ?? '') || !/^[a-f0-9]{32}$/.test(zone ?? '') || !/^[\x21-\x7e]{20,400}$/.test(token ?? ''))
    throw new Error('Set SUPPORT_HELP_CNAME_TARGET, SUPPORT_CLOUDFLARE_ZONE_ID and SUPPORT_CLOUDFLARE_API_TOKEN together to let workspaces connect their own Help Center domains.');
  const base = cloudflareApi + '/zones/' + zone + '/custom_hostnames';

  async function call(method, path = '', body) {
    let response;
    try {
      response = await fetch(base + path, {
        method, signal: AbortSignal.timeout(15_000),
        headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      });
    } catch {
      fail(502, 'PlentyChat couldn’t reach Cloudflare. Try again in a minute.');
    }
    const data = await response.json().catch(() => null);
    if (response.ok && data?.success !== false) return data?.result ?? null;
    if (response.status === 404 && method !== 'POST') return null;
    const message = (Array.isArray(data?.errors) ? data.errors : []).find(error => typeof error?.message === 'string')?.message;
    if ([401, 403, 429].includes(response.status) || response.status >= 500 || !message) {
      console.error('Cloudflare custom hostname request failed', method, response.status,
        (Array.isArray(data?.errors) ? data.errors : []).map(error => error?.code).join(','));
      fail(502, 'Custom domains are unavailable right now. Try again later.');
    }
    fail(422, 'Cloudflare couldn’t add this domain: ' + message.slice(0, 280));
  }

  function summary(result) {
    if (!result || typeof result.id !== 'string' || !/^[\w-]{1,64}$/.test(result.id))
      fail(502, 'Custom domains are unavailable right now. Try again later.');
    const problems = [
      ...(Array.isArray(result.verification_errors) ? result.verification_errors : []),
      ...(Array.isArray(result.ssl?.validation_errors) ? result.ssl.validation_errors.map(error => error?.message) : []),
    ].filter(value => typeof value === 'string' && value.trim());
    return {
      id: result.id,
      status: typeof result.status === 'string' ? result.status.slice(0, 40) : 'pending',
      sslStatus: typeof result.ssl?.status === 'string' ? result.ssl.status.slice(0, 40) : 'initializing',
      problem: problems[0]?.trim().slice(0, 300) || null,
    };
  }

  const certificate = { method: 'http', type: 'dv' };
  return {
    target,
    create: async hostname => summary(await call('POST', '', { hostname, ssl: certificate })),
    async get(id) {
      const result = await call('GET', '/' + encodeURIComponent(id));
      return result && summary(result);
    },
    async find(hostname) {
      const results = await call('GET', '?hostname=' + encodeURIComponent(hostname));
      const match = Array.isArray(results) && results.find(result => result?.hostname === hostname);
      return match ? summary(match) : null;
    },
    // Starts certificate validation again after it timed out.
    retry: async id => summary(await call('PATCH', '/' + encodeURIComponent(id), { ssl: certificate })),
    remove: id => call('DELETE', '/' + encodeURIComponent(id)),
  };
}

// The CNAME the customer's hostname has right now, so the owner sees what to fix: [] means none,
// null means DNS couldn't tell us.
export async function cnameLookup(hostname) {
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  try {
    return (await resolver.resolveCname(hostname)).map(value => value.toLowerCase().replace(/\.$/, ''));
  } catch (error) {
    return ['ENODATA', 'ENOTFOUND'].includes(error.code) ? [] : null;
  }
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openHelpCustomDomains(db, transaction, audit) {
  const columns = `id, workspace_id AS workspaceId, center_id AS centerId, hostname, provider_id AS providerId, status,
    ssl_status AS sslStatus, problem, dns_target AS dnsTarget, created_at AS createdAt, checked_at AS checkedAt, nudged_at AS nudgedAt`;
  const forCenter = db.prepare('SELECT ' + columns + ' FROM help_custom_domains WHERE workspace_id = ? AND center_id = ?');
  const forWorkspace = db.prepare('SELECT ' + columns + ' FROM help_custom_domains WHERE workspace_id = ? ORDER BY id');
  const byHostname = db.prepare(`SELECT d.hostname, w.slug AS workspace, c.slug AS center FROM help_custom_domains d
    JOIN workspaces w ON w.id = d.workspace_id JOIN kb_centers c ON c.workspace_id = d.workspace_id AND c.id = d.center_id
    WHERE d.hostname = ? AND d.provider_id IS NOT NULL`);
  const center = db.prepare('SELECT name FROM kb_centers WHERE workspace_id = ? AND id = ?');
  const taken = db.prepare('SELECT 1 FROM help_custom_domains WHERE hostname = ?');
  const count = db.prepare('SELECT COUNT(*) AS total FROM help_custom_domains WHERE workspace_id = ?');
  const insert = db.prepare(`INSERT INTO help_custom_domains(workspace_id, center_id, hostname, status, ssl_status, created_at)
    VALUES (?, ?, ?, 'pending', 'initializing', ?) RETURNING id`);
  const save = db.prepare(`UPDATE help_custom_domains SET provider_id = ?, status = ?, ssl_status = ?, problem = ?, dns_target = ?,
    checked_at = ?, nudged_at = COALESCE(?, nudged_at) WHERE id = ? AND hostname = ?`);
  const discard = db.prepare('DELETE FROM help_custom_domains WHERE id = ? AND provider_id IS NULL');
  const remove = db.prepare('DELETE FROM help_custom_domains WHERE id = ?');
  const byId = db.prepare('SELECT ' + columns + ' FROM help_custom_domains WHERE id = ?');

  return {
    get: async (workspace, centerId) => (await forCenter.get(workspace, centerId)) ?? null,
    list: workspace => forWorkspace.all(workspace),
    // Only domains Cloudflare accepted are served.
    route: async hostname => (await byHostname.get(hostname)) ?? null,
    async claim(workspace, centerId, hostname, now) {
      return transaction(async () => {
        if (!(await center.get(workspace, centerId))) fail(404, 'Help Center not found.');
        if ((await forCenter.get(workspace, centerId))) fail(409, 'This Help Center already has a domain. Remove it before connecting another.');
        if ((await taken.get(hostname))) fail(409, 'That domain is already connected to a Help Center.');
        if ((await count.get(workspace)).total >= maxPerWorkspace) fail(409, 'A workspace can connect up to ' + maxPerWorkspace + ' domains.');
        return (await insert.get(workspace, centerId, hostname, now)).id;
      });
    },
    // Called when Cloudflare refused the domain, so the hostname is free to try again.
    discard: id => discard.run(id),
    async save(id, hostname, provider, dnsTarget, now, nudgedAt = null) {
      await save.run(provider.id, provider.status, provider.sslStatus, provider.problem, dnsTarget, now, nudgedAt, id, hostname);
      return (await byId.get(id)) ?? null;
    },
    async connected(workspace, actor, record) {
      const { name } = (await center.get(workspace, record.centerId)) ?? {};
      await audit(workspace, actor, 'Connected Help Center domain', record.hostname, name ?? '');
    },
    async release(workspace, actor, centerId) {
      return transaction(async () => {
        const record = await forCenter.get(workspace, centerId);
        if (!record) return null;
        await remove.run(record.id);
        await audit(workspace, actor, 'Removed Help Center domain', record.hostname, (await center.get(workspace, centerId))?.name ?? '');
        return record;
      });
    },
  };
}

// Connects, checks and removes domains: the records stay in step with Cloudflare's custom hostnames.
/**
 * @param {Awaited<ReturnType<typeof import('./store.mjs').openStore>>['helpCustomDomains']} records
 */
export function openCustomDomainService(records, provider, { reserved = () => false, lookup = cnameLookup, now = Date.now } = {}) {
  const { target } = provider;

  async function observeDns(record, phase) {
    if (phase === 'live') return target;
    const found = await lookup(record.hostname).catch(() => null);
    if (found === null) return record.dnsTarget;
    return found.length ? found[0].slice(0, 253) : '';
  }

  function present(record) {
    if (!record) return null;
    const phase = domainPhase(record);
    const dns = phase === 'live' ? 'ok' : record.dnsTarget === null ? 'unknown' : record.dnsTarget === '' ? 'missing' :
      record.dnsTarget === target ? 'ok' : 'other';
    return {
      hostname: record.hostname, phase, problem: phase === 'live' ? null : record.problem,
      dns, dnsTarget: dns === 'other' ? record.dnsTarget : null, target,
      createdAt: new Date(record.createdAt).toISOString(),
      checkedAt: record.checkedAt ? new Date(record.checkedAt).toISOString() : null,
    };
  }

  // Cloudflare may have lost a hostname (removed by hand, or the zone was reset): register it again.
  async function current(record) {
    const found = record.providerId ? await provider.get(record.providerId) : null;
    return found ?? await provider.find(record.hostname) ?? await provider.create(record.hostname);
  }

  async function sync(record, read) {
    let state = await read();
    const dnsTarget = await observeDns(record, domainPhase(state));
    let nudged = null;
    if (domainPhase(state) === 'dns' && dnsTarget === target && now() - (record.nudgedAt ?? 0) >= validationNudge) {
      nudged = now();
      state = await provider.retry(state.id).catch(() => state);
    }
    return records.save(record.id, record.hostname, state, dnsTarget, now(), nudged);
  }

  return {
    target,
    list: async workspace => (await records.list(workspace)).map(record => ({ centerId: record.centerId, ...present(record) })),
    async connect(workspace, actor, centerId, input) {
      const hostname = normalizeHostname(input);
      if (!hostname) fail(400, 'Enter a domain like help.yourcompany.com.');
      if (hostname.split('.').length < 3) fail(400, 'Use a subdomain, like help.' + hostname + '. Your main domain can keep pointing at your website.');
      if (reserved(hostname) || hostname === target || hostname.endsWith('.' + target))
        fail(400, 'Use a subdomain of a domain your company owns.');
      const id = await records.claim(workspace, centerId, hostname, now());
      let state;
      try {
        // A hostname left behind in Cloudflare (by an earlier removal that didn't finish) is reused.
        state = await provider.create(hostname).catch(async error => (await provider.find(hostname).catch(() => null)) ?? Promise.reject(error));
      } catch (error) {
        await records.discard(id);
        throw error;
      }
      const record = await records.save(id, hostname, state, await observeDns({ hostname, dnsTarget: null }, domainPhase(state)), now());
      await records.connected(workspace, actor, record);
      return present(record);
    },
    async refresh(workspace, centerId, { force = false } = {}) {
      const record = await records.get(workspace, centerId);
      if (!record) return null;
      const age = now() - (record.checkedAt ?? 0);
      if (!force && age < (domainPhase(record) === 'live' ? liveRecheck : pendingRecheck)) return present(record);
      return present(await sync(record, () => current(record)));
    },
    async retry(workspace, centerId) {
      const record = await records.get(workspace, centerId);
      if (!record) fail(404, 'Connect a domain first.');
      if (domainPhase(record) === 'live') return present(record);
      return present(await sync(record, async () => {
        const state = await current(record);
        return domainPhase(state) === 'failed' ? provider.retry(state.id) : state;
      }));
    },
    async remove(workspace, actor, centerId) {
      const record = await records.get(workspace, centerId);
      if (!record) return null;
      if (record.providerId) await provider.remove(record.providerId);
      await records.release(workspace, actor, centerId);
      return null;
    },
    providerIds: async workspace => (await records.list(workspace)).map(record => record.providerId).filter(Boolean),
    // After a workspace is deleted its rows are gone, so release the Cloudflare hostnames too.
    async forget(ids) {
      return Promise.allSettled(ids.map(id => provider.remove(id))).then(results => {
        const failed = results.filter(result => result.status === 'rejected').length;
        if (failed) console.error('Could not remove', failed, 'Cloudflare custom hostnames of a deleted workspace');
      });
    },
  };
}
