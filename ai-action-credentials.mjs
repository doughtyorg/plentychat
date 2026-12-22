import {
  createCipheriv, createDecipheriv, generateKeyPair, privateDecrypt, publicEncrypt, randomBytes,
} from 'node:crypto';
import { promisify } from 'node:util';

// Only the public half leaves the process. Scope imports to the requesting
// workspace owner, a short time window, and the original unmodified bundle.
const keys = new Map();
const lifetime = 15 * 60_000;
const generate = promisify(generateKeyPair);

export async function issueActionImportKey(workspaceId, actorId) {
  const { publicKey, privateKey } = await generate('rsa', { modulusLength: 2048 });
  const id = workspaceId + '/' + actorId;
  const entry = { privateKey, expires: Date.now() + lifetime };
  keys.set(id, entry);
  setTimeout(() => { if (keys.get(id) === entry) keys.delete(id); }, lifetime).unref();
  return publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
}

// For use by the operator's local tooling. Never put unencrypted credentials in
// the action definitions themselves. credentials is a map keyed by action name.
export function sealActionCredentials(publicKey, bundle, credentials) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(bundle)));
  const data = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
  const wrapped = publicEncrypt({
    key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki', oaepHash: 'sha256',
  }, key);
  return { ...bundle, sealedCredentials: Buffer.concat([wrapped, iv, cipher.getAuthTag(), data]).toString('base64url') };
}

export function openActionCredentials(workspaceId, actorId, input) {
  if (!Object.hasOwn(input, 'sealedCredentials')) return {};
  const id = workspaceId + '/' + actorId;
  const entry = keys.get(id);
  try {
    if (!entry || Date.now() >= entry.expires || typeof input.sealedCredentials !== 'string') throw new Error();
    const { sealedCredentials, ...bundle } = input;
    const bytes = Buffer.from(sealedCredentials, 'base64url');
    const key = privateDecrypt({ key: entry.privateKey, oaepHash: 'sha256' }, bytes.subarray(0, 256));
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(256, 268));
    decipher.setAuthTag(bytes.subarray(268, 284));
    decipher.setAAD(Buffer.from(JSON.stringify(bundle)));
    const credentials = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(284)), decipher.final()]).toString('utf8'));
    if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) throw new Error();
    keys.delete(id);
    return credentials;
  } catch {
    throw Object.assign(new Error('Could not open these credentials. Generate a new import key and seal the original bundle again.'), { status: 400 });
  }
}
