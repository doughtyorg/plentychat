import { createHash, createHmac } from 'node:crypto';

const sha256 = data => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

// Percent-encodes as AWS Signature Version 4 requires (RFC 3986). S3 object keys keep their slashes.
export function awsEncode(value, keepSlashes = false) {
  const encoded = encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  return keepSlashes ? encoded.replace(/%2F/g, '/') : encoded;
}

// Signs a request with AWS Signature Version 4 and returns the headers to send with it. The URL's path must already
// be encoded the way the service expects; Host is signed but left out of the result, because fetch sets it.
export function signAwsRequest({ method, url, headers = {}, body = '', region, service, credentials, date = new Date() }) {
  const target = new URL(url);
  const stamp = date.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = stamp.slice(0, 8);
  const payload = sha256(body);
  const values = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)]));
  values.set('host', target.host);
  values.set('x-amz-date', stamp);
  if (service === 's3') values.set('x-amz-content-sha256', payload);
  if (credentials.sessionToken) values.set('x-amz-security-token', credentials.sessionToken);
  const names = [...values.keys()].sort();
  const query = [...target.searchParams].map(([name, value]) => [awsEncode(name), awsEncode(value)])
    .sort(([a, x], [b, y]) => a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)
    .map(([name, value]) => name + '=' + value).join('&');
  const canonical = [method, target.pathname || '/', query,
    names.map(name => name + ':' + values.get(name).trim().replace(/\s+/g, ' ') + '\n').join(''),
    names.join(';'), payload].join('\n');
  const scope = [day, region, service, 'aws4_request'].join('/');
  const key = ['aws4_request'].reduce(hmac, [day, region, service].reduce(hmac, 'AWS4' + credentials.secretAccessKey));
  const signature = createHmac('sha256', key)
    .update(['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join('\n')).digest('hex');
  values.delete('host');
  values.set('authorization', 'AWS4-HMAC-SHA256 Credential=' + credentials.accessKeyId + '/' + scope +
    ', SignedHeaders=' + names.join(';') + ', Signature=' + signature);
  return Object.fromEntries(values);
}
