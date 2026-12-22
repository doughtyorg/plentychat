import { csvRows } from './csv.mjs';

export function migrateOutboundLibrary(db) {
  db.exec(`
    ALTER TABLE outbound_messages ADD COLUMN recipient_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_type(recipient_ids) = 'array');
    ALTER TABLE outbound_messages ADD COLUMN labels TEXT NOT NULL DEFAULT '[]' CHECK(json_type(labels) = 'array');
    ALTER TABLE outbound_messages ADD COLUMN paused_at INTEGER;
    ALTER TABLE outbound_messages ADD COLUMN deleted_at INTEGER;
    CREATE TABLE outbound_views (
      id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      author_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL COLLATE NOCASE,
      settings TEXT NOT NULL CHECK(json_valid(settings)), UNIQUE(workspace_id,name)
    );
    CREATE TABLE outbound_templates (
      id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      name TEXT NOT NULL COLLATE NOCASE, subject TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(workspace_id,name)
    );
  `);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const states = new Set(['all', 'draft', 'sending', 'finished', 'paused', 'scheduled', 'live']);
const channels = new Set(['', 'email', 'in-app']);
const sources = new Set(['', 'standalone', 'series']);
export const libraryColumns = ['channel', 'audience', 'sender', 'source', 'labels', 'status', 'sent', 'updated'];
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';

/**
 * @param {ReturnType<typeof import('./outbound.mjs').openOutbound>['email']} email
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openOutboundLibrary(db, transaction, email) {
  const views = db.prepare('SELECT id,name,settings FROM outbound_views WHERE workspace_id=? ORDER BY name,id');
  const addView = db.prepare('INSERT INTO outbound_views(workspace_id,author_id,name,settings) VALUES (?,?,?,?) RETURNING id');
  const templates = db.prepare('SELECT id,name,subject,body FROM outbound_templates WHERE workspace_id=? ORDER BY name,id');
  const addTemplate = db.prepare('INSERT INTO outbound_templates(workspace_id,name,subject,body) VALUES (?,?,?,?) RETURNING id');
  const findCampaign = db.prepare('SELECT id,author_id AS author,labels,paused_at AS pausedAt FROM outbound_messages WHERE workspace_id=? AND id=? AND deleted_at IS NULL');
  const labels = db.prepare('UPDATE outbound_messages SET labels=?,revision=revision+1,updated_at=? WHERE id=?');
  const pause = db.prepare('UPDATE outbound_messages SET paused_at=?,revision=revision+1,updated_at=? WHERE id=?');
  const remove = db.prepare('UPDATE outbound_messages SET deleted_at=?,revision=revision+1,updated_at=? WHERE id=?');
  const cancel = db.prepare(`UPDATE outbound_deliveries SET state='skipped',reason='Campaign deleted' WHERE campaign_id=? AND state='queued'`);
  const inFlight = db.prepare("SELECT 1 FROM outbound_deliveries WHERE campaign_id=? AND state='sending' LIMIT 1");
  const series = db.prepare(`SELECT s.id AS seriesId, s.name AS seriesName, s.state AS seriesState, s.updated_at AS updatedAt,
    json_extract(j.value,'$.name') AS stepName, json_extract(j.value,'$.subject') AS subject, j.key AS stepIndex
    FROM sequences s JOIN json_each(s.steps) j WHERE s.workspace_id=? AND json_extract(j.value,'$.kind') = 'email'`);
  const receipts = db.prepare(`SELECT p.name, d.address, d.state, d.reason, d.sent_at AS sentAt, d.message_id AS messageId,
    CASE WHEN d.state='sent' AND d.message_id IS NOT NULL THEN
    EXISTS (SELECT 1 FROM messages next JOIN messages first ON first.id=d.message_id
      WHERE next.conversation_id=first.conversation_id AND next.id>first.id AND next.sender='customer')
    ELSE 0 END AS replied
    FROM outbound_deliveries d JOIN contacts p ON p.workspace_id=d.workspace_id AND p.id=d.contact_id
    WHERE d.workspace_id=? AND d.campaign_id=? ORDER BY d.id`);
  const eventReceipts = db.prepare(`SELECT p.name,NULL AS address,'sent' AS state,NULL AS reason,d.sent_at AS sentAt,
    EXISTS (SELECT 1 FROM messages next JOIN messages first ON first.id=d.message_id
      WHERE next.conversation_id=first.conversation_id AND next.id>first.id AND next.sender='customer' AND NOT EXISTS (
        SELECT 1 FROM outbound_event_deliveries newer JOIN messages sent ON sent.id=newer.message_id
        WHERE sent.conversation_id=first.conversation_id AND sent.id>first.id AND sent.id<next.id
      )) AS replied
    FROM outbound_event_deliveries d JOIN contacts p ON p.id=d.contact_id AND p.workspace_id=?
    WHERE d.campaign_id=? ORDER BY d.event_id`);

  async function catalog(workspace) {
    return {
      views: (await views.all(workspace.id)).map(row => ({ ...row, settings: JSON.parse(row.settings) })),
      templates: (await templates.all(workspace.id)).map(row => ({ ...row })),
      series: (await series.all(workspace.id)).map(row => ({
        ...row, id: `series:${row.seriesId}:${row.stepIndex}`, name: row.stepName || row.subject || 'Email step',
        source: 'series', channel: 'email', sender: email.from || workspace.name, state: row.seriesState, labels: [],
      })),
    };
  }

  async function saveView(workspace, user, payload) {
    const name = text(payload?.name, 80);
    if (!name) fail(400, 'Enter a view name of up to 80 characters.');
    const { state = 'all', channel = '', source = '', sender = '', query = '', label = '', columns = libraryColumns } = payload.settings ?? {};
    if (!states.has(state) || !channels.has(channel) || !sources.has(source) || !Array.isArray(columns) ||
      columns.some(column => !libraryColumns.includes(column))) fail(400, 'Choose valid campaign filters and columns.');
    const settings = { state, channel, source, sender: text(sender, 254), query: text(query, 200), label: text(label, 50), columns: [...new Set(columns)] };
    if ((await views.all(workspace.id)).some(row => row.name.toLowerCase() === name.toLowerCase())) fail(409, 'A view already uses this name.');
    return { id: (await addView.get(workspace.id,user,name,JSON.stringify(settings))).id, name, settings };
  }

  async function saveTemplate(workspace, payload) {
    const name = text(payload?.name, 80);
    const subject = text(payload?.subject, 160);
    const body = text(payload?.body, 4000);
    if (!name || !subject || !body || /[\r\n]/.test(subject)) fail(400, 'Enter a template name, a subject on one line, and a message.');
    if ((await templates.all(workspace.id)).some(row => row.name.toLowerCase() === name.toLowerCase())) fail(409, 'A template already uses this name.');
    return { id: (await addTemplate.get(workspace.id,name,subject,body)).id, name, subject, body };
  }

  async function change(workspace, user, { ids, action, label }, now = Date.now()) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 250 || ids.some(id => !Number.isSafeInteger(id) || id < 1))
      fail(400, 'Select between 1 and 250 standalone campaigns.');
    if (!['tag','pause','resume','delete'].includes(action)) fail(400, 'Choose a campaign action.');
    const tag = text(label, 50);
    if (action === 'tag' && !tag) fail(400, 'Enter a campaign tag of up to 50 characters.');
    return transaction(async () => {
      for (const id of new Set(ids)) {
        const row = await findCampaign.get(workspace.id,id);
        if (!row) fail(404, 'A selected campaign was not found.');
        if (workspace.role !== 'owner' && row.author !== user) fail(403, 'Only the creator or a workspace owner can change this campaign.');
        if (action === 'tag') {
          const tags = JSON.parse(row.labels);
          if (!tags.some(candidate => candidate.toLowerCase() === tag.toLowerCase())) await labels.run(JSON.stringify([...tags,tag]),now,id);
        }
        if (action === 'pause' || action === 'resume') await pause.run(action === 'pause' ? now : null,now,id);
        if (action === 'delete') {
          if ((await inFlight.get(id))) fail(409, 'Wait for the current delivery attempt before deleting this campaign.');
          await cancel.run(id);
          await remove.run(now,now,id);
        }
      }
      return { updated: new Set(ids).size };
    });
  }

  async function exportResults(workspace, id) {
    if (!(await findCampaign.get(workspace.id,id))) fail(404, 'Outbound message not found.');
    const rows = [...await receipts.all(workspace.id,id),...await eventReceipts.all(workspace.id,id)];
    return csvRows(['Contact','Address','State','Reason','Sent at','Replied'], rows.map(row =>
      [row.name,row.address,row.state,row.reason,row.sentAt == null ? '' : new Date(row.sentAt).toISOString(),row.replied ? 'Yes' : 'No']));
  }
  return { catalog, saveView, saveTemplate, change, exportResults };
}
