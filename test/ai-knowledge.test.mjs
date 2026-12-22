import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { crawlSite } from '../ai-crawler.mjs';
import { chunkDocument, extractArticleText, extractFileText } from '../ai-ingest.mjs';
import { configureAiProviders } from '../ai-providers.mjs';
import { buildRetrievalQuery } from '../ai-retrieval.mjs';
import { openStore } from '../store.mjs';
import { selfHosted } from '../edition.mjs';

function buildMinimalZip(filename, contentBuffer) {
  const nameBuf = Buffer.from(filename, 'utf8');
  const compressed = deflateRawSync(contentBuffer);

  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(8, 8);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(contentBuffer.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(localHeader, 30);

  const centralDir = Buffer.alloc(46 + nameBuf.length);
  centralDir.writeUInt32LE(0x02014b50, 0);
  centralDir.writeUInt16LE(20, 4);
  centralDir.writeUInt16LE(20, 6);
  centralDir.writeUInt16LE(8, 10);
  centralDir.writeUInt32LE(compressed.length, 20);
  centralDir.writeUInt32LE(contentBuffer.length, 24);
  centralDir.writeUInt16LE(nameBuf.length, 28);
  centralDir.writeUInt32LE(0, 42);
  nameBuf.copy(centralDir, 46);

  const cdOffset = localHeader.length + compressed.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([localHeader, compressed, centralDir, eocd]);
}

function buildMinimalPdf(streams) {
  const parts = ['%PDF-1.4\n'];
  for (const { dict, data } of streams) {
    parts.push(`1 0 obj\n<<${dict}>>\nstream\n`);
    parts.push(data);
    parts.push('\nendstream\nendobj\n');
  }
  parts.push('%%EOF');
  return Buffer.concat(parts.map(p => (Buffer.isBuffer(p) ? p : Buffer.from(p, 'latin1'))));
}

function parseSseText(text) {
  const frames = [];
  for (const block of text.split('\n\n')) {
    if (!block.trim()) continue;
    let event = 'message';
    const dataLines = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length) frames.push({ event, data: JSON.parse(dataLines.join('\n')) });
  }
  return frames;
}

async function startServer(envOverrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-ai-kb-'));
  const dbPath = join(dir, 'support.sqlite');
  const env = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: '0',
    SUPPORT_DB: dbPath,
    SUPPORT_USER: 'owner',
    SUPPORT_PASSWORD: 'test-password-123456',
    SUPPORT_ORIGIN: '',
    ...envOverrides,
  };
  const child = spawn(process.execPath, ['server.mjs', ...(envOverrides.DEMO ? ['--demo'] : [])], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = await new Promise((resolve, reject) => {
    let err = '';
    child.stderr.on('data', d => { err += d; });
    child.stdout.on('data', d => {
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(d.toString());
      if (match) resolve(match[0]);
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error(err || 'Server exited early')));
  });
  return {
    base,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('extractFileText parses txt, md, csv, html, docx, and flate/plain pdfs, and chunks with headings', () => {
  const txt = extractFileText({ filename: 'notes.txt', buffer: Buffer.from('Hello\nWorld') });
  assert.equal(txt.text, 'Hello\nWorld');

  const csv = extractFileText({ filename: 'plans.csv', buffer: Buffer.from('Plan,Price\nStarter,"$19,00"\nPro,$49') });
  assert.match(csv.text, /Plan: Starter \| Price: \$19,00/);

  const html = extractFileText({
    filename: 'faq.html',
    buffer: Buffer.from('<html><head><title>FAQ</title></head><body><nav>Nav Noise</nav><main><h1>Shipping</h1><p>Ships in 24h.</p></main><footer>Footer Noise</footer></body></html>'),
  });
  assert.equal(html.title, 'FAQ');
  assert.match(html.text, /Ships in 24h/);
  assert.doesNotMatch(html.text, /Nav Noise|Footer Noise/);

  const docxXml = '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Annual refunds are valid within 30 days.</w:t></w:r></w:p></w:body></w:document>';
  const docxBuf = buildMinimalZip('word/document.xml', Buffer.from(docxXml, 'utf8'));
  const docx = extractFileText({ filename: 'policy.docx', buffer: docxBuf });
  assert.match(docx.text, /Annual refunds are valid within 30 days/);

  const plainPdf = buildMinimalPdf([{ dict: '', data: 'BT (Warranty covers 2 years) Tj ET' }]);
  assert.match(extractFileText({ filename: 'warranty.pdf', buffer: plainPdf }).text, /Warranty covers 2 years/);

  const compressedStream = deflateSync(Buffer.from('BT [(Express ) -20 (delivery takes 2 days.)] TJ ET', 'latin1'));
  const flatePdf = buildMinimalPdf([{ dict: '/Filter /FlateDecode', data: compressedStream }]);
  assert.match(extractFileText({ filename: 'delivery.pdf', buffer: flatePdf }).text, /Express delivery takes 2 days/);

  assert.throws(() => extractFileText({ filename: 'scan.pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') }), { status: 400 });

  const chunks = chunkDocument({
    title: 'Guide',
    content: '# Intro\n\n' + 'A'.repeat(1200) + '\n\n# Billing\n\n' + 'B'.repeat(1200),
    targetChars: 1300,
    overlapChars: 100,
  });
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].heading, 'Intro');
  assert.equal(chunks[1].heading, 'Billing');
});

