import { createHash } from 'node:crypto';
import { buildRetrievalQuery } from './ai-retrieval.mjs';
import { sanitizeMessages } from './ai-messages.mjs';
import { mapInOrder } from './in-order.mjs';
import { domainOf, mailboxProviders } from './sending-domains.mjs';

// Suggested replies: a draft the Desk shows above the reply box for a teammate to insert, edit or ignore. The live AI
// agent writes it from the same knowledge it answers customers with. It is never sent or saved by itself, and it can't
// run actions: opening a conversation must not change anything.
//
// The jobs process writes a draft soon after a customer's message arrives (prepareDue), so it is ready when a teammate
// opens the conversation. Opening one without a draft writes it then. Drafts are saved for a day (reply-suggestion-store.mjs),
// and whoever starts one first writes it for everybody.

// What the model answers when it has nothing useful to say. The teammate then sees no suggestion at all.
export const NO_SUGGESTION = 'NO_SUGGESTION';
const draftTimeoutMs = 45_000;
// How often a request looks whether the draft another process is writing is done.
const watchMs = 1_000;
// Drafts written ahead at once, in all and for one workspace, so a busy workspace leaves room for the others.
const aheadAtOnce = 6;
const aheadPerWorkspace = 3;
// Anyone who can write to a workspace makes it write drafts, so there is an end to it. Past this many in a day (counted
// anew when the process restarts) a draft is written when a teammate opens the conversation, as before.
const aheadPerDay = 2_000;
const namedFiles = 8;
// Signature logos and social icons are smaller than this; photos and screenshots are nearly always larger.
const logoBytes = 20_000;

/** @typedef {{ name: string, address: string }} Person */
/** Who wrote an email, and who it was addressed to; to and cc are missing for one that arrived before they were kept.
 * @typedef {{ from: Person, to?: Person[], cc?: Person[] }} SentEmail */
/** @typedef {{ name: string, type: string | null, caption: string, blocked: boolean, size: number, email: boolean }} SentFile */

const namedPeople = 5;
const plainText = async (redact, text, limit) => (text ? await redact(text) : '').replace(/[\s[\]]+/g, ' ').trim().slice(0, limit).toWellFormed();

/**
 * The line that tells the model who wrote an email and who it was sent to, with the workspace's own addresses marked.
 * @param {SentEmail} email
 * @param {Set<string>} own The workspace's own addresses, in lower case.
 * @param {(text: string) => Promise<string>} redact
 */
export async function emailedLine({ from, to, cc }, own, redact) {
  const people = async list => {
    const named = await mapInOrder(list.slice(0, namedPeople), async ({ name, address }) => {
      // The sender chose the name, so it loses the characters this line gives a meaning to.
      const title = (await plainText(redact, name, 100)).replace(/[<>();,]+/g, ' ').replace(/ +/g, ' ').trim();
      const at = await plainText(redact, address, 254);
      return (title && title.toLowerCase() !== at.toLowerCase() ? `${title} <${at}>` : at) + (own.has(address.toLowerCase()) ? ' (you)' : '');
    });
    if (list.length > namedPeople) named.push(`and ${list.length - namedPeople} more`);
    return named.join(', ');
  };
  return `[Email from ${await people([from])}` + (!to || !cc ? '' :
    `; sent to ${to.length ? await people(to) : 'nobody named'}${cc.length ? `; copied to ${await people(cc)}` : ''}` +
    ([...to, ...cc].some(({ address }) => own.has(address.toLowerCase())) ? '' : '; you are not named as a recipient')) + ']';
}

/**
 * Whether support was only copied on an email written to someone else, such as a supplier's answer to a customer. An
 * address on one of the workspace's own domains counts as the workspace's, since the email may be for a colleague. A mailbox provider's domain, such as gmail.com, is
 * nobody's own.
 * @param {SentEmail | undefined} email
 * @param {Set<string>} own
 */
export function onlyCopied(email, own) {
  if (!email?.to || !email.cc) return false;
  // Someone who writes to themselves and copies support is writing to support.
  const to = email.to.filter(({ address }) => address.toLowerCase() !== email.from.address.toLowerCase());
  if (!to.length) return false;
  const domains = new Set([...own].map(domainOf).filter(domain => !mailboxProviders.has(domain)));
  return !to.some(({ address }) => own.has(address.toLowerCase()) || domains.has(domainOf(address))) &&
    email.cc.some(({ address }) => own.has(address.toLowerCase()));
}

