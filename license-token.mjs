// The signed license that turns Pro on for one workspace of a self-hosted server. plentychat.co signs it with a private
// key (pro-licenses.mjs); servers, and the AI engine itself, check it with the public key below.
import { createPublicKey, sign, verify } from 'node:crypto';

export const licensePublicKey = 'MCowBQYDK2VwAyEAZpOfb15/xBlwDYURG4wLjeoE8XwnLcxtjLp31SHdeCo=';

/** @param {string} value An Ed25519 public key: base64 of its SPKI DER form. */
export const readPublicKey = value => createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' });

export const signData = (data, privateKey) => sign(null, Buffer.from(data), privateKey).toString('base64url');

/** @param {string | Buffer} data @param {unknown} signature @param {import('node:crypto').KeyObject} publicKey */
export function signedBy(data, signature, publicKey) {
  if (typeof signature !== 'string' || !/^[\w-]{86}$/.test(signature)) return false;
  return verify(null, Buffer.from(data), publicKey, Buffer.from(signature, 'base64url'));
}

export function signLicense(claims, privateKey) {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${body}.${signData(`license:${body}`, privateKey)}`;
}

// What the license says, or null when it isn't ours. The caller compares the workspace and expiry (licenseCovers).
export function readLicense(token, publicKey) {
  const [body, signature, extra] = String(token ?? '').split('.');
  if (!body || extra !== undefined || !signedBy(`license:${body}`, signature, publicKey)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export const licenseCovers = (claims, workspace, now = Date.now()) =>
  claims?.plan === 'pro' && claims.workspace === workspace && Number.isSafeInteger(claims.expiresAt) && claims.expiresAt > now;
