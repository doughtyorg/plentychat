import { parseDocument, DomUtils } from 'htmlparser2';
import { tokenHash, tokenPattern } from './accounts.mjs';
import { helpLocalePattern, renderArticle, richArticleBody } from './public/article-content.js';
import { mapInOrder } from './in-order.mjs';

const contentPattern = /\{\{content:([a-z0-9][a-z0-9-]{0,59})\}\}/g;
const keyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const evidenceWindow = 20 * 60 * 1000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function text(value, max, name) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400, `Enter ${name} of up to ${max} characters.`);
  return value.trim();
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openKnowledgeTools(db, transaction) {
  const get = db.prepare('SELECT key,label,value,overrides,revision FROM kb_dynamic_content WHERE workspace_id=? AND key=?');
  const list = db.prepare('SELECT key,label,value,overrides,revision FROM kb_dynamic_content WHERE workspace_id=? ORDER BY label COLLATE NOCASE,key');
  const add = db.prepare(`INSERT INTO kb_dynamic_content(workspace_id,key,label,value,overrides) VALUES (?,?,?,?,?)
    ON CONFLICT DO NOTHING RETURNING revision`);
  const update = db.prepare(`UPDATE kb_dynamic_content SET label=?,value=?,overrides=?,revision=revision+1 WHERE workspace_id=? AND key=?`);
  const hasCenter = db.prepare('SELECT 1 FROM kb_centers WHERE workspace_id=? AND id=?');
  const centerBySlug = db.prepare('SELECT id FROM kb_centers WHERE workspace_id=? AND slug=?');
  const expired = db.prepare('DELETE FROM kb_messenger_search_sessions WHERE expires_at<=?');
  const remember = db.prepare(`INSERT INTO kb_messenger_search_sessions(workspace_id,visitor_key,center_id,term,expires_at) VALUES(?,?,?,?,?)
    ON CONFLICT(workspace_id,visitor_key) DO UPDATE SET center_id=excluded.center_id,term=excluded.term,expires_at=excluded.expires_at`);
  const searchSession = db.prepare(`DELETE FROM kb_messenger_search_sessions WHERE workspace_id=? AND visitor_key=? AND expires_at>?
    RETURNING center_id AS centerId,term`);
  const attach = db.prepare(`INSERT INTO kb_search_conversations(workspace_id,conversation_id,center_id,term,linked_at)
    VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`);
  const termEvidence = db.prepare(`SELECT c.id,c.subject,p.name,c.channel,max(k.linked_at) AS at FROM kb_search_conversations k
    JOIN conversations c ON c.id=k.conversation_id AND c.workspace_id=k.workspace_id JOIN contacts p ON p.id=c.contact_id
    WHERE k.workspace_id=? AND k.term=? AND k.linked_at>=? GROUP BY c.id,p.id ORDER BY at DESC,c.id LIMIT 20`);
  const cardEvidence = db.prepare(`SELECT c.id,c.subject,p.name,c.channel,max(m.created_at) AS at FROM conversations c JOIN contacts p ON p.id=c.contact_id
    JOIN messages m ON m.conversation_id=c.id JOIN json_each(m.articles) a
    WHERE c.workspace_id=? AND m.created_at>=? AND json_extract(a.value,'$.id')=? GROUP BY c.id,p.id ORDER BY at DESC,c.id LIMIT 20`);

  const valueRow = row => ({ ...row, overrides: JSON.parse(row.overrides) });
  const read = async (workspace, key) => {
    const row = await get.get(workspace, key);
    if (!row) fail(404, 'This dynamic value is unavailable.');
    return valueRow(row);
  };

  async function save(workspace, existing, input) {
    const name = input?.key;
    if (typeof name !== 'string' || name.length > 60 || !keyPattern.test(name) || (existing && name !== existing))
      fail(400, 'Use a unique key with lowercase letters, digits and hyphens.');
    const label = text(input.label, 100, 'a label');
    const value = text(input.value, 1000, 'a reusable value');
    const rules = input.overrides ?? [];
    if (!Array.isArray(rules) || rules.length > 30) fail(400, 'Use up to 30 center or language overrides.');
    const conditions = new Set();
    const overrides = (await mapInOrder(rules, async rule => {
      if (!rule || Array.isArray(rule) || typeof rule !== 'object') fail(400, 'Add a valid override.');
      const { centerId = null, locale = null } = rule;
      if (centerId !== null && (!Number.isSafeInteger(centerId) || !(await hasCenter.get(workspace, centerId)))) fail(400, 'Choose a Help Center from this workspace.');
      if (locale !== null && (typeof locale !== 'string' || !helpLocalePattern.test(locale))) fail(400, 'Choose a language code such as en or es.');
      const checksum = JSON.stringify([centerId, locale]);
      if (checksum === '[null,null]' || conditions.has(checksum)) fail(400, 'Choose a distinct Help Center or language override.');
      conditions.add(checksum);
      return { centerId, locale, value: text(rule.value, 1000, 'an override value') };
    }));
    return transaction(async () => {
      if (existing) {
        const previous = await read(workspace, existing);
        if (previous.revision !== input.revision) fail(412, 'This dynamic value changed. Reload it before editing.');
        await update.run(label, value, JSON.stringify(overrides), workspace, existing);
      } else if (!(await add.get(workspace, name, label, value, JSON.stringify(overrides)))) fail(409, 'This dynamic content key is already in use.');
      return read(workspace, name);
    });
  }

  async function resolve(workspace, centerId, locale, body) {
    if (!body?.includes('{{content:')) return body;
    const cache = new Map();
    const value = async key => {
      if (cache.has(key)) return cache.get(key);
      const record = await get.get(workspace, key);
      let result;
      if (record) {
        const { value, overrides } = valueRow(record);
        const scores = [[centerId, locale], [centerId, null], [null, locale]];
        result = scores.map(([center, language]) => overrides.find(rule => rule.centerId === center && rule.locale === language)?.value)
          .find(override => override !== undefined) ?? value;
      }
      cache.set(key, result);
      return result;
    };
    const parsed = parseDocument(renderArticle(body));
    // The values every placeholder in the text needs, looked up first, then filled in.
    const values = new Map();
    async function load(nodes) {
      for (const node of nodes) {
        if (node.type === 'text') {
          for (const [, key] of node.data.matchAll(contentPattern)) if (!values.has(key)) values.set(key, await value(key));
        } else if (node.children && !['pre','code'].includes(node.name)) await load(node.children);
      }
    }
    function fill(nodes) {
      for (const node of nodes) {
        if (node.type === 'text') node.data = node.data.replace(contentPattern, (original, key) => values.get(key) ?? original);
        else if (node.children && !['pre','code'].includes(node.name)) fill(node.children);
      }
    }
    await load(parsed.children);
    fill(parsed.children);
    return richArticleBody(DomUtils.getInnerHTML(parsed, { encodeEntities: 'utf8' }));
  }

  async function searchMiss(workspace, slug, term, visitor, now = Date.now()) { return transaction(async () => {
    if (!tokenPattern.test(visitor || '') || typeof term !== 'string') return;
    const normalized = term.trim().toLowerCase();
    if (!normalized || normalized.length > 150 || /[@\d]{3,}|@/.test(normalized)) return;
    const center = await centerBySlug.get(workspace, slug);
    if (!center) return;
    await expired.run(now);
    await remember.run(workspace, tokenHash(visitor), center.id, normalized, now + evidenceWindow);
  }); }

  async function linkSearch(workspace, conversation, visitor, now = Date.now()) {
    if (!tokenPattern.test(visitor || '')) return false;
    return transaction(async () => {
      const search = await searchSession.get(workspace, tokenHash(visitor), now);
      return Boolean(search && (await attach.run(workspace, conversation, search.centerId, search.term, new Date(now).toISOString())).changes);
    });
  }

  return { save, resolve, searchMiss, linkSearch, list: async workspace => (await list.all(workspace)).map(valueRow),
    evidenceForArticle: (workspace, article, since) => cardEvidence.all(workspace, since, article),
    evidenceForTerm: (workspace, term, since) => termEvidence.all(workspace, term, since) };
}
