import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { publicHelpCenterPageUrl } from '../intercom-client.mjs';
import { intercomHelpCenterTheme } from '../intercom-import.mjs';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// Shaped like the __NEXT_DATA__ an Intercom Help Center page embeds (trimmed to the fields the importer reads).
function intercomTheme({ logo = null } = {}) {
  return {
    color: '0f7a6c',
    siteName: 'Acme Help',
    headline: 'Hi, how can we help?',
    subheadline: 'Guides and answers from the Acme team',
    headerFontColor: 'ffffff',
    logo,
    customizationOptions: {
      header: { backgroundColor: '#0057FF', fontColor: '#ffffff' },
      global: { font: { primary: 'Merriweather', secondary: 'Merriweather' } },
    },
  };
}

const helpCenterPage = theme => `<!DOCTYPE html><html><head><title>Acme Help</title></head><body>
<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { app: { id: 'abc123' }, theme } } })}</script>
</body></html>`;

test('Intercom Help Center themes are read from the public page and mapped to PlentyChat settings', () => {
  const theme = intercomHelpCenterTheme(helpCenterPage(intercomTheme({ logo: 'https://downloads.intercomcdn.com/i/o/1/logo.png' })));
  assert.deepEqual(theme, {
    color: '#0f7a6c',
    headerColor: '#0057ff',
    logo: 'https://downloads.intercomcdn.com/i/o/1/logo.png',
    headline: 'Hi, how can we help?',
    subheadline: 'Guides and answers from the Acme team',
    font: 'serif',
  });
  // A bundle can carry the theme object directly; the header color falls back to the brand color.
  assert.equal(intercomHelpCenterTheme({ color: 'ec632b' }).headerColor, '#ec632b');
  assert.equal(intercomHelpCenterTheme({ color: 'ec632b', customizationOptions: { global: { font: { secondary: 'Verdana' } } } }).font, 'humanist');
  assert.equal(intercomHelpCenterTheme({ color: 'ec632b', customizationOptions: { global: { font: { secondary: 'Open Sans' } } } }).font, 'system');
  assert.equal(intercomHelpCenterTheme({ color: 'ec632b', customizationOptions: { global: { font: { secondary: 'Acme Display' } } } }).font, null);
  assert.equal(intercomHelpCenterTheme('<html><body>No data</body></html>'), null);
  assert.equal(intercomHelpCenterTheme('<script id="__NEXT_DATA__" type="application/json">{broken</script>'), null);
  assert.equal(intercomHelpCenterTheme({ color: 'not-a-color', logo: 'javascript:alert(1)' }), null);

  // Pages may live on a custom domain, but only over HTTPS on the default port.
  assert.ok(publicHelpCenterPageUrl('https://help.acme.example/en/'));
  assert.equal(publicHelpCenterPageUrl('http://help.acme.example/'), null);
  assert.equal(publicHelpCenterPageUrl('https://help.acme.example:8443/'), null);
  assert.equal(publicHelpCenterPageUrl('https://user:pass@help.acme.example/'), null);
  assert.ok(publicHelpCenterPageUrl('http://127.0.0.1:9000/hc', 'http://127.0.0.1:9000'));
  assert.equal(publicHelpCenterPageUrl('https://intercom.help/acme/', 'http://127.0.0.1:9000'), null);
});

test('Intercom bundle branding updates the Help Center and fills unset Messenger settings only', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Alex Owner' }, false, {});
  const workspace = await store.accounts.workspaceFor(1, 1);
  const bundle = {
    source: 'intercom-brand',
    help_centers: [{ id: 'hc_1', identifier: 'acme', display_name: 'Acme Help', theme: intercomTheme({ logo: 'https://downloads.intercomcdn.com/i/o/1/logo.png' }) }],
  };

  const job = await store.intercomImport.runBundleImport(workspace, 1, { bundle });
  assert.equal(job.state, 'completed');
  assert.equal(job.summary.helpCenterBranding.updated, 1);
  assert.equal(job.summary.messengerBranding.created, 1);
  assert.ok(job.warnings.some(warning => warning.includes('do not download Help Center logos')));
  assert.ok(job.warnings.some(warning => warning.includes('Messenger now uses your Intercom Help Center brand color')));

  const center = await (await store.knowledge.catalog(workspace.id)).centers[0];
  assert.equal(center.theme, '#0057FF');
  assert.equal(center.heading, 'Hi, how can we help?');
  assert.equal(center.description, 'Guides and answers from the Acme team');
  assert.equal(center.font, 'serif');
  assert.equal(center.hasLogo, false);

  let [brand] = (await store.messengerBrands.list(workspace.id)).brands;
  assert.equal(brand.origin, '');
  assert.equal(brand.name, workspace.name);
  assert.equal(brand.helpCenter, center.slug);
  assert.equal(brand.palettes.light.action, '#0f7a6c');
  assert.equal(brand.palettes.dark.action, '#7bb6ae');
  assert.equal(brand.palettes.light.surface, '#ffffff');

  // Re-running changes nothing.
  const repeat = await store.intercomImport.runBundleImport(workspace, 1, { bundle });
  assert.equal(repeat.summary.helpCenterBranding.skipped, 1);
  assert.equal(repeat.summary.messengerBranding.skipped, 1);
  assert.equal((await (await store.knowledge.catalog(workspace.id)).centers[0]).revision, center.revision);

  // Messenger colors chosen in PlentyChat are kept; Intercom's Help Center theme is the source of truth for the Help Center.
  await store.messengerBrands.save(workspace.id, brand.id, {
    ...brand, palettes: { ...brand.palettes, light: { ...brand.palettes.light, action: '#222222' } },
  });
  bundle.help_centers[0].theme = { ...intercomTheme(), color: 'c2410c', headline: 'Welcome to Acme support',
    customizationOptions: {} };
  const changed = await store.intercomImport.runBundleImport(workspace, 1, { bundle });
  assert.equal(changed.summary.helpCenterBranding.updated, 1);
  assert.equal(changed.summary.messengerBranding.skipped, 1);
  const updated = await (await store.knowledge.catalog(workspace.id)).centers[0];
  assert.equal(updated.theme, '#C2410C');
  assert.equal(updated.heading, 'Welcome to Acme support');
  assert.equal(updated.font, 'serif');
  [brand] = (await store.messengerBrands.list(workspace.id)).brands;
  assert.equal(brand.palettes.light.action, '#222222');

  // Turning branding off leaves both untouched.
  bundle.help_centers[0].theme = { color: '0f7a6c' };
  const skipped = await store.intercomImport.runBundleImport(workspace, 1, { bundle, selected: { branding: false } });
  assert.equal(skipped.summary.helpCenterBranding.updated, 0);
  assert.equal((await (await store.knowledge.catalog(workspace.id)).centers[0]).theme, '#C2410C');
});

