const audiences = ['visitor', 'customer'];
const cardIds = new Set(['help', 'chat', 'messages', 'tickets', 'survey', 'checklist', 'news']);
// As in Intercom's Messenger there is no Chat tab: Home is always in the tab bar, and conversations open from
// Home and Messages. A layout's landing is still 'home' or 'chat' (straight to the conversation).
const spaceIds = new Set(['home', 'messages', 'tickets', 'help', 'survey', 'checklist', 'news']);
// Until a workspace customizes Home, it offers "Send us a message" and "Search help articles", like Intercom's.
const defaultAudience = { enabled: false, title: '', cards: ['chat', 'help'] };

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

// Layouts saved while the Messenger had a Chat tab list 'chat': Home takes its place unless it's listed already.
function currentLayout(layout) {
  if (!Array.isArray(layout?.spaces) || !layout.spaces.includes('chat')) return layout;
  const spaces = layout.spaces.includes('home') ? layout.spaces.filter(space => space !== 'chat')
    : layout.spaces.map(space => space === 'chat' ? 'home' : space);
  return { ...layout, spaces };
}

function validate(input) {
  if (typeof input?.enabled !== 'boolean' || typeof input.title !== 'string' || input.title.trim().length > 90)
    fail(400, 'Use a welcome heading of up to 90 characters.');
  if (!Array.isArray(input.cards) || input.cards.length > cardIds.size
      || input.cards.some(card => !cardIds.has(card)) || new Set(input.cards).size !== input.cards.length)
    fail(400, 'Choose each Home card at most once.');
  if (input.enabled && (!input.title.trim() || !input.cards.length))
    fail(400, 'Add a welcome heading and at least one card before customizing Home.');
  const layout = currentLayout(input.layout);
  if (layout != null && (!Array.isArray(layout.spaces) || layout.spaces.length > spaceIds.size ||
      !layout.spaces.includes('home') || new Set(layout.spaces).size !== layout.spaces.length ||
      layout.spaces.some(space => !spaceIds.has(space)) || !['home','chat'].includes(layout.landing)))
    fail(400, 'Give each Messenger space one position and keep Home available.');
  return { enabled: input.enabled, title: input.title.trim(), cards: input.cards,
    ...(layout && { layout: { spaces: layout.spaces, landing: layout.landing } }) };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openMessengerHome(db, transaction) {
  const read = db.prepare('SELECT config,revision FROM workspace_messenger_home WHERE workspace_id=?');
  const write = db.prepare(`INSERT INTO workspace_messenger_home(workspace_id,config) VALUES(?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET config=excluded.config,revision=revision+1 RETURNING revision`);

  async function settings(workspace) {
    const row = await read.get(workspace);
    if (!row) return { visitor: defaultAudience, customer: defaultAudience, revision: 0 };
    const config = JSON.parse(row.config);
    for (const audience of audiences) if (config[audience]?.layout)
      config[audience] = { ...config[audience], layout: currentLayout(config[audience].layout) };
    return { ...config, revision: row.revision };
  }

  async function save(workspace, input) {
    const config = Object.fromEntries(audiences.map(audience => [audience, validate(input?.[audience])]));
    return transaction(async () => {
      if ((await settings(workspace)).revision !== input.revision) fail(412, 'Home settings changed. Reopen them before editing.');
      const { revision } = await write.get(workspace, JSON.stringify(config));
      return { ...config, revision };
    });
  }

  async function widget(workspace, signedIn) {
    return (await settings(workspace))[signedIn ? 'customer' : 'visitor'];
  }

  return { settings, save, widget };
}
