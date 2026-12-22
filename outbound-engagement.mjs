import { randomBytes } from 'node:crypto';
import { tokenHash } from './accounts.mjs';

export function migrateOutboundEmailEngagement(db) {
  db.exec(`CREATE TABLE outbound_tracking_tokens (
    digest TEXT PRIMARY KEY,
    delivery_id INTEGER NOT NULL REFERENCES outbound_deliveries(id) ON DELETE CASCADE,
    destination TEXT
  );
  CREATE INDEX outbound_tracking_delivery ON outbound_tracking_tokens(delivery_id);
  CREATE TABLE outbound_email_activity (
    delivery_id INTEGER PRIMARY KEY REFERENCES outbound_deliveries(id) ON DELETE CASCADE,
    opened_at INTEGER,
    clicked_at INTEGER
  );`);
}

const metrics = new Set(['sent','opened','clicked','replied']);

/**
 * @param {import('./db.mjs').Database} db
 */
export function openOutboundEngagement(db) {
  const issue = db.prepare('INSERT INTO outbound_tracking_tokens(digest,delivery_id,destination) VALUES(?,?,?)');
  const verify = db.prepare(`SELECT d.id,t.destination FROM outbound_tracking_tokens t JOIN outbound_deliveries d ON d.id=t.delivery_id
    WHERE t.digest=? AND d.state IN ('sent','sending') AND d.channel='email'`);
  const record = db.prepare(`INSERT INTO outbound_email_activity(delivery_id,opened_at,clicked_at) VALUES(?,?,?)
    ON CONFLICT(delivery_id) DO UPDATE SET opened_at=COALESCE(opened_at,excluded.opened_at),clicked_at=COALESCE(clicked_at,excluded.clicked_at)`);
  const campaign = db.prepare("SELECT id FROM outbound_messages WHERE workspace_id=? AND id=? AND channel='email' AND deleted_at IS NULL");
  const sentRows = `SELECT d.id,p.name,d.address,a.opened_at AS openedAt,a.clicked_at AS clickedAt,d.sent_at AS sentAt,
    EXISTS (SELECT 1 FROM messages m JOIN messages initial ON initial.id=d.message_id
      WHERE m.conversation_id=initial.conversation_id AND m.sender='customer' AND m.id>initial.id) AS replied
    FROM outbound_deliveries d JOIN contacts p ON p.id=d.contact_id AND p.workspace_id=d.workspace_id
    LEFT JOIN outbound_email_activity a ON a.delivery_id=d.id
    WHERE d.workspace_id=? AND d.campaign_id=? AND d.state='sent'`;
  const count = db.prepare(`SELECT COUNT(*) AS sent,COUNT(openedAt) AS opened,COUNT(clickedAt) AS clicked,COALESCE(SUM(replied),0) AS replied FROM (${sentRows})`);
  const condition = { sent:'1',opened:'openedAt IS NOT NULL',clicked:'clickedAt IS NOT NULL',replied:'replied=1' };
  const people = Object.fromEntries([...metrics].map(metric=>[metric,db.prepare(`SELECT name,address FROM (${sentRows})
    WHERE ${condition[metric]} ORDER BY sentAt DESC,id DESC LIMIT 25 OFFSET ?`)]));

  return {
    async mint(delivery, destination) {
      const token=randomBytes(32).toString('base64url');
      await issue.run(tokenHash(token),delivery,destination || null);
      return token;
    },
    async track(token, interaction, now=Date.now(), observe=true) { return db.transaction(async () => {
      const row=await verify.get(tokenHash(token));
      if (!row || !['open','click'].includes(interaction) || interaction==='click' && !row.destination) return null;
      if (observe) await record.run(row.id,interaction==='open' ? now : null,interaction==='click' ? now : null);
      return {destination:row.destination};
    }); },
    async report(workspace,id,metric,offset=0) {
      if (!(await campaign.get(workspace,id))) throw Object.assign(new Error('Email campaign not found.'),{status:404});
      if (!metrics.has(metric) || !Number.isSafeInteger(offset) || offset<0)
        throw Object.assign(new Error('Choose an email engagement cohort.'),{status:400});
      const totals=await count.get(workspace,id);
      return {totals,metric,contacts:await people[metric].all(workspace,id,offset),next:offset+25<totals[metric] ? offset+25 : null};
    },
  };
}
