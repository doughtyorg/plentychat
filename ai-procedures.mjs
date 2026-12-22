import { tokenize } from './ai-retrieval.mjs';

const MAX_PROCEDURES_PER_AGENT = 40;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function wsId(workspace) {
  const id = workspace && typeof workspace === 'object' ? workspace.id : Number(workspace);
  if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Workspace not found.');
  return id;
}

function parseKeywords(raw) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,\n]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = item.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

function parseJsonList(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ aiAgents: ReturnType<typeof import('./ai-agents.mjs').openAiAgents>, inboxTeams: ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>, audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'] }} options2
 */
export function openAiProcedures(db, transaction, {
  aiAgents,
  inboxTeams = null,
  audit = null,
}) {
  const listStmt = db.prepare(`
    SELECT p.id, p.workspace_id AS workspaceId, p.agent_id AS agentId, p.name,
      p.trigger_description AS triggerDescription, p.trigger_keywords_json AS triggerKeywordsJson,
      p.steps_text AS stepsText, p.target_team_id AS targetTeamId, t.name AS targetTeamName,
      p.enabled, p.priority, p.created_at AS createdAt, p.updated_at AS updatedAt
    FROM ai_procedures p
    LEFT JOIN inbox_teams t ON t.id = p.target_team_id AND t.workspace_id = p.workspace_id
    WHERE p.workspace_id = ? AND p.agent_id = ?
    ORDER BY p.enabled DESC, p.priority DESC, p.id DESC
  `);

  const getStmt = db.prepare(`
    SELECT p.id, p.workspace_id AS workspaceId, p.agent_id AS agentId, p.name,
      p.trigger_description AS triggerDescription, p.trigger_keywords_json AS triggerKeywordsJson,
      p.steps_text AS stepsText, p.target_team_id AS targetTeamId, t.name AS targetTeamName,
      p.enabled, p.priority, p.created_at AS createdAt, p.updated_at AS updatedAt
    FROM ai_procedures p
    LEFT JOIN inbox_teams t ON t.id = p.target_team_id AND t.workspace_id = p.workspace_id
    WHERE p.workspace_id = ? AND p.id = ?
  `);

  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM ai_procedures WHERE workspace_id = ? AND agent_id = ?');

  const insertStmt = db.prepare(`
    INSERT INTO ai_procedures (
      workspace_id, agent_id, name, trigger_description, trigger_keywords_json,
      steps_text, target_team_id, enabled, priority, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateStmt = db.prepare(`
    UPDATE ai_procedures
    SET name = ?, trigger_description = ?, trigger_keywords_json = ?, steps_text = ?,
      target_team_id = ?, enabled = ?, priority = ?, updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `);

  const deleteStmt = db.prepare('DELETE FROM ai_procedures WHERE workspace_id = ? AND id = ?');

  function serialize(row) {
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      name: row.name,
      triggerDescription: row.triggerDescription,
      triggerKeywords: parseJsonList(row.triggerKeywordsJson),
      stepsText: row.stepsText,
      targetTeamId: row.targetTeamId ?? null,
      targetTeamName: row.targetTeamName ?? null,
      enabled: Boolean(row.enabled),
      priority: row.priority,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async function validateInput(workspaceId, input, existing = null) {
    const name = String(input?.name ?? existing?.name ?? '').trim();
    if (!name || name.length > 120) fail(400, 'Procedure name must be between 1 and 120 characters.');

    const triggerDescription = String(input?.triggerDescription ?? existing?.triggerDescription ?? '').trim();
    if (!triggerDescription || triggerDescription.length > 500) {
      fail(400, 'Trigger description must be between 1 and 500 characters.');
    }

    const triggerKeywords = input?.triggerKeywords !== undefined
      ? parseKeywords(input.triggerKeywords)
      : (existing ? parseJsonList(existing.triggerKeywordsJson) : []);

    const stepsText = String(input?.stepsText ?? existing?.stepsText ?? '').trim();
    if (!stepsText || stepsText.length > 4000) {
      fail(400, 'Procedure steps must be between 1 and 4,000 characters.');
    }

    let targetTeamId = existing?.targetTeamId ?? null;
    if (input?.targetTeamId !== undefined) {
      if (input.targetTeamId === null || input.targetTeamId === '') {
        targetTeamId = null;
      } else {
        const parsed = Number(input.targetTeamId);
        if (!Number.isSafeInteger(parsed) || parsed < 1 || (inboxTeams && !(await inboxTeams.name(workspaceId, parsed)))) {
          fail(400, 'Select a valid target escalation team.');
        }
        targetTeamId = parsed;
      }
    }

    const enabled = input?.enabled === undefined ? Boolean(existing?.enabled ?? true) : Boolean(input.enabled);
    const rawPriority = input?.priority !== undefined ? Number(input.priority) : (existing?.priority ?? 0);
    const priority = Number.isSafeInteger(rawPriority) ? Math.max(-10, Math.min(100, rawPriority)) : 0;

    return { name, triggerDescription, triggerKeywords, stepsText, targetTeamId, enabled, priority };
  }

  async function list(workspace) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const procedures = (await listStmt.all(id, agent.id)).map(serialize);
    const teams = inboxTeams ? (await inboxTeams.list(id)).map(t => ({ id: t.id, name: t.name })) : [];
    return { procedures, teams };
  }

  async function create(workspace, actorId, input) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    if ((await countStmt.get(id, agent.id)).n >= MAX_PROCEDURES_PER_AGENT) {
      fail(409, `AI Agent supports at most ${MAX_PROCEDURES_PER_AGENT} procedures per workspace.`);
    }
    const fields = await validateInput(id, input);
    const now = new Date().toISOString();
    const created = transaction(async () => {
      const procId = Number((await insertStmt.run(
        id,
        agent.id,
        fields.name,
        fields.triggerDescription,
        JSON.stringify(fields.triggerKeywords),
        fields.stepsText,
        fields.targetTeamId,
        fields.enabled ? 1 : 0,
        fields.priority,
        now,
        now,
      )).lastInsertRowid);
      if (audit && actorId != null) {
        await audit(id, actorId, 'Created AI procedure', fields.name, '');
      }
      return serialize(await getStmt.get(id, procId));
    });
    return created;
  }

  async function update(workspace, actorId, procId, input) {
    const id = wsId(workspace);
    const existing = await getStmt.get(id, procId);
    if (!existing) fail(404, 'AI procedure not found.');
    const fields = await validateInput(id, input, existing);
    const now = new Date().toISOString();
    return transaction(async () => {
      await updateStmt.run(
        fields.name,
        fields.triggerDescription,
        JSON.stringify(fields.triggerKeywords),
        fields.stepsText,
        fields.targetTeamId,
        fields.enabled ? 1 : 0,
        fields.priority,
        now,
        id,
        procId,
      );
      if (audit && actorId != null) {
        await audit(id, actorId, 'Updated AI procedure', fields.name, '');
      }
      return serialize(await getStmt.get(id, procId));
    });
  }

  async function remove(workspace, actorId, procId) {
    const id = wsId(workspace);
    const existing = await getStmt.get(id, procId);
    if (!existing) fail(404, 'AI procedure not found.');
    return transaction(async () => {
      if ((await db.prepare('SELECT 1 FROM ai_actions WHERE workspace_id = ? AND procedure_id = ?').get(id, procId))) {
        fail(409, 'Detach actions from this procedure before deleting it.');
      }
      await deleteStmt.run(id, procId);
      if (audit && actorId != null) {
        await audit(id, actorId, 'Deleted AI procedure', existing.name, '');
      }
      return { deleted: true, id: procId };
    });
  }

  function keywordPattern(keyword) {
    const clean = String(keyword || '').trim().toLowerCase();
    if (!clean) return null;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?:s|es|ed|ing)?(?![\\p{L}\\p{N}])`, 'u');
  }

  async function match(workspace, messagesOrQuery, { agentId = null, limit = 3 } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const targetAgentId = agentId || agent.id;
    const procedures = (await listStmt.all(id, targetAgentId)).map(serialize).filter(p => p.enabled);
    if (!procedures.length) return [];

    let fullText = '';
    let latestUserText = '';
    if (typeof messagesOrQuery === 'string') {
      fullText = messagesOrQuery;
      latestUserText = messagesOrQuery;
    } else if (Array.isArray(messagesOrQuery)) {
      const userMsgs = messagesOrQuery
        .filter(m => m && (m.role === 'user' || m.sender === 'customer'))
        .map(m => String(m.content ?? m.body ?? '').trim())
        .filter(Boolean);
      fullText = userMsgs.join(' ');
      latestUserText = userMsgs.at(-1) || '';
    }
    const lowerFull = fullText.toLowerCase();
    const lowerLatest = latestUserText.toLowerCase();
    const fullTokens = new Set(tokenize(fullText));
    const latestTokens = new Set(tokenize(latestUserText));
    if (!fullTokens.size && !lowerFull) return [];

    const scored = [];
    for (const proc of procedures) {
      let score = 0;
      for (const kw of proc.triggerKeywords) {
        // Whole words only, so "order" matches "orders" but not "border" or "reorder".
        const pattern = keywordPattern(kw);
        if (!pattern) continue;
        if (pattern.test(lowerLatest)) score += 6;
        else if (pattern.test(lowerFull)) score += 3;
      }
      const descTokens = new Set(tokenize(`${proc.name} ${proc.triggerDescription}`));
      for (const tok of descTokens) {
        if (latestTokens.has(tok)) score += 1.5;
        else if (fullTokens.has(tok)) score += 0.75;
      }
      if (score >= 1.5) {
        scored.push({ proc, score: score + proc.priority * 0.05 });
      }
    }

    scored.sort((a, b) => b.score - a.score || b.proc.priority - a.proc.priority || b.proc.id - a.proc.id);
    return scored.slice(0, Math.max(1, Math.min(5, limit))).map(item => item.proc);
  }

  return { list, create, update, remove, match };
}
