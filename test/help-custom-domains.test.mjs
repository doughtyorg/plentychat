import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { configureCustomDomains, domainPhase, normalizeHostname, openCustomDomainService } from '../help-custom-domains.mjs';
import { configureHelpDomains } from '../help-domains.mjs';
import { migrate } from '../schema.mjs';
import { openStore } from '../store.mjs';

const zone = 'a'.repeat(32);
const token = 'fixture-cloudflare-api-token-0123456789';
const env = { SUPPORT_HELP_CNAME_TARGET: 'customers.bettercom.test', SUPPORT_CLOUDFLARE_ZONE_ID: zone, SUPPORT_CLOUDFLARE_API_TOKEN: token };

test('KNW-040 an installation on schema 143 gains the custom domain table when it upgrades', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, { username: 'owner', workspaceName: 'Acme' });
  const latest = db.prepare('PRAGMA user_version').get().user_version;
  db.exec('DROP TABLE help_custom_domains; PRAGMA user_version = 143');
  migrate(db, { username: 'owner', workspaceName: 'Acme' });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, latest);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'help_custom_domains'").get());
});

test('KNW-040 hostnames people paste are normalized and Cloudflare states read as setup phases', () => {
  assert.equal(normalizeHostname('  https://Help.Acme.com/articles?x=1 '), 'help.acme.com');
  assert.equal(normalizeHostname('help.acme.com.'), 'help.acme.com');
  assert.equal(normalizeHostname('hilfe.bücher.de'), 'hilfe.xn--bcher-kva.de');
  for (const value of ['', 'help acme.com', 'user@help.acme.com', 'help.acme.com:8443', '*.acme.com', '127.0.0.1', 'localhost', null, 'a'.repeat(400)])
    assert.equal(normalizeHostname(value), '', String(value));
  assert.equal(domainPhase({ status: 'pending', sslStatus: 'pending_validation' }), 'dns');
  assert.equal(domainPhase({ status: 'moved', sslStatus: 'active' }), 'dns');
  assert.equal(domainPhase({ status: 'active', sslStatus: 'pending_validation' }), 'certificate');
  assert.equal(domainPhase({ status: 'pending', sslStatus: 'pending_deployment' }), 'certificate');
  assert.equal(domainPhase({ status: 'active', sslStatus: 'active' }), 'live');
  assert.equal(domainPhase({ status: 'active', sslStatus: 'validation_timed_out' }), 'failed');
  assert.equal(domainPhase({ status: 'blocked', sslStatus: 'pending_validation' }), 'failed');
});

