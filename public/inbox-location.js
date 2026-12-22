// The inbox keeps its place in the address (/desk?workspace=2&queue=email&conversation=53), so a reload,
// Back and Forward, or a link a teammate shares reopen the same conversation in the same workspace.

const identifier = value => /^[1-9]\d*$/.test(value ?? '') && Number.isSafeInteger(Number(value)) ? Number(value) : null;

// The conversation an inbox address names, and the workspace it names it in (null when it names none).
export function inboxConversationAt({ pathname, search }) {
  const none = { workspace: null, conversation: null };
  if (pathname !== '/desk') return none;
  const query = new URLSearchParams(search);
  if (query.has('view') && query.get('view') !== 'inbox') return none;
  const conversation = identifier(query.get('conversation'));
  return conversation === null ? none : { workspace: identifier(query.get('workspace')), conversation };
}

// The query for an inbox address: the queue and status tab when they are not the defaults, and the
// conversation on screen with its workspace, since conversation numbers only mean something in one workspace.
export function inboxRoute({ queue = 'all', status = 'open', workspace = null, conversation = null } = {}) {
  const params = {};
  if (conversation !== null && workspace !== null) params.workspace = workspace;
  if (queue !== 'all') params.queue = queue;
  if (status !== 'open') params.status = status;
  if (conversation !== null) params.conversation = conversation;
  return params;
}
