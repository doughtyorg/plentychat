// Anyone can sign up for the hosted service, and email from every workspace leaves through its shared sending domain. So a
// Free workspace has a daily allowance for email to people who didn't write to it first: campaigns, sequences, new email
// conversations, copies for someone added to a chat, test emails and invitations. Its other email (replies to customers,
// notices of Messenger replies, verification codes) has a far higher one, which a support team on Free doesn't reach: an
// owner can make it look as if anyone wrote first.
export const freeDailyMail = 100;
export const freeDailyReplies = 500;
const limits = { new: freeDailyMail, reply: freeDailyReplies };
const day = 86_400_000;

export function migrateMailAllowance(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_mail_days (
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    day INTEGER NOT NULL,
    kind TEXT NOT NULL,
    sent INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, day, kind)
  )`);
}

// When a new day's allowance starts (midnight UTC).
export const nextMailDay = now => (Math.floor(now / day) + 1) * day;

// Letters and digits that read as another letter in the service's names.
const lookalikes = { а: 'a', α: 'a', в: 'b', β: 'b', с: 'c', ϲ: 'c', е: 'e', ε: 'e', н: 'h', һ: 'h', і: 'l', ӏ: 'l', ι: 'l', ı: 'l', м: 'm',
  п: 'n', ո: 'n', о: 'o', ο: 'o', р: 'p', ρ: 'p', г: 'r', т: 't', τ: 't', у: 'y', γ: 'y', 0: 'o', 1: 'l', i: 'l', 3: 'e', 4: 'a', 7: 't' };

// Whether a sender name would pass for the service itself: "PlentyChat Billing", "Plenty.Chat", "B e t t e r c o m". The
// older name counts only as whole words, or run together with others, because companies are called Better Company and Better Commerce.
export function passesForService(name) {
  if (typeof name !== 'string') return false;
  const words = Array.from(name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, ''), letter => lookalikes[letter] ?? letter)
    .join('').split(/[^a-z]+/).filter(Boolean);
  if (words.join('').includes('plentychat')) return true;
  // Run together with something else, it still reads as the service, unless "com" begins an ordinary word. Those are
  // written with "l" for "i", as the words are by now.
  if (words.some(word => /bettercom(?!pan(?:y|les|lon)|pass|par[ei]|put[el]|petlt|pos[elt]|plete|pllan|press|merc[el]|mun|mon|mltm|ms$|fort|lc|edy|blne)/.test(word))) return true;
  return words.some((_, first) => {
    let joined = '';
    for (const word of words.slice(first)) {
      joined += word;
      if (joined === 'bettercom') return true;
      if (joined.length > 9) return false;
    }
    return false;
  });
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {ReturnType<typeof import('./workspace-plans.mjs').openWorkspacePlans>} plans
 */
export function openMailAllowance(db, plans) {
  const read = db.prepare('SELECT sent FROM workspace_mail_days WHERE workspace_id = ? AND day = ? AND kind = ?');
  // One statement, so senders working at the same time can't pass the limit together.
  const take = db.prepare(`INSERT INTO workspace_mail_days(workspace_id, day, kind, sent) VALUES (?, ?, ?, 1)
    ON CONFLICT(workspace_id, day, kind) DO UPDATE SET sent = workspace_mail_days.sent + 1 WHERE workspace_mail_days.sent < ?
    RETURNING sent`);
  const giveBack = db.prepare('UPDATE workspace_mail_days SET sent = sent - 1 WHERE workspace_id = ? AND day = ? AND kind = ? AND sent > 0');
  const prune = db.prepare('DELETE FROM workspace_mail_days WHERE workspace_id = ? AND day < ?');
  // The first workspace is the service's own.
  const unlimited = async workspace => workspace === 1 || await plans.isPro(workspace);

  return {
    // How many more emails the workspace can start today; Infinity without a limit.
    async remaining(workspace, now = Date.now()) {
      if (await unlimited(workspace)) return Infinity;
      return Math.max(0, freeDailyMail - ((await read.get(workspace, Math.floor(now / day), 'new'))?.sent ?? 0));
    },
    // Counts one email. False when today's allowance is used up.
    async take(workspace, now = Date.now(), kind = 'new') {
      if (await unlimited(workspace)) return true;
      const row = await take.get(workspace, Math.floor(now / day), kind, limits[kind]);
      if (row?.sent === 1) await prune.run(workspace, Math.floor(now / day) - 7);
      return Boolean(row);
    },
    // For an email the mail server didn't take and that will be tried again.
    async giveBack(workspace, now, kind) {
      if (!(await unlimited(workspace))) await giveBack.run(workspace, Math.floor(now / day), kind);
    },
  };
}
