import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

async function start(t, extra = {}) {
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:',
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    }
  });
  return new Promise((resolve, reject) => {
    let stderr = '';
    app.stderr.on('data', data => { stderr += data; });
    app.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    app.once('error', reject);
    app.once('exit', () => reject(new Error(stderr)));
  });
}

// Every import in a script, as esbuild's parser sees it, so strings and comments that mention "import" don't count.
async function importsOf(source) {
  const imports = [];
  await build({
    stdin: { contents: source, loader: 'js' }, bundle: true, write: false, format: 'esm', logLevel: 'silent',
    plugins: [{ name: 'record-imports', setup(bundler) {
      bundler.onResolve({ filter: /.*/ }, args => {
        imports.push({ path: args.path, kind: args.kind });
        return { path: args.path, external: true };
      });
    } }],
  });
  return imports;
}

const rawDesk = () => readFile(fileURLToPath(new URL('../public/desk.js', import.meta.url)), 'utf8');

test('production serves the desk as one bundle that loads the article editor lazily', { timeout: 30_000 }, async t => {
  const base = await start(t, { NODE_ENV: 'production' });
  const response = await fetch(base + '/desk.js');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^text\/javascript/);
  const bundle = await response.text();

  const imports = await importsOf(bundle);
  assert.deepEqual(imports.filter(item => item.kind !== 'dynamic-import'), [], 'no static imports left in /desk.js');
  assert.deepEqual(imports, [{ path: './article-editor.js', kind: 'dynamic-import' }]);
  assert.doesNotMatch(bundle, /ProseMirror|@tiptap/, 'tiptap stays out of the desk bundle');

  // The plain desk.js has dozens of static imports; the bundle replaces all of them.
  const plain = await importsOf(await rawDesk());
  assert.ok(plain.filter(item => item.kind === 'import-statement').length > 50);

  // The lazy import resolves against /desk.js, so the editor must still be served on its own.
  const editor = await fetch(base + '/article-editor.js');
  assert.equal(editor.status, 200);
  assert.ok((await editor.text()).length > 100_000, 'the article editor is its own bundle');
});

test('development serves desk.js as plain modules', { timeout: 15_000 }, async t => {
  const base = await start(t);
  assert.equal(await (await fetch(base + '/desk.js')).text(), await rawDesk());
});

test('production falls back to plain modules when the bundle cannot be built', { timeout: 15_000 }, async t => {
  // An existing file that isn't an esbuild binary makes every build fail, like a Linux release rehearsed on a Mac.
  const notEsbuild = fileURLToPath(new URL('../package.json', import.meta.url));
  const base = await start(t, { NODE_ENV: 'production', ESBUILD_BINARY_PATH: notEsbuild });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(base + '/desk.js');
    assert.equal(response.status, 200);
    assert.equal(await response.text(), await rawDesk());
  }
  assert.equal((await fetch(base + '/api/session')).status, 200, 'the server keeps running');
});

test('production serves the bundles a release carries without running esbuild', { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-bundles-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../scripts/build-bundles.mjs', import.meta.url)), directory]);
  // A broken esbuild: any bundle the server built itself would fail (or fall back to plain modules).
  const notEsbuild = fileURLToPath(new URL('../package.json', import.meta.url));
  const base = await start(t, { NODE_ENV: 'production', ESBUILD_BINARY_PATH: notEsbuild, SUPPORT_BUNDLES: directory });
  for (const name of ['desk.js', 'embed.js', 'article-editor.js']) {
    const response = await fetch(base + '/' + name);
    assert.equal(response.status, 200, name);
    assert.equal(await response.text(), await readFile(join(directory, name), 'utf8'), name);
  }
  const desk = await readFile(join(directory, 'desk.js'), 'utf8');
  assert.deepEqual(await importsOf(desk), [{ path: './article-editor.js', kind: 'dynamic-import' }]);
});
