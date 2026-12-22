import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

async function workspaceStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bettercom-companies-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'desk.db');
  return { file, store: await openStore(file, { username: 'owner', name: 'Owner' }, false, {}) };
}

test('The company directory lists saved companies and names contacts carry, with people counts, in name order', async t => {
  const { store } = await workspaceStore(t);
  /** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>['companies']} companies */
  const contact = (name, company, companies) => store.contacts.createContact(1, {
    name, email: name.toLowerCase() + '@companies.test', store: company, metadata: companies ? { companies } : {},
  });
  await store.companies.save(1, { name: 'Zebra Roasters', plan: 'Pro' });
  await store.companies.save(1, { name: 'bean & leaf', plan: 'Starter' });
  await contact('Ada', 'Bean & Leaf', ['Bean & Leaf', 'Corner Café']);
  await contact('Bo', 'BEAN & LEAF');
  await contact('Cy', null, ['corner café', 'Alpha Mart']);

  const rows = (await store.companies.directory(1)).map(({ key, name, people, plan }) => ({ key, name, people, plan }));
  assert.deepEqual(rows, [
    { key: 'alpha mart', name: 'Alpha Mart', people: 1, plan: null },
    { key: 'bean & leaf', name: 'bean & leaf', people: 2, plan: 'Starter' },
    { key: 'corner café', name: 'Corner Café', people: 2, plan: null },
    { key: 'zebra roasters', name: 'Zebra Roasters', people: 0, plan: 'Pro' },
  ]);
  const saved = await store.companies.read(1, 'Bean & Leaf');
  assert.equal(saved.name, 'bean & leaf');
  assert.equal(saved.people, 2);
  assert.equal(saved.revision, 1);
  assert.deepEqual((await saved.contacts).map(person => person.name), ['Ada', 'Bo']);
  const linked = await store.companies.read(1, 'CORNER CAFÉ');
  assert.deepEqual([linked.key, linked.people, linked.revision], ['corner café', 2, null]);
  assert.deepEqual(await (await store.companies.read(1, 'Zebra Roasters')).contacts, []);
  await assert.rejects(() => store.companies.read(1, 'Nobody Inc'), /Company not found/);
});

// With 50,000 companies the directory used to compare every saved company with every name contacts carry. That
// took minutes and blocked the server for everyone. Building it now sorts each list once.
test('The company directory stays fast with tens of thousands of companies', async t => {
  const { file, store } = await workspaceStore(t);
  const total = 20_000;
  const db = new DatabaseSync(file);
  const now = new Date().toISOString();
  db.exec('BEGIN');
  const company = db.prepare(`INSERT INTO contact_companies (workspace_id, company_key, name, created_at, updated_at)
    VALUES (1, ?, ?, ?, ?)`);
  const person = db.prepare(`INSERT INTO contacts (workspace_id, name, email, store, created_at, profile_data)
    VALUES (1, ?, ?, ?, ?, ?)`);
  for (let i = 0; i < total; i++) {
    const name = 'Store ' + i;
    company.run(name.toLowerCase(), name, now, now);
    person.run('Owner ' + i, `owner${i}@scale.test`, name, now, JSON.stringify({ companies: [name, 'Unsaved ' + (i % 500)] }));
  }
  db.exec('COMMIT');
  db.close();

  const started = performance.now();
  const rows = await store.companies.directory(1);
  const elapsed = performance.now() - started;
  assert.equal(rows.length, total + 500);
  assert.equal(rows.find(row => row.key === 'store 123').people, 1);
  assert.equal(rows.find(row => row.key === 'unsaved 7').people, total / 500);
  assert.ok(elapsed < 5_000, `Listing ${total} companies took ${Math.round(elapsed)}ms`);
});
