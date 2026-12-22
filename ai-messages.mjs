// Checks and redacts the messages of a chat before the AI agent, or its knowledge search, reads them.
import { mapInOrder } from './in-order.mjs';

const MAX_HISTORY_MESSAGES = 20;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {Awaited<ReturnType<typeof import('./store.mjs').openStore>>['conversationRedaction']} conversationRedaction
 */
export async function sanitizeMessages(workspaceId, messages, conversationRedaction) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 30) {
    fail(400, 'Provide 1 to 30 messages for the conversation.');
  }
  const sliced = messages.slice(-MAX_HISTORY_MESSAGES);
  const cleaned = (await mapInOrder(sliced, async entry => {
    if (!entry || typeof entry !== 'object') fail(400, 'Each message must be an object.');
    if (!['user', 'assistant'].includes(entry.role)) fail(400, 'Message role must be user or assistant.');
    if (typeof entry.content !== 'string' || !entry.content.trim() || entry.content.length > 8000) {
      fail(400, 'Each message must contain 1 to 8,000 characters.');
    }
    const clean = conversationRedaction ? (await conversationRedaction.text(workspaceId, entry.content.trim())) : entry.content.trim();
    return { role: entry.role, content: clean };
  }));
  while (cleaned.length && cleaned[0].role !== 'user') {
    cleaned.shift();
  }
  if (!cleaned.length) fail(400, 'Include at least one user message.');
  return cleaned;
}
