export const presenceTtl = 35_000;
const typingTtl = 5_500;

/**
 * @param {(...args: any[]) => any} allowed
 */
export function openInboxPresence(listeners, allowed = () => true) {
  async function forThread(workspace, id, now = Date.now()) {
    const viewers = new Map();
    for (const viewer of listeners.values()) {
      if (viewer.workspace === workspace && viewer.conversation === id && viewer.expires > now && (await allowed(viewer)))
        viewers.set(viewer.user, { id: viewer.user, name: viewer.name });
    }
    return { id, viewers: [...viewers.values()] };
  }

  function send(listener, event, data) {
    listener.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  async function publish(workspace, id, now) {
    if (id == null) return;
    const state = await forThread(workspace, id, now);
    for (const [listener, scope] of listeners) {
      if (scope.workspace === workspace && scope.tab && (await allowed(scope))) send(listener, 'presence', state);
    }
  }

  async function snapshot(listener, workspace, now = Date.now()) {
    const ids = new Set();
    for (const viewer of listeners.values()) {
      if (viewer.workspace === workspace && viewer.conversation != null && viewer.expires > now) ids.add(viewer.conversation);
    }
    const threads = [];
    for (const id of ids) threads.push(await forThread(workspace, id, now));
    send(listener, 'presence-snapshot', threads);
  }

  async function update(workspace, user, token, tab, revision, conversation, now = Date.now()) {
    for (const viewer of listeners.values()) {
      if (viewer.workspace !== workspace || viewer.user !== user || viewer.token !== token || viewer.tab !== tab) continue;
      if (revision <= viewer.revision) return true;
      const previous = viewer.conversation;
      const expired = previous != null && viewer.expires <= now;
      viewer.revision = revision;
      viewer.conversation = conversation;
      viewer.expires = conversation == null ? null : now + presenceTtl;
      if (viewer.typingConversation !== conversation) viewer.typingConversation = null;
      if (previous !== conversation || expired) {
        await publish(workspace, previous, now);
        await publish(workspace, conversation, now);
      }
      return true;
    }
    return false;
  }

  function typing(workspace, user, token, tab, revision, conversation, active, now = Date.now()) {
    for (const viewer of listeners.values()) {
      if (viewer.workspace !== workspace || viewer.user !== user || viewer.token !== token || viewer.tab !== tab) continue;
      if (revision <= (viewer.typingRevision ?? 0)) return true;
      viewer.typingRevision = revision;
      viewer.typingConversation = active ? conversation : null;
      viewer.typingExpires = active ? now + typingTtl : null;
      return true;
    }
    return false;
  }

  function isTyping(workspace, conversation, now = Date.now()) {
    for (const viewer of listeners.values()) {
      if (viewer.workspace === workspace && viewer.typingConversation === conversation && viewer.typingExpires > now) return true;
    }
    return false;
  }

  function clearTyping(workspace, conversation, user) {
    for (const viewer of listeners.values()) {
      if (viewer.workspace === workspace && viewer.typingConversation === conversation && viewer.user === user)
        viewer.typingConversation = null;
    }
  }

  async function leave(listener, now = Date.now()) {
    const current = listeners.get(listener);
    listeners.delete(listener);
    if (current) await publish(current.workspace, current.conversation, now);
  }

  async function sweep(now = Date.now()) {
    const expired = new Map();
    for (const viewer of listeners.values()) {
      if (viewer.conversation == null || viewer.expires > now) continue;
      const key = `${viewer.workspace}:${viewer.conversation}`;
      expired.set(key, [viewer.workspace, viewer.conversation]);
      viewer.conversation = null;
      viewer.expires = null;
    }
    for (const [workspace, id] of expired.values()) await publish(workspace, id, now);
  }

  return { snapshot, update, typing, isTyping, clearTyping, leave, sweep };
}
