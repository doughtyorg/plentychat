import { createHmac, randomBytes } from 'node:crypto';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateWorkspaceWebhooks(db) {
  db.exec(`CREATE TABLE workspace_webhooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL,
    signing_secret TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    created_at INTEGER NOT NULL,
    UNIQUE(workspace_id,id), UNIQUE(workspace_id,endpoint)
  );
  CREATE TABLE workspace_webhook_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL,
    webhook_id INTEGER NOT NULL,
    contact_id INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sending','sent','failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    due_at INTEGER NOT NULL DEFAULT 0,
    claimed_at INTEGER,
    finished_at INTEGER,
    status INTEGER,
    FOREIGN KEY(workspace_id,webhook_id) REFERENCES workspace_webhooks(workspace_id,id) ON DELETE CASCADE,
    FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE,
    UNIQUE(webhook_id,contact_id)
  );
  CREATE INDEX workspace_webhooks_due ON workspace_webhook_deliveries(due_at,id) WHERE state='queued';
  CREATE INDEX workspace_webhooks_history ON workspace_webhook_deliveries(workspace_id,webhook_id,id DESC);
  CREATE TRIGGER workspace_webhooks_contact_created AFTER INSERT ON contacts BEGIN
    INSERT INTO workspace_webhook_deliveries(workspace_id,webhook_id,contact_id,occurred_at)
    SELECT NEW.workspace_id, id, NEW.id, NEW.created_at FROM workspace_webhooks WHERE workspace_id=NEW.workspace_id AND active=1;
  END;`);
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>['isDeveloper']} isDeveloper
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {ReturnType<typeof import('./webhook-delivery.mjs').configureWebhookDelivery>} delivery
 */
export function openWorkspaceWebhooks(db, transaction, delivery, audit, isDeveloper) {
  const list = db.prepare(`SELECT id,endpoint,active,created_at AS createdAt FROM workspace_webhooks WHERE workspace_id=? ORDER BY id`);
  const read = db.prepare('SELECT id,endpoint,active FROM workspace_webhooks WHERE workspace_id=? AND id=?');
  const create = db.prepare(`INSERT INTO workspace_webhooks(workspace_id,endpoint,signing_secret,created_at) VALUES(?,?,?,?)
    ON CONFLICT(workspace_id,endpoint) DO NOTHING RETURNING id,endpoint,active,created_at AS createdAt`);
  const toggle = db.prepare('UPDATE workspace_webhooks SET active=? WHERE workspace_id=? AND id=?');
  const finishSuspended=db.prepare(`UPDATE workspace_webhook_deliveries SET state='failed',finished_at=?
    WHERE workspace_id=? AND webhook_id=? AND state='queued'`);
  const recent = db.prepare(`SELECT id,contact_id AS contactId,state,attempts,occurred_at AS occurredAt,
    finished_at AS finishedAt,status FROM workspace_webhook_deliveries WHERE workspace_id=? AND webhook_id=? ORDER BY id DESC LIMIT 20`);
  const due = db.prepare(`SELECT d.id,d.workspace_id AS workspace,d.webhook_id AS hook,d.contact_id AS contact,d.occurred_at AS occurredAt,d.attempts,
    w.endpoint,w.signing_secret AS secret,p.name,p.email FROM workspace_webhook_deliveries d
    JOIN workspace_webhooks w ON w.workspace_id=d.workspace_id AND w.id=d.webhook_id AND w.active=1
    JOIN workspaces s ON s.id=d.workspace_id AND s.environment='live'
    JOIN contacts p ON p.workspace_id=d.workspace_id AND p.id=d.contact_id
    WHERE d.state='queued' AND d.due_at<=? ORDER BY d.due_at,d.id LIMIT 1`);
  const lease=db.prepare("UPDATE workspace_webhook_deliveries SET state='sending',claimed_at=?,attempts=attempts+1 WHERE id=?");
  const recover=db.prepare(`UPDATE workspace_webhook_deliveries SET state=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
    finished_at=CASE WHEN attempts>=3 THEN CAST(? AS INTEGER) ELSE NULL END,due_at=? WHERE state='sending' AND claimed_at < ?`);
  const mark=db.prepare(`UPDATE workspace_webhook_deliveries SET state=?,status=?,due_at=?,finished_at=? WHERE id=? AND state='sending'`);

  async function add(workspace, actor, input, now=Date.now()) {
    if ((await isDeveloper(workspace))) fail(409, 'Outbound webhooks are disabled in developer workspaces.');
    const parsed=delivery.accept(input?.endpoint);
    if (!parsed) fail(400, 'Enter an approved HTTPS webhook destination.');
    if (input.topic!=='contact.created') fail(400, 'Choose Contact created.');
    return transaction(async ()=>{
      if ((await list.all(workspace)).length>=10) fail(409, 'This workspace has reached ten webhook subscriptions.');
      const secret='whsec_'+randomBytes(32).toString('base64url');
      const row=await create.get(workspace,parsed.href,secret,now);
      if (!row) fail(409,'A webhook already uses this destination.');
      await audit(workspace,actor,'Created event subscription','Contact created',parsed.hostname);
      return { ...row,secret };
    });
  }

  async function setActive(workspace, actor, id, active, now=Date.now()) {
    if (typeof active!=='boolean') fail(400,'Choose whether to enable this webhook.');
    return transaction(async ()=>{
      const existing=await read.get(workspace,id);
      if (!existing) fail(404,'Webhook not found.');
      await toggle.run(Number(active),workspace,id);
      if (!active) await finishSuspended.run(now,workspace,id);
      await audit(workspace,actor,active ? 'Enabled event subscription' : 'Disabled event subscription','Contact created',new URL(existing.endpoint).hostname);
      return read.get(workspace,id);
    });
  }

  async function claim(now) {
    return transaction(async ()=>{
      await recover.run(now,now,now-45_000);
      const row=await due.get(now);
      if (!row) return null;
      await lease.run(now,row.id);
      return { ...row,attempts:row.attempts+1 };
    });
  }

  async function process(now=Date.now()) {
    const job=await claim(now);
    if (!job) return null;
    const eventId=`contact.created:${job.workspace}:${job.contact}`;
    const json=JSON.stringify({id:eventId,type:'contact.created',workspaceId:job.workspace,occurredAt:job.occurredAt,
      contact:{id:job.contact,name:job.name,email:job.email}});
    const stamp=String(Math.floor(now/1000));
    const signing=createHmac('sha256',job.secret).update(stamp+'.'+json).digest('hex');
    let status=null;
    try { status=await delivery.deliver(job.endpoint,json,{'X-Bettercom-Event':eventId,'X-Bettercom-Timestamp':stamp,
      'X-Bettercom-Signature':'v1='+signing}); } catch { /* Network failures are retried. */ }
    const sent=status>=200 && status<300;
    const retriable=status===null || status===429 || status>=500;
    const next=!sent && retriable && job.attempts<3 && (await read.get(job.workspace,job.hook))?.active===1;
    await mark.run(sent ? 'sent' : next ? 'queued' : 'failed',status,now+job.attempts*5_000,next ? null : Date.now(),job.id);
    return job.workspace;
  }

  return { catalog:async workspace=>({configured:delivery.available && !(await isDeveloper(workspace)),subscriptions:await list.all(workspace)}), add, setActive, process,
    async deliveries(workspace,id) {
      if (!(await read.get(workspace,id))) fail(404,'Webhook not found.');
      return recent.all(workspace,id);
    },
  };
}