test('KNW-040 the Cloudflare client sends custom hostname requests and explains refusals', async () => {
  assert.equal(configureCustomDomains({}), null);
  assert.throws(() => configureCustomDomains({ ...env, SUPPORT_CLOUDFLARE_API_TOKEN: '' }), /SUPPORT_CLOUDFLARE_API_TOKEN together/);
  assert.throws(() => configureCustomDomains({ ...env, SUPPORT_CLOUDFLARE_ZONE_ID: 'zone' }), /together/);
  assert.throws(() => configureCustomDomains({ ...env, SUPPORT_HELP_CNAME_TARGET: 'https://customers.bettercom.test' }), /together/);
  const calls = [];
  let reply = () => Response.json({ success: true, result: { id: 'ch-1', hostname: 'help.acme.com', status: 'pending',
    ssl: { status: 'pending_validation', validation_errors: [{ message: 'Waiting for the CNAME record.' }] } } });
  const fetch = async (url, options) => {
    calls.push({ url, method: options.method, auth: options.headers.Authorization, body: options.body && JSON.parse(options.body) });
    return reply(url, options);
  };
  const cloudflare = configureCustomDomains(env, { fetch });
  const base = 'https://api.cloudflare.com/client/v4/zones/' + zone + '/custom_hostnames';
  assert.deepEqual(await cloudflare.create('help.acme.com'),
    { id: 'ch-1', status: 'pending', sslStatus: 'pending_validation', problem: 'Waiting for the CNAME record.' });
  assert.deepEqual(calls[0], { url: base, method: 'POST', auth: 'Bearer ' + token,
    body: { hostname: 'help.acme.com', ssl: { method: 'http', type: 'dv' } } });

  reply = () => Response.json({ success: true, result: [{ id: 'ch-0', hostname: 'other.help.acme.com', status: 'active', ssl: { status: 'active' } },
    { id: 'ch-2', hostname: 'help.acme.com', status: 'active', ssl: { status: 'active' } }] });
  assert.equal((await cloudflare.find('help.acme.com')).id, 'ch-2');
  assert.equal(calls.at(-1).url, base + '?hostname=help.acme.com');

  reply = () => Response.json({ success: false, errors: [{ code: 1436, message: 'Custom hostname not found.' }] }, { status: 404 });
  assert.equal(await cloudflare.get('ch-1'), null);
  assert.equal(await cloudflare.remove('ch-1'), null);
  assert.equal(calls.at(-1).method, 'DELETE');
  reply = () => Response.json({ success: false, errors: [{ code: 1406, message: 'Duplicate custom hostname found.' }] }, { status: 409 });
  await assert.rejects(cloudflare.create('help.acme.com'), { status: 422, message: /Duplicate custom hostname found/ });
  const logged = console.error;
  console.error = () => {};
  try {
    reply = () => Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: 403 });
    await assert.rejects(cloudflare.create('help.acme.com'), { status: 502, message: /unavailable right now/ });
    reply = () => { throw new TypeError('fetch failed'); };
    await assert.rejects(cloudflare.get('ch-1'), { status: 502, message: /couldn’t reach Cloudflare/ });
  } finally { console.error = logged; }
});

function fakeCloudflare() {
  const hostnames = new Map();
  let next = 1;
  const state = record => ({ id: record.id, status: record.status, sslStatus: record.sslStatus, problem: null });
  return {
    hostnames,
    failNext: null,
    target: 'customers.bettercom.test',
    async create(hostname) {
      if (this.failNext) { const error = this.failNext; this.failNext = null; throw error; }
      if ([...hostnames.values()].some(record => record.hostname === hostname))
        throw Object.assign(new Error('Cloudflare couldn’t add this domain: Duplicate custom hostname found.'), { status: 422 });
      const record = { id: 'ch-' + next++, hostname, status: 'pending', sslStatus: 'pending_validation' };
      hostnames.set(record.id, record);
      return state(record);
    },
    async get(id) { return hostnames.has(id) ? state(hostnames.get(id)) : null; },
    async find(hostname) {
      const record = [...hostnames.values()].find(entry => entry.hostname === hostname);
      return record ? state(record) : null;
    },
    retries: 0,
    async retry(id) { this.retries++; hostnames.get(id).sslStatus = 'pending_validation'; return state(hostnames.get(id)); },
    async remove(id) { hostnames.delete(id); return null; },
  };
}

