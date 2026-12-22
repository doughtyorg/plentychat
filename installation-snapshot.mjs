import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from './schema.mjs';
import { rehearsalDatabaseId } from './deployment-location.mjs';

const requiredTables = ['workspaces', 'users', 'memberships', 'contacts', 'conversations', 'messages', 'sessions'];
const sidecars = ['-wal', '-shm', '-journal'];
let latest;

function supportedVersion() {
  if (latest !== undefined) return latest;
  const scratch = new DatabaseSync(':memory:');
  try {
    migrate(scratch, { username: 'snapshot-compatibility' });
    latest = scratch.prepare('PRAGMA user_version').get().user_version;
    return latest;
  } finally { scratch.close(); }
}

async function stat(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function inputFile(name, standalone) {
  if (!name || name === ':memory:') throw new Error('Choose an existing Bettercom database file.');
  const source = await realpath(resolve(name));
  if (!(await stat(source))?.isFile()) throw new Error('Choose a regular Bettercom database file.');
  if (standalone && (await Promise.all(sidecars.map(suffix => stat(source + suffix)))).some(Boolean))
    throw new Error('Use a standalone snapshot with no SQLite sidecars.');
  return source;
}

function validate(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
  if (!version || !requiredTables.every(table => tables.has(table))) throw new Error('This is not a supported Bettercom installation database.');
  if (version > supportedVersion()) throw new Error('This snapshot was made with a newer Bettercom database schema.');
  if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get())
    throw new Error('This database failed SQLite integrity or foreign key validation.');
  return { schemaVersion: version, workspaces: db.prepare('SELECT COUNT(*) AS total FROM workspaces').get().total };
}

async function checksum(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function compare(actual, expected) {
  if (expected !== undefined && (typeof expected !== 'string' || !/^[a-f0-9]{64}$/i.test(expected) || actual !== expected.toLowerCase()))
    throw new Error('The snapshot does not match its expected SHA-256 checksum.');
}

export async function verifySnapshot(name, expected) {
  const path = await inputFile(name, true);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const info = validate(db);
    const sha256 = await checksum(path);
    compare(sha256, expected);
    return { ...info, sha256 };
  } finally { db.close(); }
}

async function freshOutput(name) {
  if (!name || name === ':memory:') throw new Error('Choose a fresh path for the output database.');
  const absolute = resolve(name);
  const directory = await realpath(dirname(absolute));
  const target = join(directory, basename(absolute));
  if ((await Promise.all(['', ...sidecars].map(suffix => stat(target + suffix)))).some(Boolean))
    throw new Error('Choose a fresh output path without an existing database or SQLite sidecars.');
  return target;
}

/**
 * @param {(...args: any[]) => Promise<any>} write
 */
async function stagedOutput(name, write) {
  const target = await freshOutput(name);
  const directory = await mkdtemp(join(dirname(target), '.bettercom-snapshot-'));
  const staged = join(directory, 'database.sqlite');
  try {
    await chmod(directory, 0o700);
    const info = await write(staged);
    await chmod(staged, 0o600);
    const file = await open(staged, 'r');
    try { await file.sync(); } finally { await file.close(); }
    await freshOutput(target);
    try { await link(staged, target); }
    catch (error) {
      if (error.code === 'EEXIST') throw new Error('The destination already exists. Choose a new output path.');
      throw error;
    }
    return info;
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function backupInstallation(sourceName, output) {
  const source = await inputFile(sourceName, false);
  return await stagedOutput(output, async staged => {
    const db = new DatabaseSync(source, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL');
      db.prepare('VACUUM INTO ?').run(staged);
    } finally { db.close(); }
    return await verifySnapshot(staged);
  });
}

export async function restoreRehearsal(sourceName, output, expected) {
  const source = await inputFile(sourceName, true);
  return await stagedOutput(output, async staged => {
    await copyFile(source, staged, constants.COPYFILE_EXCL);
    const snapshot = await verifySnapshot(staged, expected);
    // A rehearsal keeps application records and requires a new interactive sign-in.
    const copy = new DatabaseSync(staged);
    try {
      copy.exec(`PRAGMA foreign_keys = ON; BEGIN IMMEDIATE;
        DELETE FROM sessions;
        PRAGMA application_id = ${rehearsalDatabaseId};
        COMMIT;`);
    } finally { copy.close(); }
    return { ...(await verifySnapshot(staged)), sourceSha256: snapshot.sha256, rehearsal: true };
  });
}

const usage = 'Usage: node installation-snapshot.mjs backup SOURCE_DB SNAPSHOT | verify SNAPSHOT [SHA256] | rehearse SNAPSHOT NEW_DB [SHA256]';

async function main([command, first, second, third, ...remaining]) {
  if (remaining.length || !first) throw new Error(usage);
  if (command === 'backup' && second && !third) return await backupInstallation(first, second);
  if (command === 'verify' && !third) return await verifySnapshot(first, second);
  if (command === 'rehearse' && second) return await restoreRehearsal(first, second, third);
  throw new Error(usage);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await main(process.argv.slice(2)))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
