import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export const googleCallback = '/auth/google/callback';
const authorizationEndpoint = 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const issuers = ['https://accounts.google.com', 'accounts.google.com'];
const emailPattern = /^[^\s@]+@[^\s@]+$/;
const randomToken = () => randomBytes(32).toString('base64url');

export function configureGoogleAuth(env) {
  const clientId = env.SUPPORT_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.SUPPORT_GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;

  const pending = new Map();
  const signingKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

  function remember(flow, seconds) {
    const now = Date.now();
    for (const [proof, entry] of pending) if (entry.expiresAt <= now) pending.delete(proof);
    if (pending.size >= 2_500) return null;
    const proof = randomToken();
    pending.set(proof, { ...flow, expiresAt: now + seconds * 1000 });
    return proof;
  }

  function request(proof, origin, session) {
    const flow = pending.get(proof);
    if (!flow) return null;
    if (flow.expiresAt <= Date.now()) {
      pending.delete(proof);
      return null;
    }
    return flow.origin === origin && flow.session === session ? flow : null;
  }

  async function profile(code, flow) {
    const response = await fetch(tokenEndpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000),
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, code_verifier: flow.verifier,
        redirect_uri: flow.origin + googleCallback, grant_type: 'authorization_code' }),
    });
    if (!response.ok) throw new Error('Google returned an unsuccessful token response.');
    const { id_token: token } = await response.json();
    if (typeof token !== 'string' || token.length > 16_384) throw new Error('Google did not return a valid ID token.');
    const { payload } = await jwtVerify(token, signingKeys, { issuer: issuers, audience: clientId,
      algorithms: ['RS256'], requiredClaims: ['exp', 'sub'], maxTokenAge: '10 minutes', clockTolerance: 60 });
    const { aud, azp, nonce, sub, email, email_verified, name } = payload;
    if (aud !== clientId || (azp !== undefined && azp !== clientId) || nonce !== flow.nonce ||
        typeof sub !== 'string' || !sub.length || sub.length > 255 ||
        email_verified !== true || typeof email !== 'string' || email.length > 254 || !emailPattern.test(email))
      throw new Error('Google ID token claims could not be verified.');
    const displayName = typeof name === 'string' ? name.replace(/\p{Cc}/gu, '').trim().slice(0, 80).toWellFormed() : '';
    return { subject: sub, email, name: displayName || email.split('@')[0].slice(0, 80).toWellFormed() };
  }

  return {
    start(context) {
      const state = randomToken();
      const nonce = randomToken();
      const verifier = randomToken();
      const proof = remember({ ...context, state, nonce, verifier }, 600);
      if (!proof) return null;
      const params = new URLSearchParams({ client_id: clientId, redirect_uri: context.origin + googleCallback,
        response_type: 'code', scope: 'openid email profile', state, nonce, prompt: 'select_account',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
      return { proof, destination: `${authorizationEndpoint}?${params}` };
    },
    callback(proof, origin, session, state) {
      const flow = request(proof, origin, session);
      if (!flow?.state || flow.state !== state) return null;
      pending.delete(proof);
      return flow;
    },
    profile,
    requireVerification: context => remember(context, 300),
    verification(proof, origin, session) {
      const flow = request(proof, origin, session);
      return flow?.verifyUser ? flow : null;
    },
    clear: proof => pending.delete(proof),
  };
}
