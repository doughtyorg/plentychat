import { createHash } from 'node:crypto';
import { tokenHash, tokenPattern } from './accounts.mjs';
import { openContactErasure } from './contact-erasure.mjs';
import { filterInOrder } from './in-order.mjs';

const signature = value => createHash('sha256').update(JSON.stringify(value)).digest('base64url');
const now = () => new Date().toISOString();

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openContactLifecycle(db, transaction) {
  const eraseContact = openContactErasure(db);
  const find = db.prepare(`SELECT id, name, email, phone, store, created_at AS createdAt, updated_at AS updatedAt,
    archived_at AS archivedAt, external_id AS externalId, profile_data AS profileData
    FROM contacts WHERE workspace_id = ? AND id = ? AND merged_into IS NULL`);
  const guest = db.prepare(`SELECT id FROM contacts WHERE workspace_id = ? AND token_hash = ?
    AND external_id IS NULL AND merged_into IS NULL`);
  const anonymous = db.prepare(`SELECT p.id FROM event_visitors v JOIN contacts p
    ON p.workspace_id = v.workspace_id AND p.id = v.contact_id
    WHERE v.workspace_id = ? AND v.token_hash = ? AND p.token_hash IS NULL AND p.external_id IS NULL
    AND p.merged_into IS NULL AND json_extract(p.profile_data, '$.role') = 'Visitor'`);
  const restore = db.prepare(`UPDATE contacts SET archived_at = NULL, updated_at = ?
    WHERE workspace_id = ? AND id = ? AND archived_at IS NOT NULL AND merged_into IS NULL`);
  const archive = db.prepare(`UPDATE contacts SET archived_at = ?, updated_at = ?
    WHERE workspace_id = ? AND id = ? AND archived_at IS NULL AND merged_into IS NULL`);
  const update = db.prepare(`UPDATE contacts SET phone = ?, store = ?, profile_data = ?, updated_at = ?, created_at = ?
    WHERE workspace_id = ? AND id = ?`);
  const stop = db.prepare(`UPDATE sequence_runs SET state = 'stopped', finished_at = ?
    WHERE workspace_id = ? AND contact_id = ? AND state = 'running'`);
  const skip = db.prepare(`UPDATE outbound_deliveries SET state = 'skipped', reason = 'Contact archived or merged'
    WHERE workspace_id = ? AND contact_id = ? AND state = 'queued'`);
  const retire = db.prepare(`UPDATE contacts SET name = 'Merged contact', email = '', store = NULL, phone = NULL,
    token_hash = NULL, archived_at = ?, updated_at = ?, profile_data = '{}', merged_into = ?
    WHERE workspace_id = ? AND id = ?`);
  const merged = db.prepare(`INSERT INTO contact_changes(workspace_id, contact_id, kind, occurred_at, survivor_id)
    VALUES (?, ?, 'merged', ?, ?)`);
  const history = db.prepare(`SELECT id, subject, channel, updated_at AS updatedAt
    FROM conversations WHERE workspace_id = ? AND contact_id = ? ORDER BY id`);
  const notes = db.prepare('SELECT id FROM contact_notes WHERE workspace_id = ? AND contact_id = ? ORDER BY id');
  const events = db.prepare('SELECT COUNT(*) AS total, MAX(id) AS latest FROM contact_events WHERE workspace_id = ? AND contact_id = ?');
  const tickets = db.prepare('SELECT id FROM tickets WHERE workspace_id = ? AND contact_id = ? ORDER BY id');
  const records = db.prepare('SELECT id,revision FROM custom_object_records WHERE workspace_id=? AND contact_id=? ORDER BY id');
  const orders = db.prepare('SELECT id FROM local_orders WHERE workspace_id=? AND contact_id=? ORDER BY id');
  const crm = db.prepare(`SELECT case_id,request_id FROM crm_linked_cases WHERE workspace_id=? AND contact_id=?
    UNION ALL SELECT NULL,synced_at FROM crm_account_snapshots WHERE workspace_id=? AND contact_id=?`);
  const clearCrmSnapshot = db.prepare('DELETE FROM crm_account_snapshots WHERE workspace_id=? AND contact_id=?');
  const values = db.prepare(`SELECT a.label, v.attribute_id AS id, v.value FROM contact_attribute_values v
    JOIN contact_attributes a ON a.workspace_id = v.workspace_id AND a.id = v.attribute_id
    WHERE v.workspace_id = ? AND v.contact_id = ? ORDER BY v.attribute_id`);
  const contactEvents = db.prepare(`UPDATE OR IGNORE contact_events SET contact_id = ? WHERE workspace_id = ? AND contact_id = ?`);
  const deleteEvents = db.prepare('DELETE FROM contact_events WHERE workspace_id = ? AND contact_id = ?');
  const moveUnlisted = db.prepare(`INSERT INTO contact_event_unlisted(workspace_id, contact_id, event_name, occurrences)
    SELECT workspace_id, ?, event_name, occurrences FROM contact_event_unlisted WHERE workspace_id = ? AND contact_id = ?
    ON CONFLICT(workspace_id, contact_id, event_name) DO UPDATE SET occurrences = occurrences + excluded.occurrences`);
  const deleteUnlisted = db.prepare('DELETE FROM contact_event_unlisted WHERE workspace_id = ? AND contact_id = ?');
  const deleteVisits = db.prepare('DELETE FROM event_visitors WHERE workspace_id = ? AND contact_id = ?');
  const move = ['conversations', 'contact_notes', 'tickets', 'contact_attribute_values', 'lead_qualification_links', 'custom_object_records',
    'local_orders', 'crm_linked_cases', 'channel_relay_contacts']
    .map(table => db.prepare(`UPDATE OR IGNORE ${table} SET contact_id = ? WHERE workspace_id = ? AND contact_id = ?`));
  const deleteValues = db.prepare('DELETE FROM contact_attribute_values WHERE workspace_id = ? AND contact_id = ?');
  const deleteCompany = db.prepare('DELETE FROM lead_qualification_links WHERE workspace_id = ? AND contact_id = ?');
  const suppressAddress = db.prepare(`INSERT OR IGNORE INTO email_suppressions(workspace_id, address, created_at) VALUES (?, ?, ?)`);
  const feed = db.prepare(`SELECT id AS cursor, contact_id AS contactId, kind, occurred_at AS occurredAt, survivor_id AS survivorId
    FROM contact_changes WHERE workspace_id = ? AND id > ? ORDER BY id LIMIT ?`);

  async function requireContact(workspace, id) {
    const record = await find.get(workspace, id);
    if (!record) fail(404, 'Contact not found.');
    return record;
  }

  async function snapshot(workspace, sourceId, targetId, manual) {
    if (!Number.isSafeInteger(sourceId) || !Number.isSafeInteger(targetId) || sourceId < 1 || targetId < 1 || sourceId === targetId)
      fail(400, 'Choose two different contacts.');
    const source = await requireContact(workspace, sourceId);
    const target = await requireContact(workspace, targetId);
    const sourceMetadata = JSON.parse(source.profileData);
    const targetMetadata = JSON.parse(target.profileData);
    if (source.externalId || (!target.externalId && targetMetadata.role !== 'User') || (manual && sourceMetadata.role !== 'Lead'))
      fail(422, 'Choose a lead and an identified user to keep.');
    const sourceValues = await values.all(workspace, sourceId);
    const targetValues = await values.all(workspace, targetId);
    const conflicts = [];
    for (const [field, label] of [['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['store', 'Company']]) {
      if (source[field] && target[field] && source[field] !== target[field])
        conflicts.push({ label, from: source[field], to: target[field] });
    }
    for (const attribute of sourceValues) {
      const destination = targetValues.find(value => value.id === attribute.id);
      if (destination && destination.value !== attribute.value)
        conflicts.push({ label: attribute.label, from: JSON.parse(attribute.value), to: JSON.parse(destination.value) });
    }
    const transferred = await history.all(workspace, sourceId);
    const ownedNotes = await notes.all(workspace, sourceId);
    const ownedEvents = await events.get(workspace, sourceId);
    const ownedTickets = await tickets.all(workspace, sourceId);
    const customRecords = await records.all(workspace, sourceId);
    const storedOrders = await orders.all(workspace, sourceId);
    const crmRecords = await crm.all(workspace, sourceId, workspace, sourceId);
    const revision = signature([workspace, source, target, transferred, ownedNotes, ownedEvents, ownedTickets, sourceValues, targetValues, customRecords, storedOrders, crmRecords]);
    const profile = ({ id, name, email, externalId }, metadata) => ({ id, name, email, externalId, role: metadata.role });
    const preview = {
      revision, source: profile(source, sourceMetadata), target: profile(target, targetMetadata), conflicts, conversations: transferred,
      notes: ownedNotes.length, events: ownedEvents.total, tickets: ownedTickets.length, records: customRecords.length + storedOrders.length + crmRecords.length,
    };
    return { source, target, sourceMetadata, targetMetadata, preview };
  }

  async function suspend(workspace, contactId) { return transaction(async () => {
    await stop.run(Date.now(), workspace, contactId);
    await skip.run(workspace, contactId);
  }); }

  async function transfer(workspace, { source, target, sourceMetadata, targetMetadata }) { return transaction(async () => {
    const date = now();
    const metadata = { ...sourceMetadata, ...targetMetadata, role: 'User' };
    const items = value => Array.isArray(value) ? value : [];
    const union = (first, second) => [...new Set([...items(first), ...items(second)])];
    for (const list of ['tags', 'companies']) {
      if (Array.isArray(sourceMetadata[list]) || Array.isArray(targetMetadata[list]))
        metadata[list] = union(sourceMetadata[list], targetMetadata[list]);
    }
    const sourceEmail = source.email.trim().toLowerCase();
    const targetEmail = target.email.trim().toLowerCase();
    if (sourceEmail !== targetEmail) {
      for (const key of ['emailVerified', 'hasHardBounced', 'markedEmailAsSpam', 'unsubscribedFromEmails']) delete metadata[key];
      if (sourceEmail && ['hasHardBounced', 'markedEmailAsSpam', 'unsubscribedFromEmails'].some(key => sourceMetadata[key]))
        await suppressAddress.run(workspace, sourceEmail, Date.now());
      for (const key of ['emailVerified', 'hasHardBounced', 'markedEmailAsSpam', 'unsubscribedFromEmails']) {
        if (Object.hasOwn(targetMetadata, key)) metadata[key] = targetMetadata[key];
      }
    } else {
      for (const key of ['hasHardBounced', 'markedEmailAsSpam', 'unsubscribedFromEmails']) {
        if (sourceMetadata[key] || targetMetadata[key]) metadata[key] = true;
      }
    }
    await update.run(target.phone ?? source.phone, target.store ?? source.store, JSON.stringify(metadata),
      date, target.createdAt < source.createdAt ? target.createdAt : source.createdAt, workspace, target.id);
    for (const statement of move) await statement.run(target.id, workspace, source.id);
    await clearCrmSnapshot.run(workspace, source.id);
    await contactEvents.run(target.id, workspace, source.id);
    await deleteEvents.run(workspace, source.id);
    await moveUnlisted.run(target.id, workspace, source.id);
    await deleteUnlisted.run(workspace, source.id);
    await deleteValues.run(workspace, source.id);
    await deleteCompany.run(workspace, source.id);
    await deleteVisits.run(workspace, source.id);
    await suspend(workspace, source.id);
    await retire.run(date, date, target.id, workspace, source.id);
    await merged.run(workspace, source.id, date, target.id);
    return target.id;
  }); }

  async function identify(workspace, targetId, guestToken, visitorToken) { return transaction(async () => {
    if (!targetId) fail(401, 'This Messenger identity is no longer available.');
    const target = await requireContact(workspace, targetId);
    const source = typeof guestToken === 'string' && tokenPattern.test(guestToken) && (await guest.get(workspace, tokenHash(guestToken)))
      || typeof visitorToken === 'string' && tokenPattern.test(visitorToken) && (await anonymous.get(workspace, tokenHash(visitorToken)));
    const restored = Boolean((await restore.run(now(), workspace, targetId)).changes);
    if (!source || source.id === targetId || !target.externalId) return { merged: false, restored };
    const state = await snapshot(workspace, source.id, targetId, false);
    const sameEmail = (await state.source).email.trim().toLowerCase() === (await state.target).email.trim().toLowerCase();
    if ((await state.source).email.trim() && (await state.target).email.trim() && !sameEmail) return { merged: false, restored };
    await transfer(workspace, state);
    return { merged: true, restored };
  }); }

  async function bulkFilter(workspace, resolveTargets, archived) {
    const ids = (await filterInOrder([...new Set(await resolveTargets())], async id => Boolean((await requireContact(workspace, id)).archivedAt) !== archived))
      .sort((a, b) => a - b);
    if (!ids.length) fail(422, 'There are no contacts to change.');
    if (ids.length > 25000) fail(422, 'Narrow the selection to 25,000 contacts or fewer.');
    return { ids, total: ids.length, revision: signature([workspace, archived, ids]) };
  }

  async function bulk(workspace, resolveTargets, archived, revision) {
    return transaction(async () => {
      const targets = await bulkFilter(workspace, resolveTargets, archived);
      if (revision === undefined) return { total: targets.total, revision: targets.revision };
      if (revision !== targets.revision) fail(409, 'This selection changed. Review the target contacts again.');
      let changed = 0;
      for (const id of targets.ids) {
        const date = now();
        if (archived) {
          const result = await archive.run(date, date, workspace, id);
          if (result.changes) await suspend(workspace, id);
          changed += Number(result.changes);
        } else changed += Number((await restore.run(date, workspace, id)).changes);
      }
      return { changed };
    });
  }

  async function erasePreview(workspace, id) {
    const contact = await requireContact(workspace, id);
    const conversations = await history.all(workspace, id);
    const related = await tickets.all(workspace, id);
    const linked = await records.all(workspace, id);
    const storedOrders = await orders.all(workspace, id);
    const crmRecords = await crm.all(workspace, id, workspace, id);
    const revision = signature([workspace, contact, conversations, related, linked, storedOrders, crmRecords]);
    const { name, email, externalId } = contact;
    return { id, name, email, externalId, conversations: conversations.length, tickets: related.length, records: linked.length + storedOrders.length + crmRecords.length, revision };
  }

  return {
    identify, bulk,
    erasePreview,
    async erase(workspace, id, revision, confirmation) {
      if (confirmation !== String(id)) fail(400, 'Enter the contact ID to confirm permanent deletion.');
      return transaction(async () => {
        if ((await erasePreview(workspace, id)).revision !== revision) fail(409, 'This contact changed. Review it before deleting.');
        return { id, conversations: await eraseContact(workspace, id) };
      });
    },
    async previewPair(workspace, firstId, secondId) {
      const first = await requireContact(workspace, firstId);
      return first.externalId || JSON.parse(first.profileData).role === 'User'
        ? (await snapshot(workspace, secondId, firstId, true)).preview : (await snapshot(workspace, firstId, secondId, true)).preview;
    },
    preview: async (workspace, sourceId, targetId) => (await snapshot(workspace, sourceId, targetId, true)).preview,
    async merge(workspace, sourceId, targetId, revision) {
      return transaction(async () => {
        const state = await snapshot(workspace, sourceId, targetId, true);
        if (state.preview.revision !== revision) fail(409, 'This contact changed. Preview the merge again.');
        return { contactId: await transfer(workspace, state) };
      });
    },
    async changes(workspace, after = 0, limit = 100) {
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
        fail(400, 'Use a valid change cursor and a limit from 1 to 200.');
      const rows = await feed.all(workspace, after, limit + 1);
      const hasMore = rows.length > limit;
      if (hasMore) rows.pop();
      return { changes: rows, cursor: rows.at(-1)?.cursor ?? after, hasMore };
    },
  };
}
