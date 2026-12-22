import { randomBytes, X509Certificate } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';
import { tokenHash, tokenPattern } from './accounts.mjs';

const protocol = 'urn:oasis:names:tc:SAML:2.0:protocol';
const assertion = 'urn:oasis:names:tc:SAML:2.0:assertion';
const signature = 'http://www.w3.org/2000/09/xmldsig#';
const persistent = 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent';
const loginAge = 300_000;
const proofAge = 28_800_000;
let samlLibrary;

function fail(status, message) { throw Object.assign(new Error(message), { status }); }

const direct = (node, namespace, name) => Array.from(node?.childNodes ?? []).filter(child => child.nodeType === 1 &&
  child.namespaceURI === namespace && child.localName === name);

function root(xml, namespace, localName) {
  if (typeof xml !== 'string' || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('Unsupported XML document.');
  const error = () => { throw new Error('Invalid XML document.'); };
  const doc = new DOMParser({ errorHandler: { warning: error, error, fatalError: error } }).parseFromString(xml, 'application/xml');
  const node = doc.documentElement;
  if (node?.namespaceURI !== namespace || node.localName !== localName) throw new Error('Unexpected SAML message.');
  return node;
}

function one(node, namespace, name) {
  const matches = direct(node, namespace, name);
  if (matches.length !== 1) throw new Error('Unexpected SAML document shape.');
  return matches[0];
}

function certificate(pem, now) {
  const cert = new X509Certificate(pem);
  if (cert.publicKey.asymmetricKeyType !== 'rsa' || cert.publicKey.asymmetricKeyDetails.modulusLength < 2048 ||
      Date.parse(cert.validFrom) > now || Date.parse(cert.validTo) <= now) throw new Error('Select a current RSA certificate of at least 2048 bits.');
  return cert.toString();
}

function signedResponse(xml, cert) {
  const unsigned = root(xml, protocol, 'Response');
  const element = one(unsigned, signature, 'Signature');
  const validator = new SignedXml({ publicCert: cert, getCertFromKeyInfo: () => null });
  validator.loadSignature(element);
  const references = validator.getReferences();
  if (!/^http:\/\/www\.w3\.org\/2001\/04\/xmldsig-more#rsa-sha(?:256|384|512)$/.test(validator.signatureAlgorithm) || references.length !== 1 ||
      !/^http:\/\/www\.w3\.org\/2001\/04\/(?:xmlenc#sha(?:256|512)|xmldsig-more#sha384)$/.test(references[0].digestAlgorithm) ||
      !validator.checkSignature(xml)) throw new Error('Invalid SAML signature.');
  const [verified] = validator.getSignedReferences();
  return root(verified, protocol, 'Response');
}

function endpoints(origin, slug) {
  const base = `${origin}/saml/${slug}`;
  return { login: `${base}/login`, callback: `${base}/consume`, entityId: `${base}/metadata` };
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openWorkspaceSaml(db, transaction, accounts, audit) {
  const setting = db.prepare(`SELECT idp_issuer AS idpIssuer,entry_point AS entryPoint,certificate,enforced,revision FROM workspace_saml WHERE workspace_id=?`);
  const save = db.prepare(`INSERT INTO workspace_saml(workspace_id,idp_issuer,entry_point,certificate) VALUES(?,?,?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET idp_issuer=excluded.idp_issuer,entry_point=excluded.entry_point,
    certificate=excluded.certificate,revision=workspace_saml.revision+1`);
  const enforce = db.prepare('UPDATE workspace_saml SET enforced=? WHERE workspace_id=?');
  const subjectFor = db.prepare('SELECT user_id AS id FROM workspace_saml_subjects WHERE workspace_id=? AND subject=?');
  const managedFor = db.prepare(`SELECT user_id AS id FROM workspace_scim_users WHERE workspace_id=? AND external_id=? AND active=1 AND deleted_at IS NULL`);
  const listSubjects = db.prepare(`SELECT s.subject,s.user_id AS user,u.name FROM workspace_saml_subjects s
    JOIN users u ON u.id=s.user_id WHERE s.workspace_id=? ORDER BY u.name,s.subject`);
  const setSubject = db.prepare(`INSERT INTO workspace_saml_subjects(workspace_id,subject,user_id) VALUES(?,?,?)
    ON CONFLICT(workspace_id,user_id) DO UPDATE SET subject=excluded.subject`);
  const deleteSubject = db.prepare('DELETE FROM workspace_saml_subjects WHERE workspace_id=? AND user_id=?');
  const invalidate = db.prepare('UPDATE workspace_saml SET revision=revision+1 WHERE workspace_id=?');
  const addRequest = db.prepare(`INSERT INTO workspace_saml_requests(digest,workspace_id,revision,request_id,expected_user,source_session,expires_at)
    VALUES(?,?,?,?,?,?,?)`);
  const consumeRequest = db.prepare(`DELETE FROM workspace_saml_requests WHERE workspace_id=? AND digest=? AND expires_at>?
    RETURNING revision,request_id AS requestId,expected_user AS expectedUser,source_session AS sourceSession`);
  const pruneRequests = db.prepare('DELETE FROM workspace_saml_requests WHERE expires_at<=?');
  const pruneCache = db.prepare('DELETE FROM workspace_saml_cache WHERE workspace_id=? AND expires_at<=?');
  const addCache = db.prepare(`INSERT INTO workspace_saml_cache(workspace_id,key,value,expires_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING`);
  const getCache = db.prepare('SELECT value FROM workspace_saml_cache WHERE workspace_id=? AND key=? AND expires_at>?');
  const takeCache = db.prepare('DELETE FROM workspace_saml_cache WHERE workspace_id=? AND key=? AND expires_at>? RETURNING value');
  const grant = db.prepare(`INSERT INTO workspace_saml_grants(workspace_id,session_hash,revision,expires_at) VALUES(?,?,?,?)
    ON CONFLICT(workspace_id,session_hash) DO UPDATE SET revision=excluded.revision,expires_at=excluded.expires_at`);
  const getGrant = db.prepare(`SELECT 1 FROM workspace_saml_grants g JOIN workspace_saml s ON s.workspace_id=g.workspace_id AND s.revision=g.revision
    WHERE g.workspace_id=? AND g.session_hash=? AND g.expires_at>?`);
  const transfer = db.prepare(`INSERT INTO workspace_saml_grants(workspace_id,session_hash,revision,expires_at)
    SELECT g.workspace_id,?,g.revision,g.expires_at FROM workspace_saml_grants g
    JOIN sessions old ON old.token_hash=g.session_hash AND old.user_id=? AND old.expires_at>?
    WHERE g.session_hash=? AND g.expires_at>? ON CONFLICT DO NOTHING`);
  const removeSession = db.prepare('DELETE FROM sessions WHERE token_hash=? AND user_id=?');
  const currentSession = db.prepare('SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?');
  const restrictedSession = db.prepare('SELECT 1 FROM workspace_saml_sessions WHERE session_hash=?');
  const restrictSession = db.prepare('INSERT INTO workspace_saml_sessions(session_hash) VALUES(?)');

  async function options(workspace, policy, origin, requestId) {
    if (origin.startsWith('https:') && !policy.entryPoint.startsWith('https:'))
      fail(409, 'Configure an HTTPS identity provider for this deployment.');
    const { callback, entityId } = endpoints(origin, workspace.slug);
    const { SAML } = await (samlLibrary ??= import('@node-saml/node-saml'));
    const id = workspace.id;
    const cacheProvider = {
      async saveAsync(key, value) {
        const now = Date.now();
        await pruneCache.run(id, now);
        return (await addCache.run(id, key, value, now + loginAge)).changes ? { value, createdAt: now } : null;
      },
      async saveIfAbsentAsync(key, value, expiresAt) {
        await pruneCache.run(id, Date.now());
        return Boolean((await addCache.run(id, key, value, expiresAt)).changes);
      },
      async getAsync(key) { return (await getCache.get(id, key, Date.now()))?.value ?? null; },
      async consumeAsync(key) { return (await takeCache.get(id, key, Date.now()))?.value ?? null; },
      async removeAsync(key) { return key ? (await takeCache.get(id, key, Date.now()))?.value ?? null : null; },
    };
    return new SAML({ callbackUrl: callback, entryPoint: policy.entryPoint, issuer: entityId, audience: entityId,
      idpIssuer: policy.idpIssuer, idpCert: certificate(policy.certificate, Date.now()), identifierFormat: persistent,
      validateInResponseTo: 'always', requestIdExpirationPeriodMs: loginAge, maxAssertionAgeMs: loginAge, acceptedClockSkewMs: 0,
      wantAuthnResponseSigned: true, wantAssertionsSigned: false, rejectReplayedAssertions: true,
      signatureAlgorithm: 'sha256', digestAlgorithm: 'sha256', cacheProvider, ...(requestId && { generateUniqueId: () => requestId }) });
  }

  function verifiedIdentity(workspace, origin, policy, flow, profile) {
    const now = Date.now();
    const { callback, entityId } = endpoints(origin, workspace.slug);
    const verified = root(profile.getAssertionXml(), assertion, 'Assertion');
    const issuer = one(verified, assertion, 'Issuer').textContent;
    const subject = one(verified, assertion, 'Subject');
    const name = one(subject, assertion, 'NameID');
    const recipient = direct(subject, assertion, 'SubjectConfirmation').filter(node => node.getAttribute('Method') === 'urn:oasis:names:tc:SAML:2.0:cm:bearer');
    if (recipient.length !== 1) throw new Error('Missing bearer confirmation.');
    const confirmation = one(recipient[0], assertion, 'SubjectConfirmationData');
    const conditions = one(verified, assertion, 'Conditions');
    const restrictions = direct(conditions, assertion, 'AudienceRestriction');
    const auth = one(verified, assertion, 'AuthnStatement');
    const expiry = auth.hasAttribute('SessionNotOnOrAfter') ? Date.parse(auth.getAttribute('SessionNotOnOrAfter')) : now + proofAge;
    const instant = Date.parse(verified.getAttribute('IssueInstant'));
    const identity = name.textContent;
    if (issuer !== policy.idpIssuer || name.getAttribute('Format') !== persistent || !identity || identity.length > 128 ||
        Array.from(name.childNodes).some(node => node.nodeType === 1) ||
        confirmation.getAttribute('InResponseTo') !== flow.requestId || confirmation.getAttribute('Recipient') !== callback ||
        !(Date.parse(confirmation.getAttribute('NotOnOrAfter')) > now) || !(Date.parse(conditions.getAttribute('NotOnOrAfter')) > now) ||
        !(instant <= now && instant > now - loginAge) || !(expiry > now) || !restrictions.length ||
        restrictions.some(restriction => !direct(restriction, assertion, 'Audience').some(node => node.textContent === entityId)))
      throw new Error('Invalid SAML assertion context.');
    return { identity, expires: Math.min(now + proofAge, expiry) };
  }

  async function access(workspace, sessionToken, now = Date.now()) {
    return Boolean(sessionToken && (await getGrant.get(workspace, tokenHash(sessionToken), now)));
  }

  return {
    access,
    restricted: async token => Boolean(token && (await restrictedSession.get(tokenHash(token)))),
    required: async workspace => Boolean((await setting.get(workspace))?.enforced),
    enforcedRevision: async workspace => {
      const row = await setting.get(workspace);
      return row?.enforced ? row.revision : null;
    },
    async settings(workspace, origin, token) {
      const config = await setting.get(workspace.id);
      return { config: config ? { ...config, enforced: Boolean(config.enforced) } : null, ...endpoints(origin, workspace.slug),
        verified: await access(workspace.id, token), subjects: await listSubjects.all(workspace.id), teammates: await accounts.members(workspace.id) };
    },
    async configure(workspace, actor, input, local) {
      const { idpIssuer, entryPoint, certificate: pem } = input;
      const url = typeof entryPoint === 'string' && URL.parse(entryPoint);
      if (typeof idpIssuer !== 'string' || !idpIssuer.trim() || idpIssuer.length > 300 || !url || entryPoint.length > 500 ||
          url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || local && url.protocol === 'http:' &&
          ['127.0.0.1', 'localhost'].includes(url.hostname)) || typeof pem !== 'string' || pem.length > 6_000)
        fail(400, 'Enter the IdP issuer, sign-in URL and signing certificate.');
      let cert;
      try { cert = certificate(pem, Date.now()); } catch { fail(400, 'Enter a current RSA signing certificate of at least 2048 bits.'); }
      await transaction(async () => {
        if ((await setting.get(workspace))?.enforced) fail(409, 'Disable required SAML before changing the identity provider.');
        await save.run(workspace, idpIssuer.trim(), url.href, cert);
        await audit(workspace, actor, 'Configured SAML provider', idpIssuer.trim(), url.hostname);
      });
    },
    async bind(workspace, actor, { user, subject }) {
      if (!Number.isSafeInteger(user) || !(await accounts.member(workspace, user)) || (subject !== null &&
          (typeof subject !== 'string' || !subject.trim() || subject.length > 128))) fail(400, 'Choose a teammate and enter their persistent SAML NameID.');
      await transaction(async () => {
        const policy = await setting.get(workspace);
        if (!policy || policy.enforced) fail(409, 'Configure the provider and disable enforcement before editing an explicit binding.');
        if (subject === null) await deleteSubject.run(workspace, user);
        else {
          const identity = subject.trim();
          const manual = (await subjectFor.get(workspace, identity))?.id;
          const managed = (await managedFor.get(workspace, identity))?.id;
          if (manual && manual !== user || managed && managed !== user) fail(409, 'That SAML identity is already bound to another teammate.');
          await setSubject.run(workspace, identity, user);
        }
        await invalidate.run(workspace);
        await audit(workspace, actor, 'Changed SAML account binding', (await accounts.user(user)).name, 'Workspace account binding changed');
      });
    },
    async enforce(workspace, actor, sessionToken, enabled) {
      if (typeof enabled !== 'boolean') fail(400, 'Choose whether to require SAML sign-in.');
      await transaction(async () => {
        if (!(await setting.get(workspace)) || !(await access(workspace, sessionToken))) fail(409, 'Sign in through this provider before changing enforcement.');
        await enforce.run(Number(enabled), workspace);
        await audit(workspace, actor, enabled ? 'Required SAML sign-in' : 'Made SAML sign-in optional', 'Workspace authentication', 'Owner verified through SAML');
      });
    },
    async metadata(workspace, origin) {
      const policy = await setting.get(workspace.id);
      if (!policy) fail(404, 'SAML sign-in is unavailable.');
      return (await options(workspace, policy, origin)).generateServiceProviderMetadata(null, null);
    },
    async start(workspace, origin, auth) {
      const policy = await setting.get(workspace.id);
      if (!policy) fail(404, 'SAML sign-in is unavailable.');
      const state = randomBytes(32).toString('base64url');
      const requestId = '_' + randomBytes(20).toString('hex');
      const client = await options(workspace, policy, origin, requestId);
      if ((await setting.get(workspace.id))?.revision !== policy.revision) fail(409, 'SAML configuration changed. Start sign-in again.');
      const now = Date.now();
      await pruneRequests.run(now);
      await addRequest.run(tokenHash(state), workspace.id, policy.revision, requestId, auth?.user?.id ?? null,
        auth?.token ? tokenHash(auth.token) : null, now + loginAge);
      const destination = await client.getAuthorizeUrlAsync(state);
      return { state, destination };
    },
    async finish(workspace, origin, state, response, auth) {
      const now = Date.now();
      const policy = await setting.get(workspace.id);
      const flow = tokenPattern.test(state) && (await consumeRequest.get(workspace.id, tokenHash(state), now));
      if (!policy || !flow || flow.revision !== policy.revision || typeof response !== 'string' || response.length > 215_000 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(response) || response.length % 4) fail(401, 'SAML sign-in expired or could not be verified.');
      let result;
      try {
        const xml = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(response, 'base64'));
        const verified = signedResponse(xml, certificate(policy.certificate, now));
        const callback = endpoints(origin, workspace.slug).callback;
        const status = one(verified, protocol, 'Status');
        if (verified.getAttribute('Version') !== '2.0' || verified.getAttribute('Destination') !== callback || verified.getAttribute('InResponseTo') !== flow.requestId ||
            one(status, protocol, 'StatusCode').getAttribute('Value') !== 'urn:oasis:names:tc:SAML:2.0:status:Success' ||
            one(verified, assertion, 'Issuer').textContent !== policy.idpIssuer) throw new Error('Invalid SAML response context.');
        const client = await options(workspace, policy, origin);
        const { profile, loggedOut } = await client.validatePostResponseAsync({ SAMLResponse: response });
        if (!profile || loggedOut) throw new Error('Missing signed assertion.');
        result = verifiedIdentity(workspace, origin, policy, flow, profile);
      } catch { fail(401, 'SAML sign-in expired or could not be verified.'); }
      return transaction(async () => {
        if ((await setting.get(workspace.id))?.revision !== policy.revision) fail(401, 'SAML configuration changed. Start sign-in again.');
        const manual = (await subjectFor.get(workspace.id, result.identity))?.id;
        const managed = (await managedFor.get(workspace.id, result.identity))?.id;
        const user = manual ?? managed;
        if (!user || manual && managed && manual !== managed || flow.expectedUser && flow.expectedUser !== user || auth?.user?.id && auth.user.id !== user ||
            !(await accounts.workspaceFor(workspace.id, user, Date.now()))) fail(403, 'Your SAML identity does not have access to this workspace.');
        const token = await accounts.newSession(user);
        const digest = tokenHash(token);
        if (!flow.sourceSession || !(await currentSession.get(flow.sourceSession, user, now)) || (await restrictedSession.get(flow.sourceSession)))
          await restrictSession.run(digest);
        if (flow.sourceSession && flow.expectedUser === user) {
          await transfer.run(digest, user, now, flow.sourceSession, now);
          await removeSession.run(flow.sourceSession, user);
        }
        await grant.run(workspace.id, digest, policy.revision, result.expires);
        await audit(workspace.id, user, 'Signed in through SAML', (await accounts.user(user)).name, 'Verified workspace identity');
        return token;
      });
    },
  };
}