/**
 * The line that tells the model which files came with a message. It gets names, kinds and captions, never the contents.
 * @param {SentFile[]} files
 * @param {(text: string) => Promise<string>} redact Runs before anything is shortened, or half a card number could stay.
 */
export async function attachedLine(files, redact) {
  const plain = (text, limit) => plainText(redact, text, limit);
  const kinds = files.map(file => {
    const image = file.type?.startsWith('image/') || /\.(?:png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i.test(file.name);
    const logo = image && file.email && !file.blocked && file.size < logoBytes;
    return { file, logo, kind: logo ? 'small image, probably a signature logo' : image ? 'image'
      : file.type === 'application/pdf' || /\.pdf$/i.test(file.name) ? 'PDF' : 'file' };
  });
  // An email's logos come first in it, so they go last here and can't crowd out what the customer meant to send.
  const ordered = [...kinds.filter(entry => !entry.logo), ...kinds.filter(entry => entry.logo)];
  const described = await mapInOrder(ordered.slice(0, namedFiles), async ({ file, kind }) => {
    const words = await plain(file.caption, 300);
    return `${await plain(file.name, 100) || 'unnamed'} (${kind}${file.blocked ? ', blocked' : ''})${words && ` captioned “${words}”`}`;
  });
  if (files.length > namedFiles) described.push(`and ${files.length - namedFiles} more`);
  return `[Attached: ${described.join('; ')}]`;
}

/**
 * The messages to answer, or null when nobody is waiting: a teammate already replied, or the customer's latest message
 * has no text. Replies from the AI agent and automatic messages don't count as a teammate's reply. The Desk applies
 * the same rule (waitingMessage in public/reply-suggestions.js) before it asks, except that only the server knows which
 * replies without an author came from an Intercom import.
 * @param {{ id: number, sender: string, body: string, answered: number | boolean, files?: SentFile[], email?: SentEmail }[]} messages Oldest first, without notes.
 */
export function conversationToAnswer(messages) {
  const last = messages.findLastIndex(message => message.sender === 'customer');
  if (last < 0 || !messages[last].body.trim()) return null;
  const after = messages.slice(last + 1);
  if (after.some(message => message.answered)) return null;
  const history = messages.slice(0, last + 1).filter(message => message.body.trim() || message.files?.length).map(message => ({
    role: message.sender === 'customer' ? 'user' : 'assistant', content: message.body.trim().slice(0, 8000),
    ...(message.files?.length && { files: message.files }), ...(message.email && { email: message.email }),
  }));
  return { messageId: messages[last].id, history, automatic: after.map(message => message.body.trim()).filter(Boolean) };
}

/**
 * @param {{
 *   store: Awaited<ReturnType<typeof import('./store.mjs').openStore>>,
 *   aiRuntime: ReturnType<typeof import('./pro-ai-runtime.mjs').createAiRuntime>,
 *   ownAddresses?: (workspace: number) => Promise<string[]>,
 * }} options The addresses customers write to a workspace at, besides the one their conversation is with.
 */
export function createReplySuggestions({ store, aiRuntime, ownAddresses = async () => [] }) {
  /** The conversations this process is writing drafts for ahead of time, with their workspaces. @type {Map<number, number>} */
  const ahead = new Map();
  /** @type {Map<number, Promise<void>>} */
  const running = new Map();
  /** How many drafts each workspace had written ahead today. */
  const today = { day: 0, counts: new Map(), limited: new Set() };
  const stopping = new AbortController();

  async function write(workspaceId, agent, conversation, { history, automatic, own }, signal) {
    // Articles and procedures are found by what the customer wrote, without the names of their files.
    const messages = await sanitizeMessages(workspaceId, history.filter(entry => entry.content), store.conversationRedaction);
    const withFiles = await mapInOrder(history, async ({ role, content, files, email }) => {
      const redact = text => store.conversationRedaction.text(workspaceId, text);
      const attached = files ? await attachedLine(files, redact) : '';
      const emailed = email ? await emailedLine(email, own, redact) : '';
      return { role, content: [emailed, content.slice(0, 8000 - attached.length - emailed.length - 4), attached].filter(Boolean).join('\n\n') };
    });
    const activeProcedures = await store.aiProcedures.match(workspaceId, messages, { agentId: agent.id });
    const query = buildRetrievalQuery(messages);
    const retrieved = query ? await store.aiKnowledge.retrieve(workspaceId, query, { topK: 6, signal }) : { chunks: [], citations: [] };
    const customerContext = agent.enableCustomerContext
      ? await store.aiContext.buildContextBrief(workspaceId, {
        contactId: conversation.contactId, conversationId: conversation.id, handoffTeamId: agent.handoffTeamId,
        fields: agent.customerContextFields,
      }) : '';
    const alreadySent = [];
    for (const text of automatic.slice(-3)) alreadySent.push(await store.conversationRedaction.text(workspaceId, text.slice(0, 2000)));
    const turn = aiRuntime.runTurn({
      workspace: workspaceId,
      // The teammate is the person a handoff would reach, and a fallback message isn't worth suggesting.
      agent: { ...agent, handoffEnabled: false, fallbackMessage: NO_SUGGESTION },
      messages: withFiles,
      source: 'desk',
      conversationId: conversation.id,
      contactId: conversation.contactId,
      contextChunks: retrieved.chunks,
      citations: retrieved.citations,
      customerContext,
      alreadySent,
      voiceProfile: await store.aiDistill.getVoiceProfile(workspaceId),
      activeProcedures,
      tools: [],
      persistRun: false,
      signal,
    });
    let text = null;
    for await (const event of turn) if (event.type === 'done') text = event.text.trim();
    // A turn that ran out of time ends without a 'done' event.
    if (text === null) throw new Error('The suggested reply took too long.');
    return !text || text.includes(NO_SUGGESTION) ? null : text;
  }

  /**
   * @param {number} workspaceId
   * @param {number} conversationId
   * @param {{ aheadOfTime?: boolean }} [options] Ahead of time, a draft someone else is writing isn't waited for.
   * @returns {Promise<{ available: boolean, messageId?: number, text?: string | null, busyUntil?: number } | null>} null: no such conversation.
   */
  async function suggest(workspaceId, conversationId, { aheadOfTime = false } = {}) {
    const giveUpAt = Date.now() + draftTimeoutMs + 10_000;
    /** The draft someone else is writing. */
    let watched = null;
    for (;;) {
      const wanted = await wantedDraft(workspaceId, conversationId);
      if (!wanted?.key) return wanted;
      const { key, messageId, agent, conversation, waiting } = wanted;
      let draft = await store.suggestedReplies.read(workspaceId, conversationId);
      while (draft.key === key && draft.state === 'writing') {
        if (aheadOfTime) return { available: true, messageId, text: null, busyUntil: draft.until };
        if (Date.now() > giveUpAt) throw new Error('The suggested reply took too long.');
        watched = key;
        await new Promise(resolve => setTimeout(resolve, watchMs));
        draft = await store.suggestedReplies.read(workspaceId, conversationId);
      }
      if (draft.key === key && draft.state === 'done') return { available: true, messageId, text: draft.body };
      // One failure serves everyone who waited for it.
      if (draft.key === key && draft.state === 'failed' && watched === key) throw new Error('The suggested reply could not be written.');
      // While this waited, the customer wrote again and that draft took this one's place: look at the conversation anew.
      if (draft.key !== key && watched === key) {
        watched = null;
        continue;
      }
      const turn = await store.suggestedReplies.claim(workspaceId, conversationId, key);
      if (turn) return { available: true, messageId, text: await writeClaimed({ workspaceId, conversationId, key, turn, agent, conversation, waiting, aheadOfTime }) };
    }
  }

  // The conversation's latest message to answer and the key of its draft; without a key there is nothing to write.
  async function wantedDraft(workspaceId, conversationId) {
    const agent = await store.aiAgents.isLive(workspaceId);
    if (!agent) return { available: false };
    const conversation = await store.conversationForSuggestion(workspaceId, conversationId);
    if (!conversation) return null;
    // While the AI agent handles a chat, it answers the customer itself. A side email or forward goes to someone who
    // isn't the customer, such as a supplier.
    const waiting = conversation.status !== 'resolved' && conversation.aiState !== 'active' && !conversation.side &&
      conversationToAnswer(conversation.messages);
    if (!waiting) return { available: true, text: null };
    const own = new Set(waiting.history.some(entry => entry.email) ? [conversation.mailbox, ...await ownAddresses(workspaceId)].filter(Boolean).map(address => address.toLowerCase()) : []);
    // Everything since the last answer was written to someone else, so there is nothing to answer unless a teammate
    // decides to.
    const unanswered = conversation.messages.slice(conversation.messages.findLastIndex(message => message.answered) + 1)
      .filter(message => message.sender === 'customer');
    if (unanswered.every(message => onlyCopied(message.email, own))) return { available: true, text: null };
    const key = createHash('sha256').update(JSON.stringify([workspaceId, conversationId, agent.revision, waiting])).digest('hex');
    return { available: true, key, messageId: waiting.messageId, agent, conversation, waiting: { ...waiting, own } };
  }

  async function writeClaimed({ workspaceId, conversationId, key, turn, agent, conversation, waiting, aheadOfTime }) {
    try {
      const limit = AbortSignal.timeout(draftTimeoutMs);
      const text = await write(workspaceId, agent, conversation, waiting, aheadOfTime ? AbortSignal.any([limit, stopping.signal]) : limit);
      await store.suggestedReplies.save(workspaceId, conversationId, key, text);
      return text;
    } catch (error) {
      const interrupted = aheadOfTime && stopping.signal.aborted;
      if (!interrupted) logFailure(workspaceId, conversationId, error);
      await store.suggestedReplies.release(workspaceId, conversationId, key, turn, { interrupted }).catch(() => { /* Its turn ends by itself. */ });
      throw error;
    } finally {
      if (aheadOfTime) today.counts.set(workspaceId, (today.counts.get(workspaceId) ?? 0) + 1);
    }
  }

  // The Desk shows nothing when a draft fails, so this line is how anyone finds out.
  function logFailure(workspaceId, conversationId, error) {
    console.error(`Suggested reply failed (workspace ${workspaceId}, conversation ${conversationId}): ${error.message}`);
  }

  function pastDailyLimit(workspace) {
    const day = Math.floor(Date.now() / 86_400_000);
    if (today.day !== day) {
      today.day = day;
      today.counts.clear();
      today.limited.clear();
    }
    if ((today.counts.get(workspace) ?? 0) < aheadPerDay) return false;
    if (!today.limited.has(workspace)) {
      today.limited.add(workspace);
      console.warn(`Workspace ${workspace} had ${aheadPerDay} suggested replies written ahead today; the rest wait until someone opens the conversation.`);
    }
    return true;
  }

  async function writeAhead(workspace, conversation, due) {
    const drafts = store.suggestedReplies;
    try {
      const suggestion = pastDailyLimit(workspace) ? null : await suggest(workspace, conversation, { aheadOfTime: true });
      if (suggestion?.busyUntil) await drafts.waitFor(workspace, conversation, due, suggestion.busyUntil);
      else await drafts.settle(workspace, conversation, due);
    } catch (error) {
      if (stopping.signal.aborted) return;
      // A draft that was started has its own time to be tried again. Anything else failed before that.
      const { changes } = await drafts.postpone(workspace, conversation, due);
      if (changes) logFailure(workspace, conversation, error);
    }
  }

  // Starts the drafts that are due and doesn't wait for them, so a slow one holds nothing up.
  async function prepareDue() {
    if (stopping.signal.aborted || ahead.size >= aheadAtOnce) return;
    for (const { workspace, conversation, due } of await store.suggestedReplies.due()) {
      if (stopping.signal.aborted || ahead.size >= aheadAtOnce) return;
      if (ahead.has(conversation) || [...ahead.values()].filter(other => other === workspace).length >= aheadPerWorkspace) continue;
      ahead.set(conversation, workspace);
      running.set(conversation, writeAhead(workspace, conversation, due)
        .catch(error => console.error('Saving when to write a suggested reply failed: ' + error.message))
        .finally(() => {
          ahead.delete(conversation);
          running.delete(conversation);
        }));
    }
  }

  return {
    suggest,
    prepareDue,
    /** Drafts being written ahead stop, and are due again at once for the process that takes over. */
    async stop() {
      stopping.abort();
      await Promise.all(running.values());
    },
  };
}
