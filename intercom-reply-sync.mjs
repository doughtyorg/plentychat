import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// After a move from Intercom, customers still answer emails Intercom sent, and Intercom's reply addresses
// (…@…intercom-mail.com) deliver those answers to Intercom. While the reply sync is on, PlentyChat reads every
// Intercom conversation that changed since its last check and brings the new messages into the matching
// conversation (intercom-import.mjs syncReplies). A customer reply nobody has answered reopens the conversation
// and alerts the team like any other customer message. It works as long as the Intercom workspace and token do.

export const REPLY_SYNC_INTERVAL_MS = 120_000;
// The furthest back a first check may start. Intercom conversations changed earlier belong to a catch-up import.
const MAX_LOOKBACK_SECONDS = 30 * 86_400;
// Conversations that failed are read again by ID on every check; at most this many are kept.
const MAX_RETRIES = 50;
const regions = new Set(['us', 'eu', 'au']);

export function migrateIntercomReplySync(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intercom_reply_sync (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      actor_id INTEGER NOT NULL REFERENCES users(id),
      region TEXT NOT NULL,
      source_key TEXT NOT NULL,
      source_label TEXT NOT NULL,
      token TEXT NOT NULL,
      next_start INTEGER NOT NULL,
      enabled_at TEXT NOT NULL,
      last_run_at TEXT,
      last_success_at TEXT,
      last_error TEXT,
      replies INTEGER NOT NULL DEFAULT 0,
      messages INTEGER NOT NULL DEFAULT 0,
      last_reply_at TEXT
    );
    CREATE TABLE IF NOT EXISTS intercom_reply_sync_retries (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      first_failed_at TEXT NOT NULL,
      last_failed_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (workspace_id, conversation_id)
    );
  `);
}

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ intercomImport: Awaited<ReturnType<typeof import('./intercom-import.mjs').openIntercomImport>>, accounts: ReturnType<typeof import('./accounts.mjs').openAccounts>, audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'], arrived: (...args: any[]) => Promise<any>, onChange: (...args: any[]) => Promise<any> }} options2
 */
export function openIntercomReplySync(db, transaction, {
  intercomImport, accounts, secretKey, audit = () => {}, arrived, onChange = () => {}, log = console,
  now = () => Date.now(), mailbox = () => null,
}) {
  const read = db.prepare(`SELECT workspace_id AS workspaceId, actor_id AS actorId, region, source_key AS sourceKey,
    source_label AS sourceLabel, token, next_start AS nextStart, enabled_at AS enabledAt, last_run_at AS lastRunAt,
    last_success_at AS lastSuccessAt, last_error AS lastError, replies, messages, last_reply_at AS lastReplyAt
    FROM intercom_reply_sync WHERE workspace_id = ?`);
  const enabledWorkspaces = db.prepare('SELECT workspace_id AS workspaceId, last_run_at AS lastRunAt FROM intercom_reply_sync');
  const save = db.prepare(`INSERT INTO intercom_reply_sync
    (workspace_id, actor_id, region, source_key, source_label, token, next_start, enabled_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET actor_id = excluded.actor_id, region = excluded.region,
      source_key = excluded.source_key, source_label = excluded.source_label, token = excluded.token,
      next_start = excluded.next_start, enabled_at = excluded.enabled_at, last_error = NULL`);
  const remove = db.prepare('DELETE FROM intercom_reply_sync WHERE workspace_id = ?');
  const removeRetries = db.prepare('DELETE FROM intercom_reply_sync_retries WHERE workspace_id = ?');
  const ran = db.prepare(`UPDATE intercom_reply_sync SET last_run_at = ?, last_error = ? WHERE workspace_id = ?`);
  const succeeded = db.prepare(`UPDATE intercom_reply_sync SET last_run_at = ?, last_success_at = ?, last_error = NULL,
    next_start = max(next_start, ?), replies = replies + ?, messages = messages + ?,
    last_reply_at = CASE WHEN ? > 0 THEN ? ELSE last_reply_at END
    WHERE workspace_id = ? AND token = ?`);
  const retries = db.prepare(`SELECT conversation_id AS id, reason, first_failed_at AS firstFailedAt,
    last_failed_at AS lastFailedAt, attempts FROM intercom_reply_sync_retries WHERE workspace_id = ?
    ORDER BY first_failed_at, conversation_id LIMIT ${MAX_RETRIES}`);
  const failedAgain = db.prepare(`INSERT INTO intercom_reply_sync_retries
    (workspace_id, conversation_id, reason, first_failed_at, last_failed_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, conversation_id) DO UPDATE SET reason = excluded.reason,
      last_failed_at = excluded.last_failed_at, attempts = attempts + 1`);
  const resolved = db.prepare('DELETE FROM intercom_reply_sync_retries WHERE workspace_id = ? AND conversation_id = ?');
  const trimRetries = db.prepare(`DELETE FROM intercom_reply_sync_retries WHERE workspace_id = ? AND conversation_id NOT IN (
    SELECT conversation_id FROM intercom_reply_sync_retries WHERE workspace_id = ?
    ORDER BY last_failed_at DESC, conversation_id LIMIT ${MAX_RETRIES})`);

  const running = new Map();
  // The last switch of Intercom email conversations to email, per workspace, while this server runs.
  const emailSwitches = new Map();
  const switchControllers = new Map();
  // Intercom conversation ID -> the updated_at already brought in, per workspace. Each check reads the last hour
  // again (Intercom's search trails its updates), and this keeps it from reading unchanged conversations again.
  const seen = new Map();

  const aad = workspaceId => Buffer.from(`bettercom-intercom-reply-sync-v1:${workspaceId}`);
  const requireKey = () => {
    if (!secretKey) fail(409, 'Set SUPPORT_AI_SECRET_KEY on the server before turning this on: PlentyChat keeps the Intercom token encrypted with it.');
  };
  function seal(token, workspaceId) {
    requireKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secretKey, iv);
    cipher.setAAD(aad(workspaceId));
    const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
  }
  function unseal(sealed, workspaceId) {
    const parts = String(sealed).split('.');
    if (!secretKey || parts.length !== 4 || parts[0] !== 'v1') return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(parts[1], 'base64url'));
      decipher.setAAD(aad(workspaceId));
      decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  async function status(workspaceId) {
    const row = await read.get(workspaceId);
    if (!row) return { enabled: false, available: Boolean(secretKey) };
    return {
      enabled: true,
      available: Boolean(secretKey),
      running: running.has(workspaceId),
      region: row.region,
      source: row.sourceLabel,
      enabledAt: row.enabledAt,
      lastRunAt: row.lastRunAt,
      lastSuccessAt: row.lastSuccessAt,
      lastError: row.lastError,
      replies: row.replies,
      messages: row.messages,
      lastReplyAt: row.lastReplyAt,
      intervalMinutes: REPLY_SYNC_INTERVAL_MS / 60_000,
      failed: (await retries.all(workspaceId)).map(({ id, reason, firstFailedAt, attempts }) => ({ id, reason, firstFailedAt, attempts })),
      emailSwitch: emailSwitches.get(workspaceId) ?? null,
    };
  }

  // Switches imported conversations that started as an email in Intercom to email conversations (intercom-import.mjs
  // switchEmailConversations), with the saved token. Runs in the background; its progress and result are in the status.
  async function switchEmailConversations(workspace, actorId, { dryRun = false } = {}) {
    const row = await read.get(workspace.id);
    if (!row) fail(409, 'Turn on bringing in replies first: the switch uses its Intercom token.');
    if (emailSwitches.get(workspace.id)?.running) return status(workspace.id);
    const token = unseal(row.token, workspace.id);
    if (!token) fail(503, 'The saved Intercom token can’t be read with this server’s SUPPORT_AI_SECRET_KEY. Turn this off and on again.');
    const address = await mailbox(workspace.id);
    if (!address) fail(409, 'Set up the email address your team replies from in Email setup first.');
    const state = { running: true, dryRun: Boolean(dryRun), startedAt: new Date(now()).toISOString(), total: null, checked: 0, switched: 0 };
    const controller = new AbortController();
    emailSwitches.set(workspace.id, state);
    switchControllers.set(workspace.id, controller);
    (async () => {
      try {
        const result = await intercomImport.switchEmailConversations(workspace, {
          token, region: row.region, sourceKey: row.sourceKey, mailbox: address, dryRun: state.dryRun, signal: controller.signal,
          onProgress: progress => Object.assign(state, progress),
        });
        Object.assign(state, result);
        log.log?.(`Intercom email conversations for workspace ${workspace.id}${state.dryRun ? ' (dry run)' : ''}: ` +
          `${result.checked} checked, ${result.switched} ${state.dryRun ? 'to switch' : 'switched'} to email, ` +
          `${result.alreadyEmail} already email, ${result.notImported} not imported, ${result.otherChannel} on another channel, ` +
          `${result.noEmail} without a usable email address, ${result.inMessenger} continued in the Messenger, ` +
          `${result.unseenReplies} with a chat reply the customer hasn’t seen` +
          `${result.incomplete ? `; Intercom listed only ${result.checked} of ${result.total}` : ''}.`);
      } catch (error) {
        state.error = controller.signal.aborted ? 'Stopped when bringing in replies was turned off or its token changed.'
          : error.status === 401 ? 'Intercom rejected the access token. Turn this off and on again with a new token.'
          : (error.message || 'The switch failed.');
        log.error?.(`Switching Intercom email conversations for workspace ${workspace.id} failed: ${state.error}`);
      } finally {
        state.running = false;
        state.finishedAt = new Date(now()).toISOString();
        if (switchControllers.get(workspace.id) === controller) switchControllers.delete(workspace.id);
        // Pages switched before a failure stay switched.
        if (!state.dryRun && state.switched) {
          try {
            await audit(workspace.id, actorId, 'Switched Intercom email conversations to email', row.sourceLabel,
              `${state.switched} conversations${state.error ? ' before the switch stopped' : ''}, replies from ${address}`);
            await onChange(workspace.id);
          } catch (error) {
            log.error?.(`Recording the switch of Intercom email conversations for workspace ${workspace.id} failed: ${error.message}`);
          }
        }
      }
    })();
    return status(workspace.id);
  }

  async function enable(workspace, actorId, input) {
    const token = typeof input?.token === 'string' ? input.token.trim() : '';
    const region = input?.region ?? 'us';
    const since = input?.since;
    const current = Math.floor(now() / 1000);
    if (!token || token.length > 512) fail(400, 'Paste your Intercom access token.');
    if (!regions.has(region)) fail(400, 'Choose your Intercom region.');
    if (!Number.isSafeInteger(since) || since >= current || since < current - MAX_LOOKBACK_SECONDS) {
      fail(400, 'Choose a start time in the last 30 days.');
    }
    requireKey();
    const { sourceKey, sourceLabel } = await intercomImport.replySyncSource(workspace.id, { token, region });
    if ((await accounts.workspaceFor(workspace.id, actorId))?.role !== 'owner') fail(403, 'Only a workspace owner can turn this on.');
    await transaction(async () => {
      await save.run(workspace.id, actorId, region, sourceKey, sourceLabel, seal(token, workspace.id), since, new Date(now()).toISOString());
      await removeRetries.run(workspace.id);
      await audit(workspace.id, actorId, 'Turned on Intercom reply sync', sourceLabel, `${region.toUpperCase()}, from ${new Date(since * 1000).toISOString()}`);
    });
    seen.delete(workspace.id);
    // A switch still running with the previous token stops; it can be run again with this one.
    switchControllers.get(workspace.id)?.abort();
    // A check still running with the previous token is stopped; the first check with this one starts after it.
    const previous = running.get(workspace.id);
    previous?.controller.abort();
    if (previous) previous.promise.then(() => run(workspace.id)).catch(() => {});
    else run(workspace.id).catch(() => {});
    return status(workspace.id);
  }

  async function disable(workspaceId, actorId) {
    const row = await read.get(workspaceId);
    if (!row) return status(workspaceId);
    running.get(workspaceId)?.controller.abort();
    switchControllers.get(workspaceId)?.abort();
    await transaction(async () => {
      await remove.run(workspaceId);
      await removeRetries.run(workspaceId);
      await audit(workspaceId, actorId, 'Turned off Intercom reply sync', row.sourceLabel, 'Intercom token deleted');
    });
    seen.delete(workspaceId);
    return status(workspaceId);
  }

  // One check: brings in what changed since the last one. Never throws: a failure is kept as the status's lastError.
  async function run(workspaceId) {
    if (running.has(workspaceId)) return running.get(workspaceId).promise;
    const row = await read.get(workspaceId);
    if (!row) return null;
    // Registered before the check starts: a check that fails before its first await finishes synchronously.
    const entry = { controller: new AbortController(), promise: null };
    const { controller } = entry;
    running.set(workspaceId, entry);
    entry.promise = (async () => {
      const startedAt = new Date(now()).toISOString();
      try {
        const workspace = await accounts.workspaceFor(workspaceId, row.actorId);
        if (workspace?.role !== 'owner') {
          fail(403, 'The owner who turned this on can no longer manage this workspace. Turn it off and on again.');
        }
        const token = unseal(row.token, workspaceId);
        if (!token) fail(503, 'The saved Intercom token can’t be read with this server’s SUPPORT_AI_SECRET_KEY. Turn this off and on again.');
        const known = seen.get(workspaceId) ?? new Map();
        seen.set(workspaceId, known);
        const result = await intercomImport.syncReplies(workspace, row.actorId, {
          token, region: row.region, sourceKey: row.sourceKey, from: row.nextStart,
          retry: (await retries.all(workspaceId)).map(retry => retry.id), seen: known, signal: controller.signal,
          onReply: (thread, message, body, at) => arrived(workspaceId, thread, message, body, at),
        });
        if (result.skipped) return result;
        const finishedAt = new Date(now()).toISOString();
        const changed = await transaction(async () => {
          // A token replaced or removed during the check keeps its own state.
          const kept = (await succeeded.run(finishedAt, finishedAt, result.nextStart, result.replies, result.messages,
            result.replies, finishedAt, workspaceId, row.token)).changes;
          if (!kept) return false;
          for (const id of [...result.succeeded, ...result.gone]) await resolved.run(workspaceId, id);
          for (const { id, reason } of result.failed) await failedAgain.run(workspaceId, id, reason.slice(0, 300), finishedAt, finishedAt);
          await trimRetries.run(workspaceId, workspaceId);
          return true;
        });
        // Conversations last changed before the next window can't come back from its search.
        for (const [id, updatedAt] of known) if (updatedAt < result.nextStart) known.delete(id);
        if (changed && (result.messages || result.failed.length)) {
          log.log?.(`Intercom reply sync for workspace ${workspaceId}: ${result.replies} new customer replies in ` +
            `${result.conversationsWithReplies} conversations, ${result.messages} messages added, ` +
            `${result.conversationsCreated} new conversations, ${result.failed.length} conversations failed.`);
        }
        if (changed && result.messages) await onChange(workspaceId);
        return result;
      } catch (error) {
        if (controller.signal.aborted) return null;
        const message = error.status === 401 ? 'Intercom rejected the access token. Turn this off and on again with a new token.'
          : (error.message || 'The check failed.');
        if ((await read.get(workspaceId))?.token === row.token) await ran.run(startedAt, message.slice(0, 500), workspaceId);
        log.error?.(`Intercom reply sync for workspace ${workspaceId} failed: ${message}`);
        return null;
      } finally {
        if (running.get(workspaceId) === entry) running.delete(workspaceId);
      }
    })();
    return entry.promise;
  }

  // Starts the checks that are due. The server calls it every few seconds; each workspace is checked every two minutes.
  async function runDue() {
    const current = now();
    for (const { workspaceId, lastRunAt } of (await enabledWorkspaces.all())) {
      if (running.has(workspaceId)) continue;
      if (lastRunAt && current - Date.parse(lastRunAt) < REPLY_SYNC_INTERVAL_MS) continue;
      run(workspaceId).catch(() => {});
    }
  }

  return {
    status,
    enable,
    disable,
    switchEmailConversations,
    run,
    runDue,
    // Waits for the checks in progress (tests and shutdown).
    idle: () => Promise.all([...running.values()].map(entry => entry.promise)),
    // Waits for a switch of email conversations to finish (tests).
    async switched(workspaceId) {
      while (emailSwitches.get(workspaceId)?.running) await new Promise(resolve => setTimeout(resolve, 10));
      return emailSwitches.get(workspaceId) ?? null;
    },
  };
}