test('KNW-040 owners connect, check, retry and remove a Help Center domain', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' });
  const cloudflare = fakeCloudflare();
  let clock = 1_000_000;
  let dns = [];
  const domains = openCustomDomainService(store.helpCustomDomains, cloudflare, {
    reserved: hostname => hostname === 'desk.bettercom.test' || hostname.endsWith('.bettercom.test'),
    lookup: async () => dns, now: () => clock,
  });
  const center = await (await store.knowledge.catalog(1)).centers[0];

  await assert.rejects(domains.connect(1, 1, center.id, 'acme.com'), { status: 400, message: /subdomain, like help\.acme\.com/ });
  await assert.rejects(domains.connect(1, 1, center.id, 'help.bettercom.test'), { status: 400 });
  await assert.rejects(domains.connect(1, 1, center.id, 'nope'), { status: 400 });
  await assert.rejects(domains.connect(1, 1, 999, 'help.acme.com'), { status: 404 });

  // Cloudflare refuses: the hostname stays free to try again.
  cloudflare.failNext = Object.assign(new Error('Cloudflare couldn’t add this domain: blocked'), { status: 422 });
  await assert.rejects(domains.connect(1, 1, center.id, 'help.acme.com'), { status: 422 });
  assert.equal(await store.helpCustomDomains.get(1, center.id), null);

  const connected = await domains.connect(1, 1, center.id, 'https://Help.Acme.com/');
  assert.equal(connected.hostname, 'help.acme.com');
  assert.equal(connected.phase, 'dns');
  assert.equal(connected.dns, 'missing');
  assert.equal(connected.target, 'customers.bettercom.test');
  // Not served until Cloudflare accepted it, then served by slug so renames keep working.
  assert.deepEqual({ ...await store.helpCustomDomains.route('help.acme.com') }, { hostname: 'help.acme.com', workspace: (await store.accounts.workspaceById(1)).slug, center: center.slug });
  assert.equal(await store.helpCustomDomains.route('other.acme.com'), null);
  await assert.rejects(domains.connect(1, 1, center.id, 'docs.acme.com'), { status: 409, message: /already has a domain/ });
  const second = await store.knowledge.saveCenter(1, undefined, { ...center, slug: 'wholesale', name: 'Wholesale' });
  await assert.rejects(domains.connect(1, 1, second.id, 'help.acme.com'), { status: 409, message: /already connected/ });

  // The owner points DNS at the wrong place, fixes it, and Cloudflare finishes.
  dns = ['acme.herokudns.com'];
  clock += 5_000;
  assert.equal((await domains.refresh(1, center.id)).dns, 'missing', 'checks wait between Cloudflare requests');
  assert.deepEqual(await domains.refresh(1, center.id, { force: true }).then(({ dns, dnsTarget }) => ({ dns, dnsTarget })),
    { dns: 'other', dnsTarget: 'acme.herokudns.com' });
  // The CNAME is in place but Cloudflare hasn't validated yet: PlentyChat asks it to, at most every few minutes.
  dns = ['customers.bettercom.test'];
  clock += 20_000;
  assert.deepEqual(await domains.refresh(1, center.id).then(({ phase, dns }) => ({ phase, dns })), { phase: 'dns', dns: 'ok' });
  assert.equal(cloudflare.retries, 1);
  clock += 20_000;
  await domains.refresh(1, center.id);
  assert.equal(cloudflare.retries, 1);
  const [hostname] = cloudflare.hostnames.values();
  Object.assign(hostname, { status: 'active', sslStatus: 'pending_issuance' });
  clock += 20_000;
  assert.deepEqual(await domains.refresh(1, center.id).then(({ phase, dns }) => ({ phase, dns })), { phase: 'certificate', dns: 'ok' });
  hostname.sslStatus = 'validation_timed_out';
  clock += 20_000;
  assert.equal((await domains.refresh(1, center.id)).phase, 'failed');
  assert.equal((await domains.retry(1, center.id)).phase, 'certificate');
  assert.equal(cloudflare.retries, 2);
  hostname.sslStatus = 'active';
  clock += 20_000;
  const live = await domains.refresh(1, center.id);
  assert.equal(live.phase, 'live');
  assert.equal(live.problem, null);
  assert.deepEqual((await domains.list(1)).map(({ centerId, hostname, phase }) => ({ centerId, hostname, phase })),
    [{ centerId: center.id, hostname: 'help.acme.com', phase: 'live' }]);
  clock += 60_000;
  assert.equal((await domains.refresh(1, center.id)).checkedAt, live.checkedAt, 'a live domain is rechecked only every few hours');

  // Someone deleted the hostname in Cloudflare: checking registers it again.
  cloudflare.hostnames.clear();
  const again = await domains.refresh(1, center.id, { force: true });
  assert.equal(again.phase, 'dns');
  assert.equal(cloudflare.hostnames.size, 1);

  await domains.remove(1, 1, center.id);
  assert.equal(await store.helpCustomDomains.get(1, center.id), null);
  assert.equal(cloudflare.hostnames.size, 0);
  assert.equal(await store.helpCustomDomains.route('help.acme.com'), null);
  assert.equal(await domains.remove(1, 1, center.id), null);
  await assert.rejects(domains.retry(1, center.id), { status: 404 });

  // A hostname Cloudflare still has from an unfinished removal is adopted, not refused.
  await cloudflare.create('help.acme.com');
  assert.equal((await domains.connect(1, 1, center.id, 'help.acme.com')).hostname, 'help.acme.com');
  assert.equal(cloudflare.hostnames.size, 1);
});