test('Intercom API branding reads each public Help Center page, copies its logo and links the Messenger', { timeout: 15_000 }, async t => {
  const pageRequests = [];
  const mockApi = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const base = `http://127.0.0.1:${mockApi.address().port}`;
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/me') return json(200, { type: 'admin', name: 'Owner', app: { id_code: 'brandapp', name: 'Acme Intercom' } });
    if (url.pathname === '/admins') return json(200, { type: 'admin.list', admins: [] });
    if (url.pathname === '/help_center/help_centers') {
      return json(200, { type: 'list', total_count: 3, data: [
        { id: 'hc_main', identifier: 'acme', display_name: 'Acme Help', website_turned_on: true, url: `${base}/acme` },
        { id: 'hc_dev', identifier: 'acme-dev', display_name: 'Developer Docs', website_turned_on: true, url: `${base}/missing` },
        { id: 'hc_off', identifier: 'acme-off', display_name: 'Turned off', website_turned_on: false, url: `${base}/off` },
      ] });
    }
    if (url.pathname === '/acme') {
      pageRequests.push(url.pathname);
      res.writeHead(302, { Location: '/acme/en/' });
      return res.end();
    }
    if (url.pathname === '/acme/en/') {
      pageRequests.push(url.pathname);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(helpCenterPage(intercomTheme({ logo: `${base}/cdn/logo.png` })));
    }
    if (url.pathname === '/cdn/logo.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(TINY_PNG);
    }
    pageRequests.push(url.pathname);
    return json(404, { message: 'Not found' });
  });
  await new Promise(resolve => mockApi.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    mockApi.closeAllConnections?.();
    mockApi.close(resolve);
  }));

  const store = await openStore(':memory:', { username: 'owner', name: 'Alex Owner' }, false, {}, undefined, undefined,
    null, null, [], undefined, { apiBaseOverride: `http://127.0.0.1:${mockApi.address().port}` });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const selected = Object.fromEntries(['teams', 'tags', 'attributes', 'companies', 'contacts', 'contactEvents', 'segments', 'conversations',
    'knowledgeBase', 'internalArticles', 'macros', 'sequences', 'outbound', 'workflows', 'tickets'].map(key => [key, false]));
  const started = await store.intercomImport.startApiImport(workspace, 1, { token: 'test-token', region: 'us', selected });
  await store.intercomImport.waitForJob(started.id);
  const job = await store.intercomImport.read(workspace.id, started.id);

  assert.equal(job.state, 'completed', job.error);
  assert.equal(job.summary.helpCenterBranding.updated, 1);
  assert.equal(job.summary.messengerBranding.created, 1);
  assert.deepEqual(pageRequests, ['/acme', '/acme/en/', '/missing']);
  assert.ok(job.warnings.some(warning => warning.includes('"Developer Docs": its public page could not be read')));

  const center = await (await store.knowledge.catalog(workspace.id)).centers[0];
  assert.equal(center.theme, '#0057FF');
  assert.equal(center.heading, 'Hi, how can we help?');
  assert.equal(center.hasLogo, true);
  const logo = await store.knowledge.logo(workspace.id, center.slug, true);
  assert.equal(logo.type, 'image/png');
  assert.deepEqual(Buffer.from(logo.content), TINY_PNG);

  const [brand] = (await store.messengerBrands.list(workspace.id)).brands;
  assert.equal(brand.helpCenter, center.slug);
  assert.equal(brand.palettes.light.action, '#0f7a6c');
  assert.equal(brand.hasLogo, false);

  // A second run finds nothing new to change, including the logo.
  const again = await store.intercomImport.startApiImport(workspace, 1, { token: 'test-token', region: 'us', selected });
  await store.intercomImport.waitForJob(again.id);
  const repeat = await store.intercomImport.read(workspace.id, again.id);
  assert.equal(repeat.summary.helpCenterBranding.skipped, 1);
  assert.equal(repeat.summary.messengerBranding.skipped, 1);
});
