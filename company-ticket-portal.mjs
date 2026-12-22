export function migrateCompanyTicketPortal(db) {
  db.exec(`
    CREATE UNIQUE INDEX contact_companies_workspace_id ON contact_companies(workspace_id, id);
    CREATE TABLE company_portal_members (
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      company_id INTEGER NOT NULL,
      visibility TEXT NOT NULL CHECK(visibility IN ('own', 'company')),
      PRIMARY KEY(workspace_id, contact_id),
      FOREIGN KEY(workspace_id, contact_id) REFERENCES contacts(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id, company_id) REFERENCES contact_companies(workspace_id, id) ON DELETE CASCADE
    );
    CREATE TABLE company_portal_requests (
      workspace_id INTEGER NOT NULL,
      ticket_id INTEGER NOT NULL,
      company_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL UNIQUE,
      PRIMARY KEY(workspace_id, ticket_id),
      FOREIGN KEY(workspace_id, ticket_id) REFERENCES tickets(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id, company_id) REFERENCES contact_companies(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX company_portal_by_company ON company_portal_requests(workspace_id, company_id, ticket_id);
    CREATE TABLE company_portal_reply_authors (
      message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      FOREIGN KEY(workspace_id, contact_id) REFERENCES contacts(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX company_portal_reply_contact ON company_portal_reply_authors(workspace_id, contact_id);
    CREATE TRIGGER company_portal_revoke_identity AFTER UPDATE OF external_id ON contacts
    WHEN old.external_id IS NOT new.external_id BEGIN
      DELETE FROM company_portal_members WHERE workspace_id = new.workspace_id AND contact_id = new.id;
    END;
  `);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openCompanyTicketPortal(db, transaction, audit) {
  const principals = db.prepare(`SELECT id, name, external_id AS externalId FROM contacts
    WHERE workspace_id = ? AND id = ? AND archived_at IS NULL AND merged_into IS NULL AND external_id IS NOT NULL`);
  const membership = db.prepare(`SELECT p.company_id AS companyId, p.visibility, c.name AS company
    FROM company_portal_members p JOIN contact_companies c ON c.workspace_id = p.workspace_id AND c.id = p.company_id
    JOIN contacts u ON u.id = p.contact_id AND u.workspace_id = p.workspace_id
    WHERE p.workspace_id = ? AND p.contact_id = ? AND u.archived_at IS NULL AND u.merged_into IS NULL AND u.external_id IS NOT NULL`);
  const listCompanies = db.prepare('SELECT id, name FROM contact_companies WHERE workspace_id = ? ORDER BY name COLLATE NOCASE, id');
  const saveMember = db.prepare(`INSERT INTO company_portal_members(workspace_id, contact_id, company_id, visibility) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace_id, contact_id) DO UPDATE SET company_id = excluded.company_id, visibility = excluded.visibility`);
  const removeMember = db.prepare('DELETE FROM company_portal_members WHERE workspace_id = ? AND contact_id = ?');
  const attach = db.prepare('INSERT INTO company_portal_requests(workspace_id, ticket_id, company_id, conversation_id) VALUES (?, ?, ?, ?)');
  const addAuthor = db.prepare('INSERT INTO company_portal_reply_authors(message_id, workspace_id, contact_id) VALUES (?, ?, ?)');
  const records = `FROM tickets t JOIN ticket_types a ON a.id = t.type_id AND a.workspace_id = t.workspace_id
    LEFT JOIN company_portal_requests p ON p.workspace_id = t.workspace_id AND p.ticket_id = t.id AND p.conversation_id = t.conversation_id
    LEFT JOIN conversations c ON c.id = t.conversation_id AND c.workspace_id = t.workspace_id
    WHERE t.workspace_id = $workspace AND a.category = 'customer' AND t.visibility = 'shared'
    AND ((t.contact_id = $contact AND (p.company_id IS NULL OR p.company_id = $company))
      OR (p.company_id = $company AND $companyAccess = 1))`;
  const fields = `t.id, t.title, t.contact_id AS contactId, t.conversation_id AS conversationId,
    c.channel, t.updated_at AS updatedAt, t.created_at AS createdAt, a.name AS type,
    (SELECT json_extract(s.value, '$.label') FROM json_each(a.states) s WHERE json_extract(s.value, '$.key') = t.state) AS state`;
  const readTicket = db.prepare(`SELECT ${fields} ${records} AND t.id = $id`);
  const listTickets = db.prepare(`SELECT t.id, t.title, t.conversation_id AS conversationId, t.updated_at AS updatedAt, 'tickets' AS kind,
    (SELECT json_extract(s.value, '$.label') FROM json_each(a.states) s WHERE json_extract(s.value, '$.key') = t.state) AS state
    ${records} AND instr(lower(t.title), lower($query)) > 0 ORDER BY t.updated_at DESC, t.id DESC LIMIT 100`);
  const conversationScope = `FROM conversations c
    LEFT JOIN company_portal_requests p ON p.workspace_id = c.workspace_id AND p.conversation_id = c.id
    LEFT JOIN tickets t ON t.workspace_id = c.workspace_id AND t.id = p.ticket_id
    LEFT JOIN ticket_types a ON a.workspace_id = t.workspace_id AND a.id = t.type_id
    WHERE c.workspace_id = $workspace AND c.channel = 'chat' AND c.relay_channel IS NULL
    AND ((c.contact_id = $contact AND (p.company_id IS NULL OR p.company_id = $company))
      OR (p.company_id = $company AND $companyAccess = 1 AND t.conversation_id = c.id
      AND t.visibility = 'shared' AND a.category = 'customer'))`;
  const readConversation = db.prepare(`SELECT c.id, c.subject AS title, c.status AS state, c.id AS conversationId,
    c.contact_id AS contactId, c.channel ${conversationScope} AND c.id = $id`);
  const listConversations = db.prepare(`SELECT c.id, c.subject AS title, c.status AS state, c.updated_at AS updatedAt, 'conversations' AS kind
    ${conversationScope} AND instr(lower(c.subject), lower($query)) > 0 ORDER BY c.updated_at DESC, c.id DESC LIMIT 100`);
  const transcript = db.prepare(`SELECT m.sender, m.body, m.created_at AS createdAt, p.contact_id IS NOT NULL AS companyMember FROM (
    SELECT id, sender, body, created_at FROM messages WHERE conversation_id = ? AND sender <> 'note' ORDER BY created_at DESC, id DESC LIMIT 100
    ) m LEFT JOIN company_portal_reply_authors p ON p.message_id = m.id ORDER BY m.created_at, m.id`);
  const access = (workspace, contact) => membership.get(workspace, contact ?? 0);

  async function scope(workspace, contact) {
    const member = await access(workspace, contact);
    if (!member) fail(403, 'This customer account has no portal access.');
    return { workspace, contact, company: member.companyId, companyAccess: Number(member.visibility === 'company') };
  }

  async function read(workspace, contact, type, id) {
    const row = await (type === 'tickets' ? readTicket : readConversation).get({ ...await scope(workspace, contact), id });
    if (!row) fail(404, 'Request not found.');
    return row;
  }

  async function options(workspace, contact) {
    const principal = await principals.get(workspace, contact);
    if (!principal) fail(404, 'Choose an active contact with a signed-in user ID.');
    return { contact: principal, companies: await listCompanies.all(workspace), membership: (await access(workspace, contact)) ?? null };
  }

  return {
    access,
    read,
    messages: row => row.channel === 'chat' ? transcript.all(row.conversationId) : [],
    recordReply: (workspace, contact, message) => addAuthor.run(message, workspace, contact),
    async list(workspace, contact, view, query) {
      const args = { ...await scope(workspace, contact), query };
      const tickets = view === 'conversations' ? [] : (await listTickets.all(args));
      const chats = view === 'tickets' ? [] : (await listConversations.all(args));
      const linked = new Set(tickets.map(row => row.conversationId));
      return [...tickets, ...chats.filter(row => !linked.has(row.id))]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id).slice(0, 100);
    },
    options,
    async grant(workspace, contact, actor, { companyId, visibility }) {
      return transaction(async () => {
        const current = await options(workspace, contact);
        if (companyId === null) await removeMember.run(workspace, contact);
        else {
          if (!['own', 'company'].includes(visibility) || !(current.companies).some(company => company.id === companyId))
            fail(400, 'Choose a company in this workspace and a visibility level.');
          await saveMember.run(workspace, contact, companyId, visibility);
        }
        await audit(workspace, actor, companyId === null ? 'Revoked customer portal access' : 'Granted customer portal access',
          'Contact #' + contact, companyId === null ? '' : `Company #${companyId} · ${visibility}`);
        return options(workspace, contact);
      });
    },
    async share(workspace, contact, ticket, conversation) {
      const member = await access(workspace, contact);
      if (!member || member.visibility !== 'company') fail(403, 'Choose a private request with this customer account.');
      await attach.run(workspace, ticket, member.companyId, conversation);
    },
  };
}
