const refreshInterval = 10_000;
const typingInterval = 2_000;

export function initInboxPresence({ api, onUpdate, context, escape, initials, memberAvatar = () => null }) {
  const active = new Map();
  let tab, live = false, revision = 0, lastConversation, targetScope = 0;
  let typingRevision = 0, typingConversation = null, lastTyped = 0;

  function reset() {
    targetScope++;
    active.clear();
    tab = crypto.randomUUID();
    live = false;
    revision = 0;
    lastConversation = undefined;
    typingRevision = 0;
    typingConversation = null;
    return tab;
  }

  function sync(refresh = false) {
    if (!live) return;
    const { path, conversation } = context();
    if (!path || (!refresh && lastConversation === conversation) || (refresh && conversation == null && lastConversation == null)) return;
    lastConversation = conversation;
    const sent = ++revision;
    const scope = targetScope;
    api(path + '/presence', 'PATCH', { tab, revision: sent, conversation }).then(result => {
      if (!result.connected && scope === targetScope && sent === revision) lastConversation = undefined;
    }).catch(() => {
      if (scope === targetScope && sent === revision) lastConversation = undefined;
    });
  }

  function connected() {
    live = true;
    typingConversation = null;
    lastConversation = undefined;
    sync();
  }

  function disconnected() {
    live = false;
    typingConversation = null;
    active.clear();
    onUpdate();
  }

  function typing(active) {
    if (!live) return;
    const { path, conversation } = context();
    const id = active ? conversation : typingConversation;
    if (!path || id == null) return;
    const now = Date.now();
    if (active && id === typingConversation && now - lastTyped < typingInterval) return;
    lastTyped = now;
    typingConversation = active ? id : null;
    const sent = ++typingRevision;
    const scope = targetScope;
    const retry = () => {
      if (scope === targetScope && sent === typingRevision) lastTyped = 0;
    };
    api(path + '/' + id + '/typing', 'PATCH', { tab, revision: sent, active })
      .then(result => { if (!result.connected) retry(); }, retry);
  }

  function receive(payload, snapshot) {
    if (snapshot) active.clear();
    for (const { id, viewers } of snapshot ? payload : [payload]) {
      if (viewers.length) active.set(id, viewers);
      else active.delete(id);
    }
    onUpdate();
  }

  function badge(id, self) {
    const viewers = (active.get(id) || []).filter(viewer => viewer.id !== self);
    if (!viewers.length) return '';
    const names = viewers.map(viewer => viewer.name).join(', ');
    const avatars = viewers.slice(0, 3).map(viewer => {
      const label = initials(viewer.name);
      const url = memberAvatar(viewer.id);
      return url
        ? `<span class="has-avatar-img" data-initials="${escape(label)}"><img class="avatar-img" src="${escape(url)}" alt=""></span>`
        : `<span>${escape(label)}</span>`;
    }).join('');
    const extra = viewers.length > 3 ? `<span>+${viewers.length - 3}</span>` : '';
    return `<span class="viewer-presence" role="img" aria-label="Viewing now: ${escape(names)}" title="Viewing now: ${escape(names)}">${avatars}${extra}</span>`;
  }

  setInterval(() => sync(true), refreshInterval);
  return { reset, sync, connected, disconnected, typing, receive, badge };
}