test('crawlSite discovers links, parses sitemaps, strips boilerplate, and enforces SSRF guards', async t => {
  const site = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Docs Home</title></head><body><nav>Site Nav</nav><main><p>Welcome to docs.</p><a href="/docs/shipping">Shipping</a><a href="/admin">Admin</a></main></body></html>');
      return;
    }
    if (req.url === '/docs/shipping') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Shipping Guide</title></head><body><main><p>International shipping takes 5 business days.</p></main></body></html>');
      return;
    }
    if (req.url === '/admin') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Admin</title></head><body><main><p>Excluded page</p></main></body></html>');
      return;
    }
    if (req.url === '/sitemap.xml') {
      const origin = `http://127.0.0.1:${site.address().port}`;
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<urlset><url><loc>${origin}/docs/shipping</loc></url><url><loc>${origin}/admin</loc></url></urlset>`);
      return;
    }
    res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  t.after(() => new Promise(resolve => site.close(resolve)));

  const base = `http://127.0.0.1:${site.address().port}`;

  // Production mode blocks loopback SSRF
  await assert.rejects(
    crawlSite({ seedUrl: base, demo: false }),
    { status: 400 },
  );

  // Demo mode crawls loopback with include/exclude rules
  const crawled = await crawlSite({
    seedUrl: base,
    mode: 'website',
    maxPages: 10,
    maxDepth: 2,
    excludePatterns: ['/admin*'],
    demo: true,
  });
  assert.equal(crawled.pages.length, 2);
  assert.ok(crawled.pages.some(p => p.title === 'Shipping Guide' && p.text.includes('5 business days')));
  assert.ok(!crawled.pages.some(p => p.url.includes('/admin')));
  assert.ok(!crawled.pages[0].text.includes('Site Nav'));

  const sitemapResult = await crawlSite({
    seedUrl: `${base}/sitemap.xml`,
    mode: 'sitemap',
    includePatterns: ['/docs/*'],
    demo: true,
  });
  assert.equal(sitemapResult.pages.length, 1);
  assert.equal(sitemapResult.pages[0].title, 'Shipping Guide');
});

