export const tagKey = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openContactTags(db, transaction) {
  db.function('contact_tag_key', { deterministic: true }, tagKey);
  const find = db.prepare(`SELECT t.id, t.name, t.archived FROM contact_tags t JOIN contact_tag_aliases a
    ON t.workspace_id = a.workspace_id AND t.id = a.tag_id WHERE a.workspace_id = ? AND a.alias = ?`);
  const read = db.prepare('SELECT id, name, archived FROM contact_tags WHERE workspace_id = ? AND id = ?');
  const list = db.prepare('SELECT id, name, archived FROM contact_tags WHERE workspace_id = ? ORDER BY archived, name COLLATE NOCASE, id');
  const aliases = db.prepare(`SELECT a.alias, t.name FROM contact_tag_aliases a JOIN contact_tags t
    ON a.workspace_id = t.workspace_id AND a.tag_id = t.id WHERE a.workspace_id = ?`);
  const aliasesForTag = db.prepare('SELECT alias FROM contact_tag_aliases WHERE workspace_id = ? AND tag_id = ?');
  const insert = db.prepare('INSERT INTO contact_tags(workspace_id, name) VALUES (?, ?) RETURNING id, name, archived');
  const addAlias = db.prepare('INSERT OR IGNORE INTO contact_tag_aliases(workspace_id, alias, tag_id) VALUES (?, ?, ?)');
  const update = db.prepare('UPDATE contact_tags SET name = ?, archived = ? WHERE workspace_id = ? AND id = ? RETURNING id, name, archived');
  const references = db.prepare(`SELECT p.id, p.profile_data AS profileData FROM contacts p WHERE p.workspace_id = ?
    AND EXISTS (
      SELECT 1 FROM json_each(p.profile_data, '$.tags') j JOIN contact_tag_aliases a ON a.alias = contact_tag_key(j.value)
      WHERE a.workspace_id = p.workspace_id AND a.tag_id = ? AND j.type = 'text'
    )`);
  const editProfile = db.prepare('UPDATE contacts SET profile_data = ?, updated_at = ? WHERE workspace_id = ? AND id = ?');
  const profileForTag = db.prepare('SELECT profile_data AS metadata FROM contacts WHERE workspace_id = ? AND id = ?');

  async function create(workspace, name) {
    const existing = await find.get(workspace, tagKey(name));
    if (existing) fail(409, 'This tag name is already in use or reserved by a rename.');
    const tag = await insert.get(workspace, name);
    await addAlias.run(workspace, tagKey(name), tag.id);
    return tag;
  }

  async function normalize(workspace, next, previous = []) { return transaction(async () => {
    const retained = new Set(previous.map(tagKey));
    const labels = new Set();
    for (const submitted of next) {
      const key = tagKey(submitted);
      if (!key) continue;
      const tag = (await find.get(workspace, key)) || (await create(workspace, submitted));
      if (tag.archived && !retained.has(key) && !retained.has(tagKey(tag.name))) fail(409, 'The tag “' + tag.name + '” is archived.');
      labels.add(tag.name);
    }
    return [...labels];
  }); }

  async function change(workspace, id, { name, archived }) {
    return transaction(async () => {
      const current = await read.get(workspace, id);
      if (!current) fail(404, 'Contact tag not found.');
      if (name) {
        const other = await find.get(workspace, tagKey(name));
        if (other && other.id !== id) fail(409, 'This tag name is already in use or reserved by a rename.');
        await addAlias.run(workspace, tagKey(name), id);
        if (name !== current.name) {
          const known = new Set((await aliasesForTag.all(workspace, id)).map(row => row.alias));
          const now = new Date().toISOString();
          for (const row of (await references.all(workspace, id))) {
            const metadata = JSON.parse(row.profileData);
            if (!Array.isArray(metadata.tags)) continue;
            metadata.tags = [...new Set(metadata.tags.map(label => known.has(tagKey(label)) ? name : label))];
            await editProfile.run(JSON.stringify(metadata), now, workspace, row.id);
          }
        }
      }
      return update.get(name || current.name, Number(archived ?? current.archived), workspace, id);
    });
  }

  // The caller applies this together with sequence progression in one write.
  async function applyToContact(workspace, contact, tagId, action, now) { return transaction(async () => {
    const tag = await read.get(workspace, tagId);
    const profile = await profileForTag.get(workspace, contact);
    if (!tag || !profile || (tag.archived && action === 'add')) return 'tag_unavailable';
    const metadata = JSON.parse(profile.metadata);
    const current = Array.isArray(metadata.tags) ? metadata.tags : [];
    const keys = new Set((await aliasesForTag.all(workspace, tagId)).map(row => row.alias));
    const rest = current.filter(label => !keys.has(tagKey(label)));
    if (action === 'add' && rest.length === current.length) {
      if (rest.length >= 40) return 'tag_limit';
      metadata.tags = [...rest, tag.name];
    } else if (action === 'remove' && rest.length !== current.length) {
      metadata.tags = rest;
    } else return null;
    await editProfile.run(JSON.stringify(metadata), new Date(now).toISOString(), workspace, contact);
    return null;
  }); }

  return {
    normalize, change, applyToContact,
    byName: (workspace, name) => find.get(workspace, tagKey(name)),
    read: (workspace, id) => read.get(workspace, id),
    tagged: async (workspace, id) => (await references.all(workspace, id)).map(row => row.id),
    add: (workspace, name) => transaction(async () => create(workspace, name)),
    list: workspace => list.all(workspace),
    aliases: async workspace => new Map((await aliases.all(workspace)).map(row => [row.alias, row.name])),
  };
}
