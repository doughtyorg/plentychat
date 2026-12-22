import { createHash } from 'node:crypto';
import { setImmediate as yieldToServer } from 'node:timers/promises';
import { eventName } from './events.mjs';

export const mixpanelEventRepairType = 'bettercom.mixpanel_time_repair';
export const historicalEventBundleType = 'bettercom.historical_event_batch';
const hashPattern = /^[a-f0-9]{64}$/;
const timestampOffsets = new Set([7 * 3600, 8 * 3600]);
const maximumTimestamp = 253402300799;
const batchSize = 500;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function integer(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function timestamp(value) {
  return integer(value) && value <= maximumTimestamp;
}

export function validateMixpanelEventRepair(bundle) {
  if (bundle?.type !== mixpanelEventRepairType || !timestamp(bundle.cutoff) ||
      !Array.isArray(bundle.events) || !bundle.events.length || bundle.events.length > 20_000) {
    fail(400, 'Provide a Mixpanel timestamp repair with a cutoff and up to 20,000 events.');
  }
  const ids = new Set();
  let previousTime = Infinity;
  for (const row of bundle.events) {
    if (!row || !integer(row.id) || ids.has(row.id) || !integer(row.contact_id) ||
        !timestamp(row.old_at) || !timestamp(row.corrected_at) || row.old_at > previousTime ||
        row.old_at >= bundle.cutoff || !timestampOffsets.has(row.corrected_at - row.old_at) ||
        row.name !== eventName(row.name) || !hashPattern.test(row.metadata_sha256 ?? '')) {
      fail(400, 'The Mixpanel repair contains an invalid or out-of-order event.');
    }
    const outside = row.corrected_at >= bundle.cutoff;
    if (outside ? row.action !== 'discard_outside_window' : !['retime', 'discard_duplicate'].includes(row.action)) {
      fail(400, 'The Mixpanel repair action does not match the event cutoff.');
    }
    if (row.action === 'discard_duplicate' && (!integer(row.existing_id) || row.existing_id === row.id ||
        row.existing_metadata_sha256 !== row.metadata_sha256)) {
      fail(400, 'A duplicate repair requires a distinct canonical event and matching metadata.');
    }
    ids.add(row.id);
    previousTime = row.old_at;
  }
  return bundle.events;
}

function hash(metadata) {
  return createHash('sha256').update(metadata).digest('hex');
}

function matches(stored, row, occurredAt, fingerprint) {
  return stored?.contactId === row.contact_id && stored.name === row.name && stored.occurredAt === occurredAt &&
    stored.source === 'server' && hash(stored.metadata) === fingerprint &&
    typeof JSON.parse(stored.metadata).mixpanel_insert_id === 'string';
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openMixpanelEventRepair(db, transaction) {
  const active = new Set();
  const read = db.prepare(`SELECT contact_id AS contactId, event_name AS name, occurred_at AS occurredAt, source, metadata
    FROM contact_events WHERE workspace_id = ? AND id = ?`);
  const atTime = db.prepare(`SELECT id FROM contact_events
    WHERE workspace_id = ? AND contact_id = ? AND event_name = ? AND occurred_at = ?`);
  const retime = db.prepare('UPDATE contact_events SET occurred_at = ? WHERE workspace_id = ? AND id = ?');
  const discard = db.prepare('DELETE FROM contact_events WHERE workspace_id = ? AND id = ?');

  async function apply(workspaceId, row) { return transaction(async () => {
    const stored = await read.get(workspaceId, row.id);
    if (row.action === 'retime' && matches(stored, row, row.corrected_at, row.metadata_sha256)) return 'skipped';
    if (row.action === 'discard_duplicate' &&
        !matches(await read.get(workspaceId, row.existing_id), row, row.corrected_at, row.existing_metadata_sha256)) {
      fail(409, `The canonical event for repair row ${row.id} changed. Refresh the repair manifest.`);
    }
    if (!stored && row.action !== 'retime') return 'skipped';
    if (!matches(stored, row, row.old_at, row.metadata_sha256)) {
      fail(409, `Mixpanel repair row ${row.id} changed. Refresh the repair manifest.`);
    }
    if (row.action !== 'retime') {
      await discard.run(workspaceId, row.id);
      return row.action === 'discard_duplicate' ? 'duplicatesRemoved' : 'outsideWindowRemoved';
    }
    if ((await atTime.get(workspaceId, row.contact_id, row.name, row.corrected_at))) {
      fail(409, `The corrected timestamp for repair row ${row.id} is occupied. Apply the manifests newest first.`);
    }
    await retime.run(row.corrected_at, workspaceId, row.id);
    return 'retimed';
  }); }

  return async function repair(workspaceId, rows, onCommit) {
    if (active.has(workspaceId)) fail(409, 'A Mixpanel timestamp repair is already running in this workspace.');
    active.add(workspaceId);
    try {
      for (let offset = 0; offset < rows.length; offset += batchSize) {
        const counts = { retimed: 0, skipped: 0, duplicatesRemoved: 0, outsideWindowRemoved: 0 };
        await transaction(async () => {
          for (const row of rows.slice(offset, offset + batchSize)) counts[await apply(workspaceId, row)]++;
        });
        onCommit(counts);
        await yieldToServer();
      }
    } finally {
      active.delete(workspaceId);
    }
  };
}