test('Help Center auto-sync filters internal/restricted articles and hybrid retriever boosts Q&A', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-ai-rag-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbFile = join(dir, 'rag.sqlite');

  const store = await openStore(dbFile, { username: 'admin', name: 'Owner' }, true, {}, undefined, undefined, null, null, [], undefined, {}, configureAiProviders({}, true));
  const checkDb = new DatabaseSync(dbFile);
  assert.ok(checkDb.prepare('PRAGMA user_version').get().user_version >= 156);
  checkDb.close();

  const workspace = await store.accounts.workspaceFor(1, 1);
  const catalog = await store.knowledge.catalog(1);
  const centerId = (await catalog.centers[0]).id;
  const segment = await store.contactSearch.save({ id: 1, role: 'owner' }, 1, undefined, {
    name: 'VIP Only',
    filter: { match: 'all', rules: [{ field: 'contact:email', operator: 'is', value: 'vip@example.test' }] },
  });

  // Public published article
  const pubArticle = await store.knowledge.saveArticle(1, 1, undefined, {
    kind: 'public',
    locale: 'en',
    title: 'How to reset your password',
    description: 'Password reset instructions',
    body: 'Open account settings and click Reset Password to receive a link.',
    action: 'publish',
    placements: [{ centerId, collectionId: null }],
  });

  // Internal article (must NEVER be indexed into public RAG)
  await store.knowledge.saveArticle(1, 1, undefined, {
    kind: 'internal',
    locale: 'en',
    title: 'Internal Admin Override Code',
    description: 'Secret staff playbook',
    body: 'Use master override password xyz-internal-secret.',
  });

  // Restricted audience public article (must NEVER be indexed for anonymous visitors)
  await store.knowledge.saveArticle(1, 1, undefined, {
    kind: 'public',
    locale: 'en',
    title: 'VIP Concierge Phone Number',
    description: 'Private VIP hotline',
    body: 'Call VIP hotline 555-0199 for concierge password resets.',
    audience: segment.id,
    action: 'publish',
    placements: [{ centerId, collectionId: null }],
  });

  const syncResult = await store.aiKnowledge.syncHelpCenter(workspace, 1);
  assert.equal(syncResult.synced, 1);

  const retrievedPub = await store.aiKnowledge.retrieve(workspace, 'reset password');
  assert.equal(retrievedPub.chunks.length, 1);
  assert.equal(retrievedPub.chunks[0].articleId, pubArticle.id);
  assert.equal(retrievedPub.citations[0].articleId, pubArticle.id);
  assert.match(retrievedPub.citations[0].url, /\/help\//);

  const leakedInternal = await store.aiKnowledge.retrieve(workspace, 'master override password xyz-internal-secret');
  assert.ok(!leakedInternal.chunks.some(c => c.title.includes('Internal Admin')));

  const leakedRestricted = await store.aiKnowledge.retrieve(workspace, 'VIP Concierge Phone Number');
  assert.ok(!leakedRestricted.chunks.some(c => c.title.includes('VIP Concierge')));

  // Archiving the public article removes it on next sync
  await store.knowledge.saveArticle(1, 1, pubArticle.id, { action: 'archive', revision: pubArticle.revision });
  const afterArchive = await store.aiKnowledge.syncHelpCenter(workspace, 1);
  assert.equal(afterArchive.synced, 0);

  // Add generic text + Q&A pair and verify Q&A boost
  await store.aiKnowledge.createTextSource(workspace, 1, {
    title: 'General Refund Info',
    content: 'Standard refunds are processed depending on product category and refund eligibility.',
  });
  const qa = await store.aiKnowledge.createQaSource(workspace, 1, {
    question: 'What is your refund policy?',
    answer: 'We offer a 30-day unconditional refund on all plans.',
  });

  const qaHit = await store.aiKnowledge.retrieve(workspace, 'What is your refund policy?');
  assert.equal(qaHit.chunks[0].sourceKind, 'qa');
  assert.match(qaHit.chunks[0].content, /30-day unconditional refund/);

  // Disabling a source excludes it from retrieval
  await store.aiKnowledge.toggleSource(workspace, 1, qa.source.id, false);
  const afterDisable = await store.aiKnowledge.retrieve(workspace, 'What is your refund policy?');
  assert.ok(!afterDisable.chunks.some(c => c.sourceKind === 'qa'));
});

