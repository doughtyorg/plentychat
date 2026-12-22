export function migrateHistoricalImport(db) {
  db.exec(`
    CREATE TABLE historical_cases (
      id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, source TEXT NOT NULL, external_id TEXT NOT NULL, conversation_id INTEGER NOT NULL,
      UNIQUE(workspace_id,source,external_id),
      FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
    );
    CREATE TABLE historical_messages (
      case_id INTEGER NOT NULL REFERENCES historical_cases(id) ON DELETE CASCADE,
      external_id TEXT NOT NULL, message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      PRIMARY KEY(case_id,external_id)
    );
  `);
}

function fail(status,message) { throw Object.assign(new Error(message),{status}); }

function field(input,name,max) {
  const value=typeof input==='string'?input.trim():'';
  if (!value || value.length>max) fail(400,`Enter ${name} of up to ${max} characters.`);
  return value;
}

function timestamp(input) {
  const time=typeof input==='string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(input) ? Date.parse(input) : NaN;
  if (!Number.isFinite(time)) fail(400,'Enter a timestamp with its time zone.');
  return new Date(time).toISOString();
}

function plan(input) {
  const source=field(input?.source,'a source label',60);
  if (!/^[a-zA-Z0-9_-]+$/.test(source)) fail(400,'Use letters, digits, hyphens or underscores for the source label.');
  if (!Array.isArray(input?.cases) || !input.cases.length || input.cases.length>100) fail(400,'Provide between 1 and 100 cases.');
  const ids=new Set();
  const cases=input.cases.map(entry=>{
    const id=field(entry?.id,'a case ID',160);
    if (ids.has(id)) fail(400,'Include each case ID once per import.');
    ids.add(id);
    const status=entry.status||'resolved';
    if (!['open','waiting','resolved'].includes(status)) fail(400,'Use open, waiting, or resolved for the case status.');
    if (!Array.isArray(entry.messages)||!entry.messages.length||entry.messages.length>250) fail(400,'Include 1 to 250 messages per case.');
    const messages=new Set();
    const timeline=entry.messages.map(message=>{
      const sourceId=field(message?.id,'a message ID',160);
      if (messages.has(sourceId)) fail(400,'Include each message ID once per case.');
      messages.add(sourceId);
      if (!['customer','agent','note'].includes(message.sender)) fail(400,'Choose customer, agent, or note for each message.');
      return { id:sourceId,sender:message.sender,body:field(message.body,'a message',4000),at:timestamp(message.at) };
    }).sort((a,b)=>a.at.localeCompare(b.at));
    const contact=entry.contact;
    const email=typeof contact?.email==='string'?contact.email.trim():'';
    if (email && (email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) fail(400,'Enter a valid email address.');
    const last=timeline.at(-1).at;
    const updatedAt=entry.updatedAt?timestamp(entry.updatedAt):last;
    if (updatedAt<last) fail(400,'The case update cannot be earlier than its latest imported message.');
    return { id,status,updatedAt,contact:{name:field(contact?.name,'a contact name',80),email,
      externalId:field(contact?.id,'a contact ID',110)},subject:field(entry.subject,'a case subject',160),timeline };
  });
  return { source,cases };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ contacts: ReturnType<typeof import('./contacts.mjs').openContacts>, createThread: (...args: any[]) => Promise<any>, insertMessage: (...args: any[]) => Promise<any>, mask: ReturnType<typeof import('./conversation-redaction.mjs').openConversationRedaction>['text'], setStatus: (...args: any[]) => Promise<any> }} options2
 */
export function openHistoricalImport(db,transaction,{contacts,createThread,insertMessage,setStatus,mask}) {
  const findCase=db.prepare(`SELECT h.id AS caseId,c.id,c.contact_id AS contactId,c.status,c.assignee_id AS assignee,c.updated_at AS updatedAt
    FROM historical_cases h JOIN conversations c ON c.id=h.conversation_id WHERE h.workspace_id=? AND h.source=? AND h.external_id=?`);
  const addCase=db.prepare('INSERT INTO historical_cases(workspace_id,source,external_id,conversation_id) VALUES (?,?,?,?) RETURNING id');
  const findMessage=db.prepare(`SELECT m.sender,m.body,m.created_at AS at FROM historical_messages h JOIN messages m ON m.id=h.message_id
    WHERE h.case_id=? AND h.external_id=?`);
  const addMessage=db.prepare('INSERT INTO historical_messages(case_id,external_id,message_id) VALUES (?,?,?)');
  const newest=db.prepare('SELECT MAX(created_at) AS at FROM messages WHERE conversation_id=?');
  const reference=db.prepare('SELECT source,external_id AS id FROM historical_cases WHERE workspace_id=? AND conversation_id=? ORDER BY id');

  async function run(workspace,input) {
    const { source,cases }=plan(input);
    return transaction(async ()=>{
      const results=[];
      for (const entry of cases) {
        let previous=await findCase.get(workspace,source,entry.id);
        const externalId='import:'+source+':'+entry.contact.externalId;
        const knownContact=await contacts.findExternal(workspace,externalId);
        if (previous && previous.contactId!==knownContact) fail(409,'An imported case cannot change contact. Merge the profiles separately.');
        const contact=knownContact||(await contacts.createContact(workspace,{ name:entry.contact.name,email:entry.contact.email,externalId,
          customerSince:entry.timeline[0].at,metadata:{role:'User'} }));
        const created=!previous;
        if (!previous) {
          const id=await createThread(workspace,contact,entry.subject,'open',null,entry.timeline[0].at);
          const caseId=(await addCase.get(workspace,source,entry.id,id)).id;
          previous={id,caseId,status:'open',assignee:null,updatedAt:entry.timeline[0].at};
        }
        let last=(await newest.get(previous.id)).at;
        let added=0;
        for (const message of entry.timeline) {
          const known=await findMessage.get(previous.caseId,message.id);
          if (known) {
            const sameBody = known.body === message.body || known.body === (await mask(workspace, message.body));
            if (known.sender!==message.sender||!sameBody||known.at!==message.at)
              fail(409,'A previously imported message changed. Use a new message ID for new content.');
            continue;
          }
          if (last && message.at<last) fail(409,'The delta must append messages in chronological order.');
          const localId=await insertMessage(previous.id,message.sender,null,message.body,message.at);
          await addMessage.run(previous.caseId,message.id,localId);
          last=message.at;
          added++;
        }
        if (created||entry.updatedAt>=previous.updatedAt&&(added||entry.updatedAt>previous.updatedAt)) await setStatus(previous,entry.status,entry.updatedAt);
        results.push({ caseId:entry.id,conversationId:previous.id,created,added,skipped:entry.timeline.length-added });
      }
      return { source,results };
    });
  }
  return { run, reference:(workspace,id)=>reference.all(workspace,id) };
}
