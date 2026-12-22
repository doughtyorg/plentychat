import { modelPrice } from './ai-providers.mjs';

// Cached input costs the model's listed cached price, or else a tenth of the input price, and cache
// writes 1.25 times the input price, as GPT-6 Luna and Claude price them. The provider charges the write rate instead of the regular input rate.
// Store the estimate at request time so future pricing changes don't reprice old runs.
export function measureCache({ provider, model, promptTokens, completionTokens, cachedTokens, cacheWriteTokens,
  searches, searchHits, instantReply, usageKnown, now = new Date() }) {
  const measured = usageKnown && Number.isSafeInteger(cachedTokens) && cachedTokens >= 0 &&
    Number.isSafeInteger(cacheWriteTokens) && cacheWriteTokens >= 0 && cachedTokens + cacheWriteTokens <= promptTokens;
  const price = modelPrice(provider, model, now);
  const stats = {
    searches, searchHits, instantReply,
    cachedTokens: measured ? cachedTokens : null,
    cacheWriteTokens: measured ? cacheWriteTokens : null,
  };
  if (instantReply) return { ...stats, estimatedUsd: 0, savingsUsd: 0 };
  if (!measured || !price || !promptTokens) return stats;
  const [input, output, cachedInput = input * 0.1] = price;
  const regular = promptTokens - cachedTokens - cacheWriteTokens;
  const estimatedUsd = (regular * input + cachedTokens * cachedInput + cacheWriteTokens * input * 1.25
    + completionTokens * output) / 1e6;
  const savingsUsd = (cachedTokens * (input - cachedInput) - cacheWriteTokens * input * 0.25) / 1e6;
  return { ...stats, estimatedUsd, savingsUsd };
}

/**
 * @param {import('./db.mjs').Database} db
 */
export async function cacheSummary(db, workspaceId, since) {
  const totals = await db.prepare(`SELECT
    COUNT(*) AS measuredRuns,
    SUM(cache_json ->> '$.instantReply') AS instantReplies,
    SUM(cache_json ->> '$.searches') AS searches,
    SUM(cache_json ->> '$.searchHits') AS searchHits,
    SUM(CASE WHEN cache_json ->> '$.cachedTokens' IS NOT NULL THEN prompt_tokens END) AS measuredTokens,
    SUM(cache_json ->> '$.cachedTokens') AS cachedTokens,
    SUM(cache_json ->> '$.cacheWriteTokens') AS cacheWriteTokens,
    SUM(cache_json ->> '$.estimatedUsd') AS estimatedUsd,
    SUM(cache_json ->> '$.savingsUsd') AS savingsUsd
    FROM ai_runs WHERE workspace_id = ? AND created_at >= ? AND cache_json IS NOT NULL`).get(workspaceId, since);
  return {
    ...totals,
    promptHitRate: totals.measuredTokens ? 100 * totals.cachedTokens / totals.measuredTokens : null,
    searchHitRate: totals.searches ? 100 * totals.searchHits / totals.searches : null,
  };
}
