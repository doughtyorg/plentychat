import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export const rehearsalDatabaseId = 0x42435248;

export function deploymentLocation(source, rehearsal) {
  const region = source?.trim() || null;
  if (region && (region.length > 90 || !/^[\p{L}\p{N}][\p{L}\p{N} .(),/_-]*$/u.test(region)))
    throw new Error('SUPPORT_DEPLOYMENT_REGION must be a location label of up to 90 characters.');
  return { region, provenance: region ? 'operator' : 'unspecified', rehearsal: Boolean(rehearsal) };
}

export function requireDatabaseMode(path, rehearsal) {
  let marked = false;
  if (path !== ':memory:' && existsSync(path)) {
    const db = new DatabaseSync(path, { readOnly: true });
    try { marked = db.prepare('PRAGMA application_id').get().application_id === rehearsalDatabaseId; }
    finally { db.close(); }
  }
  if (rehearsal && !marked) throw new Error('Rehearsal mode requires a database made by the installation snapshot rehearsal command.');
  if (!rehearsal && marked) throw new Error('This is a rehearsal database. Start Bettercom with --rehearsal.');
}

export function validateRehearsal(env, demo) {
  const allowed = new Set(['SUPPORT_DB', 'SUPPORT_USER', 'SUPPORT_AGENT_NAME', 'SUPPORT_WORKSPACE_NAME', 'SUPPORT_SERVICE_NAME',
    'SUPPORT_PASSWORD', 'SUPPORT_TOTP_KEY', 'SUPPORT_DEPLOYMENT_REGION']);
  const unexpected = Object.keys(env).some(key => /^(SUPPORT_|WIDGET_)/.test(key) && !allowed.has(key) && env[key]?.trim());
  if (demo || !env.SUPPORT_DB || !env.SUPPORT_PASSWORD || (env.HOST || '127.0.0.1') !== '127.0.0.1' || unexpected)
    throw new Error('Rehearsal requires a distinct database, password, localhost binding, and an environment without integration settings.');
}
