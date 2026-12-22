import { randomBytes, randomUUID } from 'node:crypto';
import { accountEmail, hashPassword, tokenHash } from './accounts.mjs';
import { mapInOrder } from './in-order.mjs';

export const scimSchema = Object.freeze({ user: 'urn:ietf:params:scim:schemas:core:2.0:User',
  group: 'urn:ietf:params:scim:schemas:core:2.0:Group', service: 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig',
  patch: 'urn:ietf:params:scim:api:messages:2.0:PatchOp', list: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
  error: 'urn:ietf:params:scim:api:messages:2.0:Error' });
const idPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const usernamePattern = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const values = { none: null, owner: { role: 'owner', seat: 'full' }, full: { role: 'member', seat: 'full' }, limited: { role: 'member', seat: 'limited' } };

function fail(status, message, scimType) {
  throw Object.assign(new Error(message), { status, scimType });
}

function text(value, max, message) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400, message, 'invalidValue');
  return value.trim();
}

function requiredSchema(input, expected) {
  if (!Array.isArray(input?.schemas) || !input.schemas.includes(expected)) fail(400, 'Include the SCIM schema for this resource.', 'invalidSyntax');
}

function external(value) {
  return value == null ? null : text(value, 128, 'Enter a valid external ID.');
}

export async function scimPassword(input) {
  if (input.password === undefined) return null;
  if (typeof input.password !== 'string' || input.password.length < 10 || input.password.length > 1024)
    fail(400, 'Use a local password of at least 10 characters.', 'invalidValue');
  return await hashPassword(input.password);
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./workspace-teammates.mjs').openWorkspaceTeammates>} teammates
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openWorkspaceScim(db, transaction, accounts, teammates, audit) {
  const credentials = db.prepare('SELECT last_four AS lastFour,created_at AS createdAt FROM workspace_scim_credentials WHERE workspace_id=?');
  const saveCredential = db.prepare(`INSERT INTO workspace_scim_credentials(workspace_id,owner_id,digest,last_four,created_at) VALUES(?,?,?,?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET owner_id=excluded.owner_id,digest=excluded.digest,last_four=excluded.last_four,created_at=excluded.created_at`);
  const disable = db.prepare('DELETE FROM workspace_scim_credentials WHERE workspace_id=?');
  const findCredential = db.prepare(`SELECT s.workspace_id AS workspace,s.owner_id AS actor,w.slug FROM workspace_scim_credentials s
    JOIN workspaces w ON w.id=s.workspace_id JOIN active_memberships m ON m.workspace_id=s.workspace_id AND m.user_id=s.owner_id
    WHERE s.digest=? AND w.slug=? AND m.role='owner' AND m.seat='full' AND NOT EXISTS (
      SELECT 1 FROM workspace_scim_users u WHERE u.workspace_id=s.workspace_id AND u.user_id=s.owner_id)`);
  const userFields = `a.id,a.external_id AS externalId,a.user_id AS user,e.username AS userName,e.email,e.name AS displayName,a.active`;
  const userTable = `FROM workspace_scim_users a JOIN users e ON e.id=a.user_id WHERE a.workspace_id=? AND a.deleted_at IS NULL`;
  const findUser = db.prepare(`SELECT ${userFields} ${userTable} AND a.id=?`);
  const listUsers = db.prepare(`SELECT ${userFields} ${userTable} ORDER BY a.id`);
  const managedUser = db.prepare('SELECT 1 FROM workspace_scim_users WHERE workspace_id=? AND user_id=?');
  const anyManagedWorkspace = db.prepare('SELECT 1 FROM workspace_scim_users WHERE user_id=? LIMIT 1');
  const addUser = db.prepare('INSERT INTO workspace_scim_users(workspace_id,id,user_id,external_id,active) VALUES(?,?,?,?,?)');
  const userExternal = db.prepare('SELECT 1 FROM workspace_scim_users WHERE workspace_id=? AND external_id=?');
  const changeUser = db.prepare('UPDATE workspace_scim_users SET active=? WHERE workspace_id=? AND id=?');
  const renameUser = db.prepare('UPDATE users SET name=? WHERE id=?');
  const deleteUser = db.prepare('UPDATE workspace_scim_users SET deleted_at=?,active=0 WHERE workspace_id=? AND id=?');
  const groupFields = 'id,external_id AS externalId,name AS displayName,role,seat';
  const findGroup = db.prepare(`SELECT ${groupFields} FROM workspace_scim_groups WHERE workspace_id=? AND id=?`);
  const listGroups = db.prepare(`SELECT ${groupFields} FROM workspace_scim_groups WHERE workspace_id=? ORDER BY name,id`);
  const addGroup = db.prepare('INSERT INTO workspace_scim_groups(workspace_id,id,external_id,name) VALUES(?,?,?,?)');
  const duplicateGroup = db.prepare('SELECT id FROM workspace_scim_groups WHERE workspace_id=? AND (external_id=? OR name=?) LIMIT 1');
  const renameGroup = db.prepare('UPDATE workspace_scim_groups SET name=? WHERE workspace_id=? AND id=?');
  const mapGroup = db.prepare('UPDATE workspace_scim_groups SET role=?,seat=? WHERE workspace_id=? AND id=?');
  const deleteGroup = db.prepare('DELETE FROM workspace_scim_groups WHERE workspace_id=? AND id=?');
  const groupMembers = db.prepare('SELECT user_id AS id FROM workspace_scim_group_members WHERE workspace_id=? AND group_id=? ORDER BY user_id');
  const userGroups = db.prepare(`SELECT g.id,g.name AS display FROM workspace_scim_group_members m JOIN workspace_scim_groups g
    ON g.workspace_id=m.workspace_id AND g.id=m.group_id WHERE m.workspace_id=? AND m.user_id=? ORDER BY g.name,g.id`);
  const activeMappings = db.prepare(`SELECT DISTINCT g.role,g.seat FROM workspace_scim_group_members m JOIN workspace_scim_groups g
    ON g.workspace_id=m.workspace_id AND g.id=m.group_id WHERE m.workspace_id=? AND m.user_id=? AND g.role IS NOT NULL`);
  const clearGroup = db.prepare('DELETE FROM workspace_scim_group_members WHERE workspace_id=? AND group_id=?');
  const clearUser = db.prepare('DELETE FROM workspace_scim_group_members WHERE workspace_id=? AND user_id=?');
  const addMember = db.prepare('INSERT INTO workspace_scim_group_members(workspace_id,group_id,user_id) VALUES(?,?,?)');

  async function currentUser(workspace, id) {
    const item = await findUser.get(workspace, id);
    if (!item) fail(404, 'SCIM user not found.');
    return item;
  }

  async function currentGroup(workspace, id) {
    const item = await findGroup.get(workspace, id);
    if (!item) fail(404, 'SCIM group not found.');
    return item;
  }

  async function reconcile({ workspace, actor }, id, now, removed) {
    const item = removed || (await currentUser(workspace, id));
    const applicable = removed || !item.active ? [] : (await activeMappings.all(workspace, id));
    await teammates.syncProvisionedSeat(workspace, actor, item.user, applicable.length === 1 ? applicable[0] : null, now);
  }

  async function memberValues(workspace, input) {
    if (!Array.isArray(input) || input.length > 200) fail(400, 'Send up to 200 members as an array.', 'invalidValue');
    return (await mapInOrder(input, async entry => {
      const id = entry?.value;
      if (typeof id !== 'string' || !idPattern.test(id)) fail(400, 'Use SCIM user IDs in the members array.', 'invalidValue');
      await currentUser(workspace, id);
      return id;
    }));
  }

  async function applyMembers(auth, group, revised, now) { return transaction(async () => {
    const { workspace } = auth;
    const original = (await groupMembers.all(workspace, group)).map(row => row.id);
    const members = [...new Set(revised)];
    if (members.length > 200) fail(400, 'A local group supports up to 200 members.', 'invalidValue');
    await clearGroup.run(workspace, group);
    for (const id of members) await addMember.run(workspace, group, id);
    for (const id of new Set([...original, ...members])) await reconcile(auth, id, now);
  }); }

  function userFieldsFrom(input, existing) {
    if (input.active !== undefined && typeof input.active !== 'boolean') fail(400, 'active must be true or false.', 'invalidValue');
    if (existing && (input.password !== undefined || input.userName !== undefined && input.userName !== existing.userName))
      fail(400, 'The provisioned username and password cannot be changed through SCIM.', 'mutability');
    const name = input.displayName ?? input.name?.formatted ?? existing?.displayName ?? input.userName;
    return { name: text(name, 80, 'Enter a display name of up to 80 characters.'), active: input.active ?? (existing ? Boolean(existing.active) : true) };
  }

  async function writeUser(auth, id, method, input, password, now) { return transaction(async () => {
    const { workspace, actor } = auth;
    if (id === undefined) {
      requiredSchema(input, scimSchema.user);
      const username = text(input.userName, 32, 'Enter a PlentyChat username.').toLowerCase();
      if (!usernamePattern.test(username)) fail(400, 'Use a PlentyChat username with 2 to 32 letters, digits, hyphens or underscores.', 'invalidValue');
      const externalId = external(input.externalId);
      if ((await accounts.findUser(username)) || externalId && (await userExternal.get(workspace, externalId)))
        fail(409, 'This username or external ID already exists.', 'uniqueness');
      if ((await listUsers.all(workspace)).length >= 500) fail(409, 'This workspace has reached its managed user limit.');
      const fields = userFieldsFrom(input);
      // The identity provider's primary address becomes the sign-in email unless another account already uses it.
      const emails = Array.isArray(input.emails) ? input.emails.filter(entry => entry && typeof entry === 'object') : [];
      const email = accountEmail((emails.find(entry => entry.primary === true) ?? emails[0])?.value);
      const user = await accounts.createProvisionedUser(username, fields.name, password, email && (await accounts.emailFree(email)) ? email : null);
      id = randomUUID();
      await addUser.run(workspace, id, user, externalId, +fields.active);
      await audit(workspace, actor, 'SCIM provisioned teammate', fields.name, 'Workspace seat requires a mapped group');
    } else {
      const existing = await currentUser(workspace, id);
      if (method === 'DELETE') {
        await clearUser.run(workspace, id);
        await deleteUser.run(now, workspace, id);
        await reconcile(auth, id, now, existing);
        await audit(workspace, actor, 'SCIM removed managed teammate', existing.displayName, 'Workspace access removed');
        return null;
      }
      const fields = userFieldsFrom(input, existing);
      await renameUser.run(fields.name, existing.user);
      await changeUser.run(+fields.active, workspace, id);
      await reconcile(auth, id, now);
      await audit(workspace, actor, 'SCIM updated teammate', fields.name, fields.active ? 'Active' : 'Suspended');
    }
    return currentUser(workspace, id);
  }); }

  async function writeGroup(auth, id, method, input, now) { return transaction(async () => {
    const { workspace, actor } = auth;
    if (method === 'DELETE') {
      const group = await currentGroup(workspace, id);
      const original = await groupMembers.all(workspace, id);
      await deleteGroup.run(workspace, id);
      for (const member of original) await reconcile(auth, member.id, now);
      await audit(workspace, actor, 'SCIM removed group', group.displayName, 'Group mapping removed');
      return null;
    }
    if (id === undefined) {
      requiredSchema(input, scimSchema.group);
      const name = text(input.displayName, 100, 'Enter a group display name.');
      const externalId = external(input.externalId);
      if ((await duplicateGroup.get(workspace, externalId, name))) fail(409, 'This group name or external ID already exists.', 'uniqueness');
      if ((await listGroups.all(workspace)).length >= 50) fail(409, 'This workspace has reached its managed group limit.');
      id = randomUUID();
      await addGroup.run(workspace, id, externalId, name);
      if (input.members !== undefined) await applyMembers(auth, id, await memberValues(workspace, input.members), now);
      await audit(workspace, actor, 'SCIM added group', name, 'Group is unmapped');
    } else {
      const old = await currentGroup(workspace, id);
      let name = old.displayName;
      let members = (await groupMembers.all(workspace, id)).map(row => row.id);
      for (const { op, path, value } of operations(input)) {
        if (path === 'displayName' && op === 'replace') name = text(value, 100, 'Enter a group display name.');
        else if (path === 'members' && op === 'replace') members = await memberValues(workspace, value);
        else if (path === 'members' && op === 'add') members.push(...await memberValues(workspace, value));
        else if (path === 'members' && op === 'remove') members = [];
        else if (op === 'remove' && /^members\[value eq "[a-f\d-]{36}"\]$/.test(path))
          members = members.filter(id => id !== path.slice(18, -2));
        else fail(400, 'Use a supported Group PATCH path.', 'invalidPath');
      }
      const duplicate = await duplicateGroup.get(workspace, null, name);
      if (duplicate && duplicate.id !== id) fail(409, 'This group name already exists.', 'uniqueness');
      await renameGroup.run(name, workspace, id);
      await applyMembers(auth, id, members, now);
      await audit(workspace, actor, 'SCIM updated group', name, 'Synchronized group membership');
    }
    return currentGroup(workspace, id);
  }); }

  function operations(input) {
    requiredSchema(input, scimSchema.patch);
    if (!Array.isArray(input.Operations) || !input.Operations.length || input.Operations.length > 20)
      fail(400, 'Send one to twenty SCIM patch operations.', 'invalidSyntax');
    return input.Operations.map(entry => {
      const op = typeof entry?.op === 'string' && entry.op.toLowerCase();
      if (!['add', 'replace', 'remove'].includes(op) || entry.path !== undefined && typeof entry.path !== 'string')
        fail(400, 'Use a supported SCIM patch operation.', 'invalidSyntax');
      return { op, path: entry.path ?? '', value: entry.value };
    });
  }

  function userPatch(input) {
    const data = {};
    for (const { op, path, value } of operations(input)) {
      if (op !== 'replace') fail(400, 'Use replace to update a SCIM user.', 'invalidSyntax');
      if (['active', 'displayName'].includes(path)) data[path] = value;
      else if (!path && value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => ['active', 'displayName'].includes(key)))
        Object.assign(data, value);
      else fail(400, 'Use active or displayName to update a SCIM user.', 'invalidPath');
    }
    return data;
  }

  async function resource(workspace, resourceType, row, base) {
    if (!row) return null;
    const user = resourceType === 'Users';
    return { schemas: [scimSchema[user ? 'user' : 'group']], id: row.id, ...(row.externalId !== null && { externalId: row.externalId }),
      displayName: row.displayName, ...(user ? { userName: row.userName, ...(row.email && { emails: [{ value: row.email, primary: true }] }),
        active: Boolean(row.active), groups: (await userGroups.all(workspace, row.id))
        .map(({ id, display }) => ({ value: id, display, $ref: `${base}/Groups/${id}` })) } : {
        members: (await groupMembers.all(workspace, row.id)).map(({ id }) => ({ value: id, $ref: `${base}/Users/${id}` })),
      }), meta: { resourceType: user ? 'User' : 'Group', location: `${base}/${resourceType}/${row.id}` } };
  }

  async function read({ workspace }, type, id, query, base) {
    const user = type === 'Users';
    if (id !== undefined) return resource(workspace, type, await (user ? currentUser : currentGroup)(workspace, id), base);
    let rows = await (user ? listUsers : listGroups).all(workspace);
    if (query.has('filter')) {
      const match = /^(userName|displayName|externalId) eq ("(?:[^"\\]|\\.)*")$/.exec(query.get('filter'));
      if (!match || !user && match[1] === 'userName') fail(400, 'Use an equality filter for a supported attribute.', 'invalidFilter');
      let value;
      try { value = JSON.parse(match[2]); } catch { fail(400, 'Use a valid filter value.', 'invalidFilter'); }
      rows = rows.filter(row => match[1] === 'externalId' ? row.externalId === value : row[match[1]].toLowerCase() === value.toLowerCase());
    }
    const start = Number(query.get('startIndex') ?? 1);
    const count = Number(query.get('count') ?? 100);
    if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(count) || count < 0)
      fail(400, 'Use a valid SCIM result range.', 'invalidValue');
    const resources = (await mapInOrder(rows.slice(start - 1, start - 1 + Math.min(count, 100)), row => resource(workspace, type, row, base)));
    return { schemas: [scimSchema.list], totalResults: rows.length, startIndex: start, itemsPerPage: resources.length, Resources: resources };
  }

  async function authenticate(secret, slug) {
    return /^scim_[\w-]{43}$/.test(secret) ? findCredential.get(tokenHash(secret), slug) : undefined;
  }

  async function settings(workspace) {
    return { credential: (await credentials.get(workspace)) ?? null, groups: (await mapInOrder((await listGroups.all(workspace)), async group => ({
      id: group.id, name: group.displayName, mapping: group.role === 'owner' ? 'owner' : group.seat ?? 'none', members: (await groupMembers.all(workspace, group.id)).length,
    }))) };
  }

  async function owner(workspace, actor) {
    if ((await accounts.member(workspace, actor))?.role !== 'owner' || (await managedUser.get(workspace, actor)))
      fail(403, 'Only a workspace owner outside SCIM can manage provisioning.');
  }

  return { authenticate, settings,
    async canSignIn(user) {
      return !(await anyManagedWorkspace.get(user)) || (await accounts.workspaces(user, Date.now())).length > 0;
    },
    async key(workspace, actor, enabled, now = Date.now()) {
      return transaction(async () => {
        await owner(workspace, actor);
        if (typeof enabled !== 'boolean') fail(400, 'Choose whether to enable a provisioning credential.');
        const secret = enabled ? 'scim_' + randomBytes(32).toString('base64url') : null;
        if (secret) await saveCredential.run(workspace, actor, tokenHash(secret), secret.slice(-4), now);
        else await disable.run(workspace);
        await audit(workspace, actor, enabled ? 'Created SCIM credential' : 'Revoked SCIM credential', 'Workspace provisioning', 'Credential changed');
        return { ...await settings(workspace), ...(secret && { secret }) };
      });
    },
    async mapping(workspace, actor, id, mapping, now = Date.now()) {
      return transaction(async () => {
        await owner(workspace, actor);
        if (!Object.hasOwn(values, mapping)) fail(400, 'Choose a workspace role and seat.');
        const group = await currentGroup(workspace, id);
        const next = values[mapping];
        await mapGroup.run(next?.role ?? null, next?.seat ?? null, workspace, id);
        for (const member of (await groupMembers.all(workspace, id))) await reconcile({ workspace, actor }, member.id, now);
        await audit(workspace, actor, 'Changed SCIM group mapping', group.displayName, mapping);
        return settings(workspace);
      });
    },
    read,
    async write(secret, slug, type, id, method, input, password, base, now = Date.now()) {
      return transaction(async () => {
        const auth = await authenticate(secret, slug);
        if (!auth) fail(401, 'Provide a valid workspace provisioning credential.');
        const user = type === 'Users';
        const row = user ? (await writeUser(auth, id, method, method === 'PATCH' ? userPatch(input) : input, password, now)) : (await writeGroup(auth, id, method, input, now));
        return resource(auth.workspace, type, row, base);
      });
    },
  };
}
