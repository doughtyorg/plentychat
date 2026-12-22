import { createHash } from 'node:crypto';
import { addWorkingTime } from './office-hours.mjs';
import { mapInOrder, someInOrder } from './in-order.mjs';

const day = 86400000;
const digest = value => createHash('sha256').update(value).digest('hex');
const invalid = message => { throw Object.assign(new Error(message), {status:422}); };
const keyPattern = /^[0-9a-f]{64}$/;

export function migrateOutboundTransfers(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS outbound_transfer_keys (
    workspace_id INTEGER NOT NULL, campaign_id INTEGER NOT NULL, identity_hash TEXT NOT NULL,
    PRIMARY KEY(workspace_id, campaign_id, identity_hash),
    FOREIGN KEY(workspace_id,campaign_id) REFERENCES outbound_messages(workspace_id,id) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX IF NOT EXISTS outbound_transfer_source ON outbound_messages(workspace_id,json_extract(runtime,'$.transfer.source'))
    WHERE json_extract(runtime,'$.transfer.source') IS NOT NULL;`);
}

function siteRule(page) {
  if (!page) return null;
  let url;
  try { url = new URL(page.origin); } catch { invalid('Check the website origin.'); }
  if (url.protocol !== 'https:' || url.origin !== page.origin || !/^\/[\w/-]*$/.test(page.prefix) ||
      !Array.isArray(page.except) || page.except.some(p=>typeof p!=='string'||!p.startsWith('/')))
    invalid('Check the website path and exceptions.');
  const rule = {origin:url.origin, prefix:page.prefix, except:page.except};
  if (page.action) {
    let target;
    try { target = new URL(page.action.url); } catch { invalid('Check the banner link.'); }
    if (target.protocol!=='https:' || target.username || target.password || typeof page.action.label!=='string' ||
        !page.action.label.trim() || page.action.label.length>80) invalid('Check the banner action.');
    rule.action = {url:target.href,label:page.action.label};
  }
  return rule;
}

export function pageMatches(page, origin, path) {
  return page && page.origin===origin && typeof path==='string' && path.startsWith(page.prefix) && !page.except.includes(path);
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {ReturnType<typeof import('./contact-search.mjs').openContactSearch>} contacts
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 */
export function openTransfers(db, transaction, contacts, email, audit) {
  const drafts=db.prepare(`SELECT id,revision,channel,subject,body,runtime,queued_at,paused_at,recipient_ids,segment_id
    FROM outbound_messages WHERE workspace_id=? AND name=? AND deleted_at IS NULL`);
  const insert=db.prepare('INSERT OR IGNORE INTO outbound_transfer_keys VALUES(?,?,?)');
  const known=db.prepare('SELECT 1 FROM outbound_transfer_keys WHERE workspace_id=? AND campaign_id=? AND identity_hash=?');
  const profile=db.prepare(`SELECT external_id AS external, lower(trim(email)) AS email,
    json_extract(profile_data,'$.signedUpAt') AS signup, json_extract(profile_data,'$.firstSeenAt') AS seen,
    json_extract(profile_data,'$.role') AS role FROM contacts WHERE workspace_id=? AND id=? AND archived_at IS NULL`);
  const mappings=db.prepare(`SELECT external_id AS value FROM intercom_import_records WHERE workspace_id=?
    AND entity_type='contact' AND local_id=?`);
  const duplicate=db.prepare(`SELECT 1 FROM contacts WHERE workspace_id=? AND lower(trim(email))=? AND id<>? LIMIT 1`);
  const oldDelivery=db.prepare(`SELECT 1 FROM outbound_deliveries WHERE workspace_id=? AND campaign_id=?
    AND lower(trim(address))=? AND contact_id<>? LIMIT 1`);
  const launch=db.prepare(`UPDATE outbound_messages SET runtime=?,segment_id=?,segment_name=?,queued_at=?,updated_at=?,
    revision=revision+1,matched=0 WHERE workspace_id=? AND id=? AND queued_at IS NULL AND paused_at IS NULL AND revision=?`);
  const prior=db.prepare(`SELECT 1 FROM outbound_messages WHERE workspace_id=? AND json_extract(runtime,'$.transfer.source')=?`);
  const active=db.prepare(`SELECT id,workspace_id AS workspace,author_id AS author,segment_id AS segmentId,channel,runtime
    FROM outbound_messages WHERE queued_at IS NOT NULL AND deleted_at IS NULL AND paused_at IS NULL
    AND json_extract(runtime,'$.mode')='continuation' ORDER BY id`);
  const identities=async (workspace,id,p)=>[
    'external:'+p.external, ...(p.email?['email:'+p.email]:[]),
    ...(await mappings.all(workspace,String(id))).map(r=>'intercom:'+r.value)
  ].map(digest);
  async function reason(workspace,campaign,id,rule,now) {
    const p=await profile.get(workspace,id);
    if (!p || p.role!=='User' || !p.external || !p.email) return 'Unverified recipient identity';
    if ((await someInOrder((await identities(workspace,id,p)), key=>known.get(workspace,campaign,key)))) return 'Prior delivery or existing match';
    const joined=Date.parse(p.signup), seen=Date.parse(p.seen);
    if (!(joined>=rule.since && joined<=now) || (Number.isFinite(seen) && seen<rule.since)) return 'Outside verified history';
    if ((await duplicate.get(workspace,p.email,id)) || (await oldDelivery.get(workspace,campaign,p.email,id))) return 'Ambiguous or previously used address';
    if (rule.businessHours) {
      const window={timezone:rule.businessHours,days:[null,...Array(5).fill(['08:00','17:00']),null]};
      if (addWorkingTime(window,now,0)!==now) return 'Outside delivery hours';
    }
    return null;
  }
  async function prepare(workspace,user,bundle,commit=false,now=Date.now()) {
    if (workspace.role!=='owner' || workspace.environment!=='live' || bundle.workspace!==workspace.slug)
      invalid('Choose the matching live workspace as an owner.');
    const {campaigns,historyStart}=bundle;
    if (!Number.isSafeInteger(historyStart)||historyStart>=now||historyStart<1||!Array.isArray(campaigns)||!campaigns.length||
        campaigns.length>50||new Set(campaigns.map(c=>c.name)).size!==campaigns.length||
        new Set(campaigns.map(c=>c.source)).size!==campaigns.length) invalid('Check the campaign list and history start.');
    const catalog=await contacts.catalog(workspace,user);
    const resolve=node=>{
      if (Array.isArray(node.rules)) return {match:node.match,rules:node.rules.map(resolve)};
      if (node.field.startsWith('custom:')) {
        const label=node.field.slice(7).toLowerCase();
        const found=catalog.attributes.filter(a=>!a.archived&&a.label.toLowerCase().replaceAll('_',' ')===label.replaceAll('_',' '));
        if (found.length!==1) invalid('Check attribute '+label);
        return {...node,field:'attribute:'+found[0].id};
      }
      return node;
    };
    // Validate even the proposed segments with the normal editor. Preview always rolls back.
    const preview = {};
    let summary;
    try {
      return await transaction(async ()=>{
        summary=(await mapInOrder(campaigns, async c=>{
          const found=await drafts.all(workspace.id,c.name);
          const row=found[0];
          if (found.length!==1 || row.queued_at!==null || row.paused_at!==null || row.channel!==c.channel ||
              row.segment_id || row.recipient_ids!=='[]' || !row.body.trim() || row.body.includes('Powered by Intercom') ||
              /Hi First name,/.test(row.body) || (c.channel==='email'&&(!row.subject || row.subject!==c.subject ||
              !email.mode || email.mode==='unavailable' || (commit && email.mode==='demo'))))
            invalid('Check draft, sender, audience or subject for '+c.name);
          if (!/^\d{1,20}$/.test(c.source)||(await prior.get(workspace.id,c.source))||!Array.isArray(c.keys)||
              c.keys.some(k=>typeof k!=='string'||!keyPattern.test(k))||
              !Number.isSafeInteger(c.receipts)||c.receipts<0||(c.receipts>0&&!c.keys.length)||
              !Number.isInteger(c.days)||c.days<0||c.days>365||now-c.days*day<historyStart)
            invalid('Check receipt coverage for '+c.name);
          const page=siteRule(c.page), banner=!!page?.action;
          if (page && c.channel!=='in-app' || !!JSON.parse(row.runtime).banner!==banner ||
              c.businessHours && c.businessHours!=='America/Los_Angeles') invalid('Check display rules for '+c.name);
          const transfer={source:c.source, since:now-c.days*day, page, businessHours:c.businessHours||null, receipts:c.receipts};
          const runtime={mode:'continuation',transfer,banner,teaser:c.channel==='in-app'&&!banner};
          const segment=await contacts.save(workspace,user,undefined,{name:c.segment,filter:resolve(c.filter)});
          const current=await contacts.transferMembers(workspace.id,segment.id,now,transfer.since,catalog.events);
          const keys=new Set(c.keys);
          // No initial send, including to people who are opted out now but might later opt in.
          for (const {id} of current) {
            const p=await profile.get(workspace.id,id);
            if (p) for(const key of (await identities(workspace.id,id,p))) keys.add(key);
          }
          const hash=digest(JSON.stringify([workspace.id,historyStart,row.id,row.revision,row.subject,row.body,segment.filter,c]));
          if (commit) {
            if (bundle.review?.[c.source]!==hash) invalid('Review the current revision of '+c.name);
            for(const key of keys) await insert.run(workspace.id,row.id,key);
            if (!(await launch.run(JSON.stringify(runtime),segment.id,segment.name,now,now,workspace.id,row.id,row.revision)).changes)
              invalid('The draft changed. Review it again.');
          }
          return {name:c.name,source:c.source,id:row.id,hash,receipts:c.receipts,baseline:current.length,keys:keys.size};
        }));
        if (!commit) throw preview;
        await audit(workspace.id,user,'Continued Intercom campaigns','Outbound',summary.length+' ongoing campaigns with prior recipients excluded');
        return summary;
      });
    } catch(e) { if (e!==preview) throw e; return summary; }
  }
  async function list() {
    return (await active.all()).map(c=>({...c,runtime:JSON.parse(c.runtime)}));
  }
  return { prepare, reason, list };
}