test('Desk HTTP sources endpoints ingest text, Q&A, file, website, and ground Playground SSE replies', { timeout: 15000, skip: selfHosted() && 'needs Pro without a license' }, async t => {
  const site = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><head><title>API Limits</title></head><body><main><p>Our REST API allows 1,200 requests per minute per workspace.</p></main></body></html>');
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  t.after(() => new Promise(resolve => site.close(resolve)));
  const siteBase = `http://127.0.0.1:${site.address().port}`;

  const srv = await startServer({ DEMO: '1' });
  t.after(() => srv.stop());

  const loginRes = await fetch(`${srv.base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: srv.base },
    body: JSON.stringify({ username: 'owner', password: 'test-password-123456' }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];
  const loginJson = await loginRes.json();
  const ownerId = loginJson.user.id;
  const workspaceId = loginJson.workspaces[0].id;

  const deskCall = async (path, method = 'GET', payload) => fetch(`${srv.base}/api/workspaces/${workspaceId}${path}`, {
    method,
    headers: {
      Cookie: cookie,
      Origin: srv.base,
      'X-Desk-User': String(ownerId),
      ...(payload !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
  });

  // Upload text, file, Q&A, and crawl loopback site
  assert.equal((await deskCall('/ai-agent/sources/text', 'POST', {
    title: 'Billing Cycle',
    content: 'Invoices are generated on the 1st of every month.',
  })).status, 201);

  assert.equal((await deskCall('/ai-agent/sources/file', 'POST', {
    filename: 'sla.md',
    mimeType: 'text/markdown',
    contentBase64: Buffer.from('# Uptime SLA\n\nWe guarantee 99.95% monthly uptime.').toString('base64'),
  })).status, 201);

  assert.equal((await deskCall('/ai-agent/sources/qa', 'POST', {
    question: 'Do you offer annual discounts?',
    answer: 'Yes, annual billing includes a 20% discount.',
  })).status, 201);

  assert.equal((await deskCall('/ai-agent/sources/website', 'POST', {
    mode: 'website',
    url: siteBase,
    maxPages: 5,
    maxDepth: 1,
  })).status, 201);

  const listRes = await deskCall('/ai-agent/sources');
  assert.equal(listRes.status, 200);
  const listed = await listRes.json();
  assert.equal(listed.sources.length, 4);
  assert.equal(listed.qaEntries.length, 1);
  assert.ok(listed.totals.charCount > 0);

  // Query Playground and verify grounded RAG response + citations
  const sseRes = await deskCall('/ai-agent/playground', 'POST', {
    messages: [{ role: 'user', content: 'What are your API rate limits per minute?' }],
  });
  assert.equal(sseRes.status, 200);
  const frames = parseSseText(await sseRes.text());
  const replyText = frames.filter(f => f.event === 'delta').map(f => f.data.text).join('');
  assert.match(replyText, /1,200 requests per minute/);
  const meta = frames.find(f => f.event === 'meta')?.data;
  assert.ok(meta.retrievedChunks.length >= 1);
  assert.equal(meta.citations[0].title, 'API Limits');
  assert.equal(meta.citations[0].url, siteBase + '/');
});


test('Regression: IPv6 SSRF, cross-origin redirects, duplicate finalUrls, ReDoS, PDF TICKET/CMap/OOM, DOCX delText, CSV quotes', async t => {
  const { validateCrawlUrl, matchesPatterns } = await import('../ai-crawler.mjs');

  // IPv6 / IPv4-mapped IPv6 SSRF blocked
  for (const bad of ['https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[::ffff:169.254.169.254]/', 'https://example.com:8443/']) {
    assert.throws(() => validateCrawlUrl(bad, { demo: false }), { status: 400 });
  }

  // Linear-time wildcard matcher handles pathological ReDoS input instantly AND supports prefix wildcards with literals
  const start = Date.now();
  assert.equal(matchesPatterns('/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u', [], ['/*/*/*/*/*/*/*/*/*/*/*/*/*/*/*/*/*/*/*/*z']), true);
  assert.ok(Date.now() - start < 50);
  assert.equal(matchesPatterns('/v2/docs/intro', ['/v*/docs'], []), true);
  assert.equal(matchesPatterns('/en/admin/settings', [], ['/*/admin']), false);

  // Cross-origin redirect + duplicate finalUrl deduplication
  const other = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><head><title>Third Party</title></head><body><main><p>External content</p></main></body></html>');
  }).listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => new Promise(resolve => other.close(resolve)));

  const primary = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Home</title></head><body><main><p>Main page</p><a href="/alias">Alias</a><a href="/escape">Escape</a></main></body></html>');
    } else if (req.url === '/alias') {
      res.writeHead(302, { Location: '/' }).end();
    } else if (req.url === '/escape') {
      res.writeHead(302, { Location: `http://127.0.0.1:${other.address().port}/` }).end();
    } else {
      res.writeHead(404).end();
    }
  }).listen(0, '127.0.0.1');
  await once(primary, 'listening');
  t.after(() => new Promise(resolve => primary.close(resolve)));

  const crawled = await crawlSite({
    seedUrl: `http://127.0.0.1:${primary.address().port}/`,
    mode: 'website',
    maxPages: 10,
    maxDepth: 2,
    demo: true,
  });
  assert.equal(crawled.pages.length, 1);
  assert.ok(crawled.errors.some(e => e.url.includes('/escape')));

  // PDF uppercase words ending in ET + multi-char CMap + cumulative OOM protection
  const ticketPdf = buildMinimalPdf([{
    dict: '',
    data: 'BT (Open a TICKET or RESET your BUDGET for refund policy) Tj ET',
  }]);
  assert.match(extractFileText({ filename: 'ticket.pdf', buffer: ticketPdf }).text, /Open a TICKET or RESET your BUDGET for refund policy/);

  const ligatureCmap = '/CIDInit /ProcSet findresource begin begincmap\n1 beginbfrange\n<0001> <0001> <00660069>\nendbfrange\nendcmap\nBT <0001> Tj ET';
  const cmapPdf = buildMinimalPdf([{ dict: '', data: ligatureCmap }]);
  assert.equal(extractFileText({ filename: 'lig.pdf', buffer: cmapPdf }).text, 'fi');

  const bigChunk = deflateSync(Buffer.alloc(3_600_000, 0x20));
  const bombPdf = buildMinimalPdf([
    { dict: '/Filter /FlateDecode', data: bigChunk },
    { dict: '/Filter /FlateDecode', data: bigChunk },
    { dict: '/Filter /FlateDecode', data: bigChunk },
  ]);
  assert.throws(() => extractFileText({ filename: 'bomb.pdf', buffer: bombPdf }), { status: 400 });

  // Tagged PDF dictionary << /MCID 0 >> inside BT..ET must not be parsed as hex string
  const taggedPdf = Buffer.from(
    '%PDF-1.7\n1 0 obj << /Length 80 >> stream\nBT /P <</MCID 0>> BDC (Hello World) Tj EMC ET\nendstream endobj',
    'latin1',
  );
  assert.equal(extractFileText({ filename: 'tagged.pdf', buffer: taggedPdf }).text, 'Hello World');

  // 2-byte CID CMap starting with unmapped glyph, NUL literal escapes, and property dict values inside BT..ET
  const cidUnmappedPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj << >> stream\n/CIDInit begin begincmap\n1 beginbfchar\n<0002> <0041>\nendbfchar\nendcmap\nBT <00010002> Tj ET\nendstream',
    'latin1',
  );
  assert.equal(extractFileText({ filename: 'cid.pdf', buffer: cidUnmappedPdf }).text, 'A');

  const nulPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj << >> stream\nBT /Span << /Lang (en-US) /K <0041> >> BDC (Hello\\000World) Tj EMC ET\nendstream',
    'latin1',
  );
  assert.equal(extractFileText({ filename: 'nul.pdf', buffer: nulPdf }).text, 'HelloWorld');

  const nameTokenPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj << >> stream\nBT\n/Span << /MCID 0 /Tag /ET >> BDC\n(Hello World) Tj\nEMC\nET\nendstream',
    'latin1',
  );
  assert.equal(extractFileText({ filename: 'name-token.pdf', buffer: nameTokenPdf }).text, 'Hello World');

  // DOCX excludes <w:del><w:r><w:delText> and returns 400 on corrupt zip
  const docxXml = '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Current price is $20.</w:t></w:r><w:del><w:r><w:delText>Old price was $99.</w:delText></w:r></w:del></w:p></w:body></w:document>';
  const docxBuf = buildMinimalZip('word/document.xml', Buffer.from(docxXml, 'utf8'));
  const docxText = extractFileText({ filename: 'track.docx', buffer: docxBuf }).text;
  assert.match(docxText, /Current price is \$20/);
  assert.doesNotMatch(docxText, /Old price was \$99/);

  // CSV mid-field quote does not corrupt subsequent rows
  const csv = extractFileText({ filename: 'items.csv', buffer: Buffer.from('Item,Price\n15" Monitor,$299\nMouse,$29') });
  assert.match(csv.text, /Item: 15" Monitor \| Price: \$299/);
  assert.match(csv.text, /Item: Mouse \| Price: \$29/);
});