test('KNW-040 deleting a workspace releases its domains', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' });
  const cloudflare = fakeCloudflare();
  const domains = openCustomDomainService(store.helpCustomDomains, cloudflare, { lookup: async () => [] });
  const workspace = await store.accounts.createWorkspace('Second workspace', 1, 'live');
  const center = await (await store.knowledge.catalog(workspace.id)).centers[0];
  await domains.connect(workspace.id, 1, center.id, 'help.second.example');
  const ids = await domains.providerIds(workspace.id);
  assert.equal(ids.length, 1);
  await store.workspaceRemoval.deleteWorkspace(workspace.id, 1, workspace.slug);
  assert.equal(await store.helpCustomDomains.route('help.second.example'), null);
  await domains.forget(ids);
  assert.equal(cloudflare.hostnames.size, 0);
});

test('KNW-040 connected hostnames are served only through the proxy that holds the key', async () => {
  const key = randomBytes(32).toString('base64url');
  const binding = { hostname: 'help.acme.com', workspace: 'acme', center: 'support' };
  const managed = hostname => hostname === binding.hostname ? binding : null;
  const options = { appOrigin: 'https://bettercom.test', localBackend: false, demo: false, isLoopback: value => value === '127.0.0.1', managed };
  assert.throws(() => configureHelpDomains('[]', key, options), /loopback backend/);
  assert.throws(() => configureHelpDomains('[]', '', { ...options, edge: true }), /SUPPORT_HELP_PROXY_KEY/);
  assert.equal(await configureHelpDomains('[]', '', { ...options, managed: null }).route({ url: '/' }), null);
  const req = (authority, proof, remoteAddress = '10.0.0.7') => ({
    url: '/', socket: { remoteAddress },
    headersDistinct: { host: [authority], ...(proof && { 'x-bettercom-help-proxy': [proof] }) },
  });
  const edge = configureHelpDomains('[]', key, { ...options, edge: true });
  assert.deepEqual(await edge.route(req('help.acme.com', key)), binding);
  assert.deepEqual(await edge.route(req('Help.Acme.com', key)), binding);
  assert.equal(await edge.route(req('bettercom.test', key)), null);
  await assert.rejects(() => edge.route(req('help.acme.com')), { status: 421 });
  await assert.rejects(() => edge.route(req('help.acme.com', randomBytes(32).toString('base64url'))), { status: 421 });
  await assert.rejects(() => edge.route(req('docs.acme.com', key)), { status: 421 });
  const local = configureHelpDomains('[]', key, { ...options, localBackend: true });
  await assert.rejects(() => local.route(req('help.acme.com', key)), { status: 421 });
  assert.deepEqual(await local.route(req('help.acme.com', key, '127.0.0.1')), binding);
  const configured = configureHelpDomains(JSON.stringify([{ hostname: 'docs.acme.com', workspace: 'acme', center: 'docs' }]), key,
    { ...options, edge: true });
  assert.equal(configured.configured('docs.acme.com'), true);
  assert.deepEqual(await configured.route(req('docs.acme.com', key)), { hostname: 'docs.acme.com', workspace: 'acme', center: 'docs' });
  assert.deepEqual(await configured.route(req('help.acme.com', key)), binding);
});
