const samples = [
  'How do I get started?',
  'What’s included in each plan?',
  'Can I try the service before I pay?',
  'How can I update my billing details?',
  'Where can I find a copy of my invoice?',
  'I can’t sign in. How do I reset my password?',
  'Can I cancel my subscription at any time?',
  'What’s your refund policy?',
  'Can I invite someone else to my account?',
  'How can I reach a person on your support team?',
];

function key(question) {
  return question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function words(text) {
  return new Set(key(text).split(' ').filter(word => word.length > 2));
}

// Two suggestions that share most of their words test the same thing.
function similar(a, b) {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / Math.max(1, Math.min(a.size, b.size)) >= 0.75;
}

// Openings that carry no question: a greeting, a line addressed to the team, or a pleasantry.
const opening = [
  /^(?:hi|hello|hey|hiya|dear|greetings|good (?:morning|afternoon|evening|day))\b[^\n.!?]{0,40}?(?:[,.!:–—-]+\s*|\n\s*)/iu,
  // A line addressed to someone, such as "Dan," or "Acme support team:".
  /^(?!(?:yes|no|ok|okay|sure|thanks|thank|also|and|but|so)\b)(?:[\p{Lu}][\p{L}'’&.-]*\s*){1,4}(?:team|support|folks|all|everyone)?\s*[,:–—-]\s+/iu,
  /^how are you(?: doing)?(?: today)?[?!.,]*\s*/i,
  /^i hope [^.!?\n]{0,60}[.!,]?\s*/i,
  /^(?:thanks|thank you)(?: so much| again)?(?: for [^.!?\n]*)?[.!,]\s*/i,
  /^my name is [^.!?\n]{1,120}[.!]\s*/i,
  /^(?:this is|i am|i'm) [^.!?\n]{1,80}(?:\bfrom|\bwith|\bof|\bowner|\bfounder)[^.!?\n]*[.!,]\s*/i,
];

// A question that only makes sense next to an earlier message or an attachment.
const dependent = new RegExp([
  String.raw`^(?:yes|no|yeah|yep|nope|ok(?:ay)?|sure|great|perfect|also|and|but|so|then|re|fw|fwd)\b`,
  String.raw`^(?:is|was|does|did|can|could|will|would|what(?:'s| is)?|why|how) (?:this|that|it)\b`,
  String.raw`\b(?:follow(?:ing)?[ -]up|any updates?|have you had a chance|did you (?:get|see|receive)|as (?:i )?mentioned)\b`,
  String.raw`\b(?:my|the|your|our) (?:last|previous|earlier|above|below|prior) (?:message|email|question|reply|request)\b`,
  String.raw`\b(?:see|check|the|on the) (?:below|above|attached)\b|\b(?:the|this) (?:attached|attachment|screenshot|image|photo|picture)\b`,
  // Complaints and rhetorical questions have no answer to test.
  String.raw`\bever going to\b|\bwhat(?:'s| is) wrong with\b|\bwhy (?:is|does|do|has) no ?(?:one|body)\b`,
].join('|'), 'i');

/**
 * @param {{ mask: (...args: any[]) => Promise<any> }} options1
 */
export async function inboxQuestion(body, { name = '', store = '', mask = text => text } = {}) {
  // Keep the customer's own opening, never a signature or quoted thread.
  let text = String(body || '').split(/\n\s*(?:>|On .{6,120}wrote:|From:|-{3,}\s*Original Message|Sent from my |Get Outlook)/i, 1)[0];
  text = text.replace(/[*_`#]+/g, '').replace(/[ \t]+/g, ' ').trim();
  for (let changed = true; changed;) {
    changed = false;
    for (const pattern of opening) {
      const next = text.replace(pattern, '').trim();
      if (next !== text && next.length >= 10) {
        text = next;
        changed = true;
      }
    }
  }
  // Include follow-on questions from the opening paragraph, up to a readable length.
  const head = text.slice(0, 320);
  const end = Math.max(head.lastIndexOf('?'), head.lastIndexOf('？'));
  if (end < 0) return '';
  const question = head.slice(0, end + 1).replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').replace(/\?{2,}/g, '?').trim();
  // Skip identifying details instead of turning them into preselected prompts.
  if (question.length < 12 || words(question).size < 3 || !/\p{L}/u.test(question) || (await mask(question)) !== question ||
      dependent.test(question) ||
      /@|https?:|www\.|\d{3}|#\w|\[REDACTED\]|\[CARD |\b(?:my name is|my address is)\b/i.test(question)) return '';
  const normalized = ' ' + key(question) + ' ';
  if ([name, store].some(value => value && normalized.includes(' ' + key(value) + ' '))) return '';
  return question[0].toUpperCase() + question.slice(1);
}

function topicQuestion(title) {
  if (/[?？]$/.test(title)) return title;
  const topic = title.replace(/^how to /i, '').replace(/\byour\b/gi, 'my').replace(/\.$/, '');
  if (topic && (/^how to /i.test(title) || /^(?:add|cancel|change|connect|create|edit|find|manage|reset|set up|track|update|use) /i.test(topic))) {
    return `How do I ${topic[0].toLowerCase()}${topic.slice(1)}?`;
  }
  return '';
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {{ aiAgents: ReturnType<typeof import('./ai-agents.mjs').openAiAgents>, aiKnowledge: ReturnType<typeof import('./ai-knowledge.mjs').openAiKnowledge>, conversationRedaction: ReturnType<typeof import('./conversation-redaction.mjs').openConversationRedaction> }} options1
 */
export function openAiTestQuestions(db, { aiAgents, aiKnowledge, conversationRedaction }) {
  // Bound the sample even for large imported inboxes. Only threads the customer started count, and only
  // what they wrote before anyone answered, so a reply to an email or a follow-up never becomes a prompt.
  const recent = db.prepare(`
    WITH threads AS (
      SELECT c.id, c.updated_at, p.name, p.store FROM conversations c
      JOIN contacts p ON p.id = c.contact_id AND p.workspace_id = c.workspace_id
      WHERE c.workspace_id = ? AND p.archived_at IS NULL
      ORDER BY c.updated_at DESC, c.id ASC LIMIT 400
    )
    SELECT t.id, t.name, t.store, m.sender, substr(m.body, 1, 1200) AS body
    FROM threads t JOIN messages m ON m.id IN (
      SELECT id FROM messages WHERE conversation_id = t.id AND sender IN ('customer', 'agent') ORDER BY id LIMIT 4
    )
    ORDER BY t.updated_at DESC, t.id ASC, m.id
  `);
  const qa = db.prepare(`
    SELECT d.question FROM ai_source_documents d JOIN ai_sources s ON s.id = d.source_id
    WHERE d.workspace_id = ? AND d.agent_id = ? AND d.visibility = 'public'
      AND s.kind = 'qa' AND s.enabled = 1 AND s.status = 'ready'
    ORDER BY d.id DESC LIMIT 25
  `);

  return async function testQuestions(workspace) {
    const agent = await aiAgents.getAgent(workspace);
    const mask = text => conversationRedaction.text(agent.workspaceId, text);
    const inbox = new Map();
    const answered = new Set();
    const used = new Set();
    for (const row of (await recent.all(agent.workspaceId))) {
      if (row.sender !== 'customer') {
        answered.add(row.id);
        continue;
      }
      if (answered.has(row.id) || used.has(row.id)) continue;
      const question = await inboxQuestion(row.body, { name: row.name, store: row.store, mask });
      if (!question) continue;
      used.add(row.id);
      const id = key(question);
      const item = inbox.get(id) || { question, count: 0 };
      item.count++;
      inbox.set(id, item);
    }
    const ranked = [...inbox.values()].sort((a, b) => b.count - a.count).map(item => item.question);
    const questions = new Map();
    const chosen = [];
    async function add(source, candidates, limit = 10) {
      for (const text of candidates) {
        if (questions.size >= 10 || !limit) break;
        const question = (await mask(text)).trim();
        const id = key(question);
        const set = words(question);
        if (!id || questions.has(id) || (set.size && chosen.some(other => similar(set, other)))) continue;
        questions.set(id, { question, source });
        if (set.size) chosen.push(set);
        limit--;
      }
    }
    const pairs = (await qa.all(agent.workspaceId, agent.id)).map(row => row.question);
    const topics = (await aiKnowledge.testTopics(agent)).map(topicQuestion).filter(Boolean);
    await add('Inbox', ranked, 6);
    await add('Q&A', pairs, 2);
    await add('Starter', agent.starterQuestions, 1);
    await add('Help Center', topics, 1);
    await add('Inbox', ranked);
    await add('Q&A', pairs);
    await add('Starter', agent.starterQuestions);
    await add('Help Center', topics);
    await add('Sample', samples);
    return [...questions.values()];
  };
}