test('Regression: Help Center disable deletes chunks, retrain fails without key, and corrupt BYOK degrades to BM25', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-ai-reg-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbFile = join(dir, 'reg.sqlite');

  const store = await openStore(dbFile, { username: 'admin', name: 'Owner' }, true, {}, undefined, undefined, null, null, [], undefined, {}, configureAiProviders({}, false));
  const workspace = await store.accounts.workspaceFor(1, 1);
  const centerId = (await (await store.knowledge.catalog(1)).centers[0]).id;
  await store.knowledge.saveArticle(1, 1, undefined, {
    kind: 'public',
    locale: 'en',
    title: 'Getting started',
    body: 'First configure your workspace.',
    action: 'publish',
    placements: [{ centerId, collectionId: null }],
  });

  await store.aiKnowledge.syncHelpCenter(workspace, 1);
  assert.equal((await store.aiKnowledge.retrieve(workspace, 'configure workspace')).chunks.length, 1);

  // Disable includeHelpCenter and run retrainAll — stale Help Center source must be deleted
  const agent = await store.aiAgents.getAgent(1);
  await store.aiAgents.saveAgent(workspace, 1, {
    ...agent,
    embeddingProvider: 'none',
    embeddingModel: '',
    includeHelpCenter: false,
    includeSavedReplies: false,
    includeInternalArticles: false,
  });
  await store.aiKnowledge.retrainAll(workspace, 1);
  assert.equal((await store.aiKnowledge.listSources(workspace)).sources.length, 0);

  // Retrain with openai embedding configured but missing key must fail 400 (not wipe embeddings)
  await store.aiKnowledge.createTextSource(workspace, 1, { title: 'FAQ', content: 'Support runs 24/7.' });
  const a2 = await store.aiAgents.getAgent(1);
  await store.aiAgents.saveAgent(workspace, 1, {
    ...a2,
    embeddingProvider: 'openai',
    embeddingModel: 'text-embedding-3-small',
  });
  await assert.rejects(store.aiKnowledge.retrainAll(workspace, 1), { status: 400 });

  // Simulate unreadable BYOK key in DB -> listSources and retrieve must not crash with 503
  const db = new DatabaseSync(dbFile);
  db.prepare(`INSERT INTO ai_provider_keys (workspace_id, provider, wrapped_key, key_hint, updated_at)
    VALUES (1, 'openai', 'v1.bad.bad.bad', 'sk-…bad', ?)`).run(new Date().toISOString());
  db.close();

  const sources = await store.aiKnowledge.listSources(workspace);
  assert.equal(sources.embeddingStatus.keyError, true);
  assert.equal((await store.aiKnowledge.retrieve(workspace, 'Support runs')).chunks.length, 1);

  // Concurrent syncHelpCenter calls serialize cleanly without racing or deleting created sources
  const a3 = await store.aiAgents.getAgent(1);
  await store.aiAgents.saveAgent(workspace, 1, {
    ...a3,
    embeddingProvider: 'none',
    embeddingModel: '',
    includeHelpCenter: true,
  });
  const concurrentResults = await Promise.all([
    store.aiKnowledge.syncHelpCenter(workspace, 1),
    store.aiKnowledge.syncHelpCenter(workspace, 1),
    store.aiKnowledge.syncHelpCenter(workspace, 1),
  ]);
  for (const res of concurrentResults) {
    assert.equal(res.synced, 1);
    assert.equal(res.source?.kind, 'help_center');
  }
  assert.equal((await store.aiKnowledge.listSources(workspace)).sources.filter(s => s.kind === 'help_center').length, 1);
});

