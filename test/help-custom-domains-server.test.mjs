import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Stands in for Cloudflare's custom hostname API and for DNS inside the server process. A file named "active"
// in the fixture directory means the customer's CNAME is in place and the certificate is issued.
async function mockCloudflare() {
  const { appendFileSync, existsSync } = await import('node:fs');
  const { Resolver } = await import('node:dns/promises');
  const directory = process.env.CLOUDFLARE_FIXTURE_DIRECTORY;
  const fetchReal = globalThis.fetch;
  const records = new Map();
  let next = 1;
  const state = () => existsSync(directory + '/active') ? { status: 'active', ssl: { status: 'active' } } :
    { status: 'pending', ssl: { status: 'pending_validation' } };
  const view = record => ({ id: record.id, hostname: record.hostname, ...state() });
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.hostname !== 'api.cloudflare.com') return fetchReal(input, options);
    appendFileSync(directory + '/calls.jsonl', JSON.stringify({ method: options.method, path: url.pathname + url.search,
      authorization: options.headers?.Authorization, body: options.body ? JSON.parse(options.body) : null }) + '\n');
    const [, id] = /^\/client\/v4\/zones\/[a-f0-9]{32}\/custom_hostnames(?:\/([\w-]+))?$/.exec(url.pathname) ?? [];
    if (options.method === 'POST') {
      const record = { id: 'ch-' + next++, hostname: JSON.parse(options.body).hostname };
      records.set(record.id, record);
      return Response.json({ success: true, result: view(record) });
    }
    if (!id) return Response.json({ success: true,
      result: [...records.values()].filter(record => record.hostname === url.searchParams.get('hostname')).map(view) });
    const record = records.get(id);
    if (!record) return Response.json({ success: false, errors: [{ code: 1436, message: 'Custom hostname not found.' }] }, { status: 404 });
    if (options.method === 'DELETE') {
      records.delete(id);
      return Response.json({ success: true, result: { id } });
    }
    return Response.json({ success: true, result: view(record) });
  };
  Resolver.prototype.resolveCname = async hostname => {
    if (existsSync(directory + '/active')) return ['customers.bettercom.test'];
    throw Object.assign(new Error('queryCname ENODATA ' + hostname), { code: 'ENODATA' });
  };
}

test('KNW-040 a workspace owner connects a Help Center domain and customers reach it there', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-help-domains-'));
  const fixture = join(directory, 'cloudflare-fixture.mjs');
  await writeFile(fixture, `await (${mockCloudflare})();`);
  const key = randomBytes(32).toString('base64url');
  const token = 'fixture-cloudflare-api-token-0123456789';
  const app = spawn(process.execPath, ['--import', fixture, 'server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:', SUPPORT_ORIGIN: 'https://desk.example.test',
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password', SUPPORT_WORKSPACE_NAME: 'Acme',
      SUPPORT_HELP_PROXY_KEY: key, SUPPORT_HELP_CNAME_TARGET: 'customers.bettercom.test',
      SUPPORT_CLOUDFLARE_ZONE_ID: 'b'.repeat(32), SUPPORT_CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_FIXTURE_DIRECTORY: directory },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    let stderr = '';
    app.stderr.on('data', data => { stderr += data; });
    app.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:(\d+)/.exec(data);
      if (url) resolve(Number(url[1]));
    });
    app.once('error', reject);
    app.once('exit', () => reject(new Error(stderr)));
  });

  function send(path, { method = 'GET', host = 'desk.example.test', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const outgoing = request({ host: '127.0.0.1', port, path, method, headers: { Host: host, ...headers } }, response => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, text }));
      });
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  }
  async function desk(path, method = 'GET', data, expected = 200) {
    const headers = { Authorization: 'Basic ' + Buffer.from('owner:fixture-owner-password').toString('base64'),
      Origin: 'https://desk.example.test', ...(data && { 'Content-Type': 'application/json' }) };
    const response = await send(path, { method, headers, body: data && JSON.stringify(data) });
    assert.equal(response.status, expected, response.text);
    return JSON.parse(response.text);
  }
  const help = (headers = { 'x-bettercom-help-proxy': key }) => send('/', { host: 'help.acme-example.com', headers });
  const calls = async () => (await readFile(join(directory, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));

  const catalog = await desk('/api/workspaces/1/knowledge');
  assert.deepEqual(catalog.customDomains, { target: 'customers.bettercom.test' });
  const [center] = catalog.centers;
  assert.equal(center.customDomain, null);
  const domainPath = '/api/workspaces/1/knowledge/centers/' + center.id + '/domain';
  assert.equal((await help()).status, 421);

  await desk(domainPath, 'PUT', { hostname: 'acme-example.com' }, 400);
  const { domain } = await desk(domainPath, 'PUT', { hostname: 'https://Help.Acme-Example.com/' }, 201);
  assert.deepEqual({ hostname: domain.hostname, phase: domain.phase, dns: domain.dns, target: domain.target },
    { hostname: 'help.acme-example.com', phase: 'dns', dns: 'missing', target: 'customers.bettercom.test' });
  const [created] = await calls();
  assert.equal(created.method, 'POST');
  assert.equal(created.authorization, 'Bearer ' + token);
  assert.deepEqual(created.body, { hostname: 'help.acme-example.com', ssl: { method: 'http', type: 'dv' } });

  // Customers reach the Help Center on the new hostname, but only through the proxy that holds the key.
  const page = await help();
  assert.equal(page.status, 200);
  assert.match(page.text, /Acme Help Center/);
  assert.equal((await help({})).status, 421);
  assert.equal((await help({ 'x-bettercom-help-proxy': randomBytes(32).toString('base64url') })).status, 421);
  assert.equal((await send('/api/workspaces/1/knowledge', { host: 'help.acme-example.com', headers: { 'x-bettercom-help-proxy': key } })).status, 404);

  await writeFile(join(directory, 'active'), '');
  const live = await desk(domainPath + '?check=1');
  assert.equal(live.domain.phase, 'live');
  assert.equal((await desk('/api/workspaces/1/knowledge')).centers[0].customDomain.phase, 'live');

  const developer = await desk('/api/workspaces', 'POST', { name: 'Sandbox', environment: 'developer' }, 201);
  const sandbox = (await desk('/api/workspaces/' + developer.id + '/knowledge')).centers[0];
  assert.equal(sandbox.customDomain, undefined);
  await desk('/api/workspaces/' + developer.id + '/knowledge/centers/' + sandbox.id + '/domain', 'PUT', { hostname: 'help.sandbox.example' }, 404);

  assert.deepEqual(await desk(domainPath, 'DELETE'), { domain: null });
  assert.equal((await calls()).at(-1).method, 'DELETE');
  assert.equal((await help()).status, 421);
});
