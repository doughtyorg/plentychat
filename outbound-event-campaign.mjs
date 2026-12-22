import { campaignCopy } from './outbound-runtime.mjs';

export function migrateOutboundEventCampaigns(db) {
  db.exec(`CREATE TABLE outbound_event_cursors (
    campaign_id INTEGER PRIMARY KEY REFERENCES outbound_messages(id) ON DELETE CASCADE,
    last_event_id INTEGER NOT NULL
  );
  CREATE TABLE outbound_event_deliveries (
    campaign_id INTEGER NOT NULL REFERENCES outbound_messages(id) ON DELETE CASCADE,
    event_id INTEGER NOT NULL REFERENCES contact_events(id) ON DELETE CASCADE,
    contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    sent_at INTEGER NOT NULL,
    PRIMARY KEY(campaign_id,event_id)
  );
  CREATE INDEX outbound_event_spacing ON outbound_event_deliveries(campaign_id,contact_id,sent_at);`);
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {{ recipient: (...args: any[]) => Promise<any>, policy: ReturnType<typeof import('./outbound-audience-policy.mjs').openOutboundAudiencePolicy>, deliver: (...args: any[]) => Promise<any>, addMatched: (...args: any[]) => Promise<any>, transaction: <T>(work: () => Promise<T>) => Promise<T> }} options1
 */
export function openOutboundEventCampaigns(db,{ contacts, recipient, policy, deliver, addMatched, transaction }) {
  const initialize = db.prepare('INSERT INTO outbound_event_cursors(campaign_id,last_event_id) VALUES (?,?)');
  const active = db.prepare(`SELECT m.id,m.workspace_id AS workspace,m.author_id AS author,m.name,m.body,m.segment_id AS segment,
    m.queued_at AS launched,json_extract(m.runtime,'$.startAt') AS startAt,json_extract(m.runtime,'$.recurrence') AS recurrence,
    p.last_event_id AS cursor,w.name AS workspaceName FROM outbound_event_cursors p JOIN outbound_messages m ON m.id=p.campaign_id
    JOIN workspaces w ON w.id=m.workspace_id WHERE m.deleted_at IS NULL AND m.paused_at IS NULL
    AND COALESCE(json_extract(m.runtime,'$.startAt'),0)<=?
    AND COALESCE(json_extract(m.runtime,'$.stopAt'),9223372036854775807)>? ORDER BY m.id`);
  const arrivals = db.prepare(`SELECT id,contact_id AS contact,occurred_at AS occurredAt FROM contact_events WHERE workspace_id=? AND
    event_name=? AND id>? AND imported=0 ORDER BY id LIMIT 250`);
  const firstArrival = db.prepare(`SELECT occurred_at AS occurredAt FROM contact_events WHERE workspace_id=? AND event_name=? AND id>?
    AND imported=0 ORDER BY id LIMIT 1`);
  const last = db.prepare('SELECT MAX(sent_at) AS time FROM outbound_event_deliveries WHERE campaign_id=? AND contact_id=?');
  const record = db.prepare('INSERT INTO outbound_event_deliveries(campaign_id,event_id,contact_id,message_id,sent_at) VALUES (?,?,?,?,?)');
  const advance = db.prepare('UPDATE outbound_event_cursors SET last_event_id=? WHERE campaign_id=?');

  // The campaign worker asks every second. Each campaign's next event is looked for with a read, and a campaign with
  // one that is due is processed in a transaction of its own, after reading the campaign and its cursor again inside it.
  async function process(now, inbox, changed) {
    for (const listed of (await active.all(now,now))) {
      const next = await firstArrival.get(listed.workspace,JSON.parse(listed.recurrence).event,listed.cursor);
      if (!next || next.occurredAt * 1000 > now + 999) continue;
      await transaction(async () => {
        const campaign = (await active.all(now,now)).find(row => row.id === listed.id);
        if (!campaign) return;
        const { event, spacingHours } = JSON.parse(campaign.recurrence);
        const candidates = await arrivals.all(campaign.workspace,event,campaign.cursor);
        if (!candidates.length) return;
        const earliest = Math.max(campaign.launched,campaign.startAt || 0);
        const guard = await policy.guard(campaign.workspace,[campaign.author]);
        let sent = 0;
        for (const candidate of candidates) {
          if (candidate.occurredAt * 1000 > now + 999) break;
          await advance.run(candidate.id,campaign.id);
          if (candidate.occurredAt < Math.floor(earliest/1000)) continue;
          const person = await recipient(campaign.workspace,candidate.contact);
          if (!person?.messengerAllowed || (await guard(person))) continue;
          const prior = (await last.get(campaign.id,candidate.contact)).time;
          if (prior != null && now - prior < spacingHours * 3_600_000) continue;
          try {
            if (!(await contacts.matchesSegmentContact(campaign.workspace,campaign.segment,candidate.contact,now))) continue;
          } catch (error) {
            if (![400,404,422].includes(error.status)) throw error;
            continue;
          }
          const body = campaignCopy(campaign.body,person,campaign.workspaceName).trim().slice(0,4000);
          if (!body) continue;
          const message = await deliver(campaign.workspace,candidate.contact,campaign.name,body,new Date(now).toISOString());
          await record.run(campaign.id,candidate.id,candidate.contact,message,now);
          sent++;
        }
        if (!sent) return;
        await addMatched(sent,now,campaign.id);
        changed.add(campaign.workspace);
        inbox.add(campaign.workspace);
      });
    }
  }

  return { initialize:(...args)=>initialize.run(...args),process };
}