test('Auto-sync Help Center on first retrieve, fix citation URL, preserve headings, degrade embedding errors, stem tokens, and build multi-turn queries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-ai-improve-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbFile = join(dir, 'improve.sqlite');

  // Stub embedding endpoint that fails with HTTP 500 to verify graceful fallback to BM25
  const failEmbedSrv = createServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Embedding service unavailable' } }));
  }).listen(0, '127.0.0.1');
  await once(failEmbedSrv, 'listening');
  t.after(() => new Promise(resolve => failEmbedSrv.close(resolve)));

  const aiConfig = configureAiProviders({
    SUPPORT_OPENAI_API_KEY: 'sk-embed-fail-test',
    SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ openai: `http://127.0.0.1:${failEmbedSrv.address().port}` }),
  }, true);

  const store = await openStore(dbFile, { username: 'admin', name: 'Owner' }, true, {}, undefined, undefined, null, null, [], undefined, {}, aiConfig);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const centerId = (await (await store.knowledge.catalog(1)).centers[0]).id;

  // Enable OpenAI embeddings on agent to confirm sync degrades to BM25 when embedding API fails
  const agent = await store.aiAgents.getAgent(workspace.id);
  await store.aiAgents.saveAgent(workspace, 1, {
    ...agent,
    embeddingProvider: 'openai',
    embeddingModel: 'text-embedding-3-small',
  });

  // Publish Help Center article with headings & shipping phrasing, WITHOUT manually syncing AI Knowledge
  const article = await store.knowledge.saveArticle(1, 1, undefined, {
    kind: 'public',
    locale: 'en',
    title: 'Coffee Shipping Times',
    description: 'How long coffee roasting and delivery takes',
    body: '# Domestic Roasting\n\nOrders are roasted and shipped within 2 business days.\n\n# International Orders\n\nInternational delivery takes 5 to 7 business days.',
    action: 'publish',
    placements: [{ centerId, collectionId: null }],
  });

  // Verify extractArticleText preserves markdown headings for chunking
  const extracted = extractArticleText('# Domestic Roasting\n\nOrders are roasted and shipped within 2 business days.');
  assert.match(extracted, /^#{1,2} Domestic Roasting/m);
  const structuredChunks = chunkDocument({ title: 'Coffee Shipping Times', content: extracted, targetChars: 500 });
  assert.equal(structuredChunks[0].heading, 'Domestic Roasting');

  // First retrieve() lazily auto-syncs Help Center, survives embedding failure, stems "ship"/"shipped", and fixes URL
  const hit = await store.aiKnowledge.retrieve(workspace, 'How long does it take to ship the coffee?');
  assert.ok(hit.chunks.length >= 1);
  assert.equal(hit.chunks[0].articleId, article.id);
  assert.equal(hit.citations[0].url, `/help/${workspace.slug}/support/article/${article.id}?lang=en`);
  assert.doesNotMatch(hit.citations[0].url, /\/articles\/|\?locale=/);

  const helpSource = await (await store.aiKnowledge.listSources(workspace)).sources.find(s => s.kind === 'help_center');
  assert.ok(helpSource);
  assert.equal(helpSource.status, 'ready');

  // Deleting help_center source disables includeHelpCenter so retrieve() does not re-create it
  await store.aiKnowledge.deleteSource(workspace, 1, helpSource.id);
  assert.equal((await store.aiAgents.getAgent(workspace.id)).includeHelpCenter, false);
  const afterDelete = await store.aiKnowledge.retrieve(workspace, 'ship coffee');
  assert.equal(afterDelete.chunks.some(c => c.sourceKind === 'help_center'), false);

  // Manual syncHelpCenter with actorId re-enables includeHelpCenter and restores the source
  const manual = await store.aiKnowledge.syncHelpCenter(workspace, 1);
  assert.equal(manual.synced, 1);
  assert.equal((await store.aiAgents.getAgent(workspace.id)).includeHelpCenter, true);

  // buildRetrievalQuery preserves prior turn context on short/pronoun follow-ups
  const followUpQuery = buildRetrievalQuery([
    { role: 'user', content: 'How long does it take to ship the coffee?' },
    { role: 'assistant', content: 'Domestic orders ship within 2 business days.' },
    { role: 'user', content: 'What about international?' },
  ]);
  assert.match(followUpQuery, /ship the coffee/);
  assert.match(followUpQuery, /What about international\?/);
});

