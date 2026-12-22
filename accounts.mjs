import { randomBytes, createHash, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { accountAvatarUrl, workspaceAvatarUrl } from './user-avatars.mjs';

export const tokenPattern = /^[\w-]{43}$/;
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
const makeToken = () => randomBytes(32).toString('base64url');
const derive = promisify(scrypt);
const day = 86_400_000;
export const sessionSeconds = 14 * day / 1000;
export const workspaceSlug = name => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-')
  .replace(/^-|-$/g, '').slice(0, 40) || 'workspace';

const emailShape = /^[^\s@,;<>()[\]"\\]+@[^\s@,;<>()[\]"\\]+\.[^\s@.,;<>()[\]"\\]+$/u;

// The address a teammate signs in with, normalized, or null when it isn't one.
export function accountEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && emailShape.test(email) ? email : null;
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const digest = await derive(password, salt, 64);
  return `${salt}:${digest.toString('hex')}`;
}

export async function verifyPassword(password, hash) {
  if (!hash) return false;
  const [salt, expected] = hash.split(':');
  return timingSafeEqual(await derive(password, salt, 64), Buffer.from(expected, 'hex'));
}

// For Basic authentication, which is checked synchronously; callers cache and rate-limit it.
export function verifyPasswordSync(password, hash) {
  if (!hash) return false;
  const [salt, expected] = hash.split(':');
  return timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(expected, 'hex'));
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openAccounts(db, transaction) {
  const userColumns = 'id, username, email, name, password_hash AS passwordHash, email_verified AS emailVerified';
  const findUser = db.prepare(`SELECT ${userColumns} FROM users WHERE username = ?`);
  const emailUser = db.prepare(`SELECT ${userColumns} FROM users WHERE email = ?`);
  // Accounts from before sign-in moved to email keep their username until they add an address.
  const legacyUser = db.prepare(`SELECT ${userColumns} FROM users WHERE username = ? AND email IS NULL`);
  const userById = db.prepare(`SELECT ${userColumns} FROM users WHERE id = ?`);
  const publicUser = db.prepare('SELECT id, username, email, name FROM users WHERE id = ?');
  const findSession = db.prepare(`SELECT u.id, u.username, u.email, u.name, s.expires_at AS expiresAt FROM users u JOIN sessions s ON s.user_id = u.id
    WHERE s.token_hash = ? AND s.expires_at > ?`);
  const updateEmail = db.prepare('UPDATE users SET email = ?, email_verified = ? WHERE id = ?');
  const verifyEmail = db.prepare('UPDATE users SET email_verified = 1 WHERE id = ? AND email = ? AND COALESCE(email_verified, 0) = 0');
  // Ways into an account other than its password.
  const dropGoogle = db.prepare('DELETE FROM google_accounts WHERE user_id = ?');
  const dropTotpRecovery = db.prepare('DELETE FROM account_totp_recovery WHERE user_id = ?');
  const dropTotp = db.prepare('DELETE FROM account_totp WHERE user_id = ?');
  const revokeClaudeGrantTokens = db.prepare(`UPDATE claude_oauth_tokens SET revoked_at = COALESCE(revoked_at, ?)
    WHERE grant_id IN (SELECT id FROM claude_oauth_grants WHERE user_id = ?)`);
  const revokeClaudeGrants = db.prepare('UPDATE claude_oauth_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?');
  const revokeClaudeTokens = db.prepare('UPDATE claude_connector_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?');
  const updatePassword = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
  const pendingEmail = db.prepare('SELECT email FROM account_email_changes WHERE user_id = ? AND expires_at > ?');
  const savePendingEmail = db.prepare(`INSERT INTO account_email_changes (user_id, email, token_hash, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, token_hash = excluded.token_hash, expires_at = excluded.expires_at`);
  const findEmailChange = db.prepare('SELECT user_id AS userId, email FROM account_email_changes WHERE token_hash = ? AND expires_at > ?');
  const dropEmailChange = db.prepare('DELETE FROM account_email_changes WHERE user_id = ?');
  const saveReset = db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
  const findReset = db.prepare(`SELECT r.user_id AS userId, u.email FROM password_resets r JOIN users u ON u.id = r.user_id
    WHERE r.token_hash = ? AND r.expires_at > ?`);
  const dropResets = db.prepare('DELETE FROM password_resets WHERE user_id = ? OR expires_at <= ?');
  const insertSession = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const deleteUserSessions = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const pruneSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const allWorkspaces = db.prepare(`SELECT w.id, w.name, w.slug, w.environment, m.role, m.seat FROM workspaces w
    JOIN active_memberships m ON m.workspace_id = w.id WHERE m.user_id = ? AND m.active_since <= ? ORDER BY w.id`);
  const workspaceFor = db.prepare(`SELECT w.id, w.name, w.slug, w.environment, m.role, m.seat FROM workspaces w
    JOIN active_memberships m ON m.workspace_id = w.id WHERE w.id = ? AND m.user_id = ? AND m.active_since <= ?`);
  const workspaceBySlug = db.prepare('SELECT id, name, slug, environment FROM workspaces WHERE slug = ?');
  const workspaceById = db.prepare('SELECT id, name, slug, environment FROM workspaces WHERE id = ?');
  const removedSlug = db.prepare('SELECT 1 FROM removed_workspaces WHERE slug_hash = ?');
  const insertWorkspace = db.prepare(`INSERT INTO workspaces (id, name, slug, environment, named) VALUES
    (MAX(COALESCE((SELECT MAX(id) FROM workspaces), 0), COALESCE((SELECT MAX(id) FROM removed_workspaces), 0)) + 1, ?, ?, ?, ?)`);
  const insertMember = db.prepare(`INSERT INTO memberships (workspace_id, user_id, role, seat, active_since) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id,user_id) DO UPDATE SET role=excluded.role, seat=excluded.seat, active_since=excluded.active_since, revoked_at=NULL`);
  const findMember = db.prepare('SELECT role, seat FROM active_memberships WHERE workspace_id = ? AND user_id = ?');
  const globalAvatarMeta = db.prepare('SELECT revision FROM user_avatars WHERE user_id = ?');
  const listMembers = db.prepare(`SELECT u.id, u.username, u.name, m.role, m.seat,
    COALESCE('w' || wa.revision, 'g' || ua.revision) AS avatarVersion
    FROM users u
    JOIN active_memberships m ON m.user_id = u.id
    LEFT JOIN workspace_user_avatars wa ON wa.workspace_id = m.workspace_id AND wa.user_id = u.id
    LEFT JOIN user_avatars ua ON ua.user_id = u.id
    WHERE m.workspace_id = ? ORDER BY u.name COLLATE NOCASE, u.id`);
  const insertInvite = db.prepare(`INSERT INTO invitations (token_hash, workspace_id, email, name, expires_at, seat, role)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id, email) DO UPDATE
    SET token_hash = excluded.token_hash, name = excluded.name, expires_at = excluded.expires_at, seat = excluded.seat, role = excluded.role`);
  const findInvite = db.prepare(`SELECT i.workspace_id AS workspaceId, w.name AS workspaceName, i.email, i.username, i.name, i.seat, i.role,
    i.expires_at AS expiresAt FROM invitations i JOIN workspaces w ON w.id = i.workspace_id WHERE i.token_hash = ? AND i.expires_at > ?`);
  const deleteInvite = db.prepare('DELETE FROM invitations WHERE token_hash = ?');
  const insertUser = db.prepare('INSERT INTO users (username, name, password_hash, email, email_verified) VALUES (?, ?, ?, ?, ?)');
  const googleUser = db.prepare(`SELECT u.id, u.username, u.name FROM users u
    JOIN google_accounts g ON g.user_id = u.id WHERE g.subject = ?`);
  const googleAccount = db.prepare('SELECT 1 FROM google_accounts WHERE user_id = ?');
  const connectGoogle = db.prepare('INSERT INTO google_accounts (user_id, subject) VALUES (?, ?) ON CONFLICT DO NOTHING');
  const reservedUsername = db.prepare('SELECT 1 FROM invitations WHERE username = ? AND expires_at > ?');
  const saveSignup = db.prepare('INSERT INTO account_signups (token_hash, email, expires_at) VALUES (?, ?, ?)');
  const pruneSignups = db.prepare('DELETE FROM account_signups WHERE expires_at <= ?');
  const findSignup = db.prepare('SELECT email FROM account_signups WHERE token_hash = ? AND expires_at > ?');
  const dropSignups = db.prepare('DELETE FROM account_signups WHERE email = ?');

  // The @mention handle for a new account, made from its email address.
  async function freeHandle(email) {
    const stem = email.split('@')[0].toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+/, '')
      .slice(0, 24).replace(/[-_]+$/, '');
    const base = stem.length >= 2 ? stem : 'teammate';
    for (let suffix = 1; ; suffix++) {
      const handle = suffix === 1 ? base : `${base}-${suffix}`;
      if (!(await findUser.get(handle)) && !(await reservedUsername.get(handle, Date.now()))) return handle;
    }
  }

  // The account an invitation is for, if it exists yet.
  const invitee = entry => entry.email ? emailUser.get(entry.email) : findUser.get(entry.username);

  // An address is free when no other account signs in with it.
  async function emailFree(email, userId = null) {
    const owner = await emailUser.get(email);
    return !owner || owner.id === userId;
  }

  // A workspace made at sign-up has a placeholder name until its owner gives the company name.
  async function insertOwnedWorkspace(name, userId, environment, named = true) { return transaction(async () => {
    const base = workspaceSlug(name);
    let slug = base;
    for (let suffix = 2; (await workspaceBySlug.get(slug)) || (await removedSlug.get(tokenHash(slug))); suffix++) slug = `${base}-${suffix}`;
    const { lastInsertRowid } = await insertWorkspace.run(name, slug, environment, named ? 1 : 0);
    await insertMember.run(lastInsertRowid, userId, 'owner', 'full', 0);
    return workspaceFor.get(lastInsertRowid, userId, Number.MAX_SAFE_INTEGER);
  }); }

  async function createWorkspace(name, userId, environment = 'live') {
    return transaction(async () => insertOwnedWorkspace(name, userId, environment));
  }

  async function invite(workspaceId, invitee, name, { role = 'member', seat = 'full' } = {}) {
    const email = accountEmail(invitee);
    if (!email) throw new TypeError('An invitation needs an email address.');
    const existing = await emailUser.get(email);
    if (existing && (await findMember.get(workspaceId, existing.id))) return null;
    const token = makeToken();
    const expiresAt = Date.now() + 7 * day;
    await insertInvite.run(tokenHash(token), workspaceId, email, name, expiresAt, seat, role);
    return { token, expiresAt };
  }

  async function invitation(token) {
    return tokenPattern.test(token) ? findInvite.get(tokenHash(token), Date.now()) : null;
  }

  async function joinWorkspace(entry, id, token) {
    if (!(await findMember.get(entry.workspaceId, id))) await insertMember.run(entry.workspaceId, id, entry.role, entry.seat, Date.now());
    await deleteInvite.run(tokenHash(token));
    return entry.workspaceId;
  }

  // The inviter sees the link too, so opening it doesn't show that the address is this person's.
  // A new account takes the invitation's address; an invitation made before email sign-in needs the invitee's.
  async function acceptInvitation(token, knownUserId, passwordHash, email = null) {
    return transaction(async () => {
      const entry = await invitation(token);
      if (!entry) return null;
      const user = await invitee(entry);
      if ((user?.id ?? null) !== knownUserId) return null;
      let id = user?.id;
      if (!id) {
        const address = entry.email ?? email;
        if (!address || !(await emailFree(address))) return null;
        id = (await insertUser.run(entry.username ?? (await freeHandle(address)), entry.name, passwordHash, address, 0)).lastInsertRowid;
      }
      return { user: await publicUser.get(id), workspaceId: await joinWorkspace(entry, id, token) };
    });
  }

  async function createGoogleUser({ subject, email, name }, inviteToken) {
    return transaction(async () => {
      if ((await googleUser.get(subject))) return null;
      const invite = inviteToken && (await invitation(inviteToken));
      if (inviteToken && (!invite || (await invitee(invite)))) return null;
      // Google has verified this address; it's kept unless another account already signs in with it.
      const googleEmail = accountEmail(email);
      const address = invite?.email ?? (googleEmail && (await emailFree(googleEmail)) ? googleEmail : null);
      const username = invite?.username ?? (await freeHandle(address ?? googleEmail ?? 'google@account'));
      const id = (await insertUser.run(username, invite?.name || name, null, address, address && address === googleEmail ? 1 : 0)).lastInsertRowid;
      await connectGoogle.run(id, subject);
      const workspaceId = invite ? (await joinWorkspace(invite, id, inviteToken)) :
        (await insertOwnedWorkspace(`${name.slice(0, 58)}’s workspace`, id, 'live', false)).id;
      return { user: await publicUser.get(id), workspaceId };
    });
  }

  // Signing up with an email address: a link to it, which opens the step that chooses a name and password.
  async function requestSignup(email) { return transaction(async () => {
    const token = makeToken();
    await pruneSignups.run(Date.now());
    await saveSignup.run(tokenHash(token), email, Date.now() + day);
    return token;
  }); }

  const signupEmail = async token => tokenPattern.test(token) ? (await findSignup.get(tokenHash(token), Date.now()))?.email ?? null : null;

  // The account and its own workspace, once the address's owner has opened the link. Null when the link has expired or
  // been used; { conflict } when another account started signing in with the address meanwhile.
  async function createEmailUser(token, name, passwordHash) {
    return transaction(async () => {
      const email = await signupEmail(token);
      if (!email) return null;
      if (!(await emailFree(email))) return { conflict: true, email };
      const id = (await insertUser.run(await freeHandle(email), name, passwordHash, email, 1)).lastInsertRowid;
      const workspaceId = (await insertOwnedWorkspace(`${name.slice(0, 58)}’s workspace`, id, 'live', false)).id;
      await dropSignups.run(email);
      return { user: await publicUser.get(id), workspaceId };
    });
  }

  async function newSession(userId) { return transaction(async () => {
    const token = makeToken();
    await pruneSessions.run(Date.now());
    await insertSession.run(tokenHash(token), userId, Date.now() + sessionSeconds * 1000);
    return token;
  }); }

  async function sessionInfo(token) {
    const row = tokenPattern.test(token) && (await findSession.get(tokenHash(token), Date.now()));
    if (!row) return null;
    const { expiresAt, ...user } = row;
    return { user, issuedAt: expiresAt - sessionSeconds * 1000 };
  }

  // Change an account's sign-in address. False when another account already uses it.
  // Reset links went to the old address, so they stop working.
  async function setEmail(id, email, verified = false) { return transaction(async () => {
    if (!(await emailFree(email, id))) return false;
    await updateEmail.run(email, verified ? 1 : 0, id);
    await dropEmailChange.run(id);
    await dropResets.run(id, Date.now());
    return true;
  }); }

  // A new password ends every session and every outstanding reset link.
  async function setPassword(id, passwordHash) { return transaction(async () => {
    await updatePassword.run(passwordHash, id);
    await dropResets.run(id, Date.now());
    await deleteUserSessions.run(id);
  }); }

  // A teammate's new address, waiting for them to open the link sent to it.
  async function requestEmailChange(id, email) {
    const token = makeToken();
    await savePendingEmail.run(id, email, tokenHash(token), Date.now() + day);
    return token;
  }

  // Only for the account that asked, signed in: someone else could ask for this address and hope its owner opens the link,
  // which would leave them a way into an account that looks like the owner's.
  async function confirmEmailChange(token, signedInAs) {
    if (!tokenPattern.test(token)) return null;
    return transaction(async () => {
      const change = await findEmailChange.get(tokenHash(token), Date.now());
      if (!change) return null;
      if (change.userId !== signedInAs) return { otherAccount: true };
      const previous = (await userById.get(change.userId)).email;
      if (!(await setEmail(change.userId, change.email, true))) return { conflict: true };
      return { userId: change.userId, email: change.email, previous };
    });
  }

  async function requestPasswordReset(id) { return transaction(async () => {
    const token = makeToken();
    await dropResets.run(id, Date.now());
    await saveReset.run(tokenHash(token), id, Date.now() + 60 * 60 * 1000);
    return token;
  }); }

  const passwordReset = async token => tokenPattern.test(token) ? (await findReset.get(tokenHash(token), Date.now())) ?? null : null;

  // Only someone who receives the account's mail gets this link, so whoever else set up a way in loses it: Claude
  // connections, a waiting change of address and the Google account (one with the same address connects again by itself).
  // Two-factor sign-in goes too while the address was unproven. For an account from before addresses were checked it stays,
  // since most likely its owner turned it on.
  async function completePasswordReset(token, passwordHash) {
    return transaction(async () => {
      const reset = await passwordReset(token);
      if (!reset) return null;
      const { emailVerified } = await userById.get(reset.userId);
      await setPassword(reset.userId, passwordHash);
      await dropEmailChange.run(reset.userId);
      const now = Date.now();
      await revokeClaudeGrantTokens.run(now, reset.userId);
      await revokeClaudeGrants.run(now, reset.userId);
      await revokeClaudeTokens.run(now, reset.userId);
      await dropGoogle.run(reset.userId);
      if (emailVerified === 0) {
        await dropTotpRecovery.run(reset.userId);
        await dropTotp.run(reset.userId);
      }
      await verifyEmail.run(reset.userId, reset.email);
      return reset;
    });
  }

  return {
    findUser: username => findUser.get(username),
    // The account a sign-in form names: an email address, or the username of an account with no address yet.
    signInUser: identifier => identifier.includes('@') ? emailUser.get(accountEmail(identifier) ?? '') : legacyUser.get(identifier),
    emailUser: email => emailUser.get(email),
    credentials: id => userById.get(id),
    invitee,
    emailFree,
    setEmail,
    // Fill in a missing address (for example from Google) when no other account uses it.
    adoptEmail: async (id, email) => { return transaction(async () => {
      const address = accountEmail(email);
      return Boolean(address && !(await userById.get(id))?.email && (await setEmail(id, address, true)));
    }); },
    // Google vouches for the address, so the account's own address is proven when it is the same one.
    confirmEmail: async (id, email) => { await verifyEmail.run(id, accountEmail(email) ?? ''); },
    setPassword,
    pendingEmail: async id => (await pendingEmail.get(id, Date.now()))?.email ?? null,
    requestEmailChange,
    cancelEmailChange: id => dropEmailChange.run(id),
    confirmEmailChange,
    requestPasswordReset,
    passwordReset,
    completePasswordReset,
    user: id => publicUser.get(id),
    googleUser: subject => googleUser.get(subject),
    hasGoogleAccount: async id => Boolean((await googleAccount.get(id))),
    connectGoogle: async (id, subject) => Boolean((await connectGoogle.run(id, subject)).changes),
    createGoogleUser,
    requestSignup,
    signupEmail,
    createEmailUser,
    sessionInfo,
    sessionUser: async token => (await sessionInfo(token))?.user ?? null,
    removeSession: async token => { if (tokenPattern.test(token)) await deleteSession.run(tokenHash(token)); },
    revokeUserSessions: user => deleteUserSessions.run(user),
    newSession, createWorkspace, invite, invitation, acceptInvitation,
    workspaces: (id, issuedAt = Number.MAX_SAFE_INTEGER) => allWorkspaces.all(id, issuedAt),
    workspaceFor: (workspace, user, issuedAt = Number.MAX_SAFE_INTEGER) => workspaceFor.get(workspace, user, issuedAt),
    workspaceById: id => workspaceById.get(id),
    isDeveloper: async id => (await workspaceById.get(id))?.environment === 'developer',
    workspaceBySlug: slug => workspaceBySlug.get(slug),
    member: (workspace, user) => findMember.get(workspace, user),
    createProvisionedUser: async (username, name, passwordHash, email = null) => (await insertUser.run(username, name, passwordHash, email, 0)).lastInsertRowid,
    setProvisionedMembership: (workspace, user, role, seat, since) => insertMember.run(workspace, user, role, seat, since),
    assignable: async (workspace, user) => (await findMember.get(workspace, user))?.seat === 'full',
    globalAvatarUrl: async id => accountAvatarUrl((await globalAvatarMeta.get(id))?.revision),
    members: async workspace => (await listMembers.all(workspace)).map(({ avatarVersion, ...member }) => {
      const avatarUrl = workspaceAvatarUrl(workspace, member.id, avatarVersion);
      return avatarUrl ? { ...member, avatarUrl } : member;
    }),
  };
}