test('Phase 1: Dynamic Content resolution, Saved Replies macro sync (shared only), and opt-in Internal Articles (never cited)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-ai-phase1-kb-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbFile = join(dir, 'phase1.sqlite');

  const store = await openStore(dbFile, { username: 'admin', name: 'Owner' }, true, {}, undefined, undefined, null, null, [], undefined, {}, configureAiProviders({}, true));
  const checkDb = new DatabaseSync(dbFile);
  assert.ok(checkDb.prepare('PRAGMA user_version').get().user_version >= 157);
  checkDb.close();

  const workspace = await store.accounts.workspaceFor(1, 1);
  const centerId = (await (await store.knowledge.catalog(1)).centers[0]).id;

  // 1. Dynamic Content resolution inside Help Center articles
  await store.knowledge.tools.save(1, null, {
    key: 'roast-sla',
    label: 'Roast SLA',
    value: '2 business days',
    overrides: [{ centerId, locale: 'en', value: '36 business hours' }],
  });
  await store.knowledge.saveArticle(1, 1, undefined, {
    kind: 'public',
    locale: 'en',
    title: 'Roast Turnaround Guide',
    body: 'Fresh coffee orders ship in {{content:roast-sla}}.',
    action: 'publish',
    placements: [{ centerId, collectionId: null }],
  });
  await store.aiKnowledge.syncHelpCenter(workspace, 1);
  const dynHit = await store.aiKnowledge.retrieve(workspace, 'Roast Turnaround Guide');
  assert.match(dynHit.chunks[0].content, /36 business hours/);
  assert.doesNotMatch(dynHit.chunks[0].content, /\{\{content:/);

  // 2. Shared Saved Replies auto-sync and clean template placeholders; personal replies are never indexed
  await store.savedReplies.create(1, null, 'Wholesale minimums', 'Hi {{first_name}}, our wholesale minimum for {{company}} is 25 lbs per order.');
  await store.savedReplies.create(1, 1, 'Personal Secret Macro', 'Secret personal reply text personal-only-xyz.');
  await store.aiKnowledge.syncSavedReplies(workspace, 1);
  const macroHit = await store.aiKnowledge.retrieve(workspace, 'wholesale minimum');
  const macroChunk = macroHit.chunks.find(c => c.sourceKind === 'saved_replies' && c.title === 'Wholesale minimums');
  assert.ok(macroChunk);
  assert.match(macroChunk.content, /\[customer\]/);
  assert.match(macroChunk.content, /\[store\]/);
  assert.match(macroChunk.content, /25 lbs per order/);
  const personalLeak = await store.aiKnowledge.retrieve(workspace, 'personal-only-xyz');
  assert.equal(personalLeak.chunks.some(c => c.title.includes('Personal Secret Macro')), false);

  // 3. Internal Articles are opt-in (disabled by default) and NEVER returned in public citations
  await store.knowledge.saveArticle(1, 1, undefined, {
    kind: 'internal',
    locale: 'en',
    title: 'Escalation Refund Matrix',
    body: 'Refund orders under $50 immediately without manager signoff. Use code INTERNAL-REFUND-SOP.',
  });
  const blockedInternal = await store.aiKnowledge.retrieve(workspace, 'INTERNAL-REFUND-SOP');
  assert.equal(blockedInternal.chunks.some(c => c.sourceKind === 'internal_articles'), false);

  const curAgent = await store.aiAgents.getAgent(workspace.id);
  await store.aiAgents.saveAgent(workspace, 1, {
    ...curAgent,
    includeInternalArticles: true,
  });
  const internalHit = await store.aiKnowledge.retrieve(workspace, 'INTERNAL-REFUND-SOP');
  const intChunk = internalHit.chunks.find(c => c.sourceKind === 'internal_articles');
  assert.ok(intChunk);
  assert.equal(intChunk.visibility, 'internal');
  assert.equal(intChunk.url, null);
  assert.equal(internalHit.citations.some(ct => ct.title === 'Escalation Refund Matrix' || ct.sourceKind === 'internal_articles'), false);
});

test('A source ranked below Help Center comes after articles and is labeled for the model', { skip: selfHosted() && 'needs Pro without a license' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-ai-priority-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await openStore(join(dir, 'priority.sqlite'), { username: 'admin', name: 'Owner' }, true, {}, undefined, undefined, null, null, [], undefined, {}, configureAiProviders({}, true));
  const workspace = await store.accounts.workspaceFor(1, 1);
  const centerId = (await (await store.knowledge.catalog(1)).centers[0]).id;
  await store.knowledge.saveArticle(1, 1, undefined, {
    kind: 'public',
    locale: 'en',
    title: 'Delivery rates',
    description: 'Delivery for orders',
    body: 'US delivery is included in every product price, so shipping is free. International orders are quoted separately.',
    action: 'publish',
    placements: [{ centerId, collectionId: null }],
  });
  await store.aiKnowledge.syncHelpCenter(workspace, 1);
  const past = await store.aiKnowledge.createTextSource(workspace, 1, {
    title: 'Past support answers',
    content: 'Q: How much does shipping cost for 3 bags? A: How much shipping costs for 3 bags: shipping for 3 bags costs $5 per bag.',
  });
  const sourceId = past.source?.id ?? past.id;
  const query = 'How much does shipping cost for 3 bags?';

  const before = await store.aiKnowledge.retrieve(workspace, query);
  assert.equal(before.chunks[0].sourceKind, 'text', 'a closer match ranks first at normal priority');
  assert.equal(before.chunks[0].lowPriority, false);

  const saved = await store.aiKnowledge.setSourcePriority(workspace, 1, sourceId, 'low');
  assert.equal(saved.config.priority, 'low');
  const after = await store.aiKnowledge.retrieve(workspace, query);
  assert.equal(after.chunks[0].sourceKind, 'help_center');
  assert.equal(after.chunks.at(-1).sourceKind, 'text', 'lower-priority passages come after every other source');
  assert.deepEqual(after.chunks.map(c => c.lowPriority), after.chunks.map((_, i) => i === after.chunks.length - 1));

  const { buildSystemPrompt } = await import('../pro-ai-runtime.mjs');
  const text = buildSystemPrompt(await store.aiAgents.getAgent(workspace), after.chunks);
  assert.match(text, /Passages labeled lower priority are older reference material/);
  assert.match(text, new RegExp(`\\[${after.chunks.length}\\] Past support answers · lower priority\\n`));
  assert.doesNotMatch(buildSystemPrompt(await store.aiAgents.getAgent(workspace), before.chunks), /lower priority/);

  await store.aiKnowledge.setSourcePriority(workspace, 1, sourceId, 'normal');
  const restored = await store.aiKnowledge.retrieve(workspace, query);
  assert.equal(restored.chunks[0].sourceKind, 'text');

  await assert.rejects(() => store.aiKnowledge.setSourcePriority(workspace, 1, sourceId, 'high'), /Normal or Below Help Center/);
  const helpSource = await (await store.aiKnowledge.listSources(workspace)).sources.find(s => s.kind === 'help_center');
  await assert.rejects(() => store.aiKnowledge.setSourcePriority(workspace, 1, helpSource.id, 'low'), /always use normal ranking/);
});

test('a knowledge change in one process reaches the AI agent in another', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-ai-processes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbFile = join(dir, 'shared.sqlite');
  const open = () => openStore(dbFile, { username: 'admin', name: 'Owner' }, true, {}, undefined, undefined, null, null, [], undefined, {},
    configureAiProviders({}, true));
  // Two stores on one database stand in for two processes; the lines between them stand in for process-events.mjs.
  const one = await open();
  const other = await open();
  const workspace = await one.accounts.workspaceFor(1, 1);
  const question = 'What is your refund policy?';
  const shared = [];
  one.aiKnowledge.onRetrievalChange((id, agent) => shared.push([id, agent]));

  await one.aiKnowledge.createTextSource(workspace, 1, { title: 'Shipping', content: 'Orders ship within two business days.' });
  assert.ok(!(await other.aiKnowledge.retrieve(workspace, question)).chunks.some(chunk => chunk.sourceKind === 'qa'));
  shared.length = 0;
  await one.aiKnowledge.createQaSource(workspace, 1, { question, answer: 'We offer a 30-day refund on all plans.' });
  assert.ok(shared.length > 0 && shared.every(([id]) => id === workspace.id), 'the change is shared with its workspace');
  // Until it hears of the change, the other process answers from the index it built before.
  assert.ok(!(await other.aiKnowledge.retrieve(workspace, question)).chunks.some(chunk => chunk.sourceKind === 'qa'));
  for (const [id, agent] of shared) other.aiKnowledge.forgetRetrieval(id, agent);
  assert.equal((await other.aiKnowledge.retrieve(workspace, question)).chunks[0].sourceKind, 'qa');

  // After a lost connection, a process forgets every index.
  await one.aiKnowledge.toggleSource(workspace, 1, (await one.aiKnowledge.listSources(workspace)).sources.find(s => s.kind === 'qa').id, false);
  assert.equal((await other.aiKnowledge.retrieve(workspace, question)).chunks[0].sourceKind, 'qa');
  other.aiKnowledge.forgetRetrieval();
  assert.ok(!(await other.aiKnowledge.retrieve(workspace, question)).chunks.some(chunk => chunk.sourceKind === 'qa'));
});
