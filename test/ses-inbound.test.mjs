import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { signAwsRequest } from '../aws-signature.mjs';
import { configureSesInbound, maxSesMailBytes, oversizeNotice, sesReceipt, storedReceipt } from '../ses-inbound.mjs';

const credentials = { accessKeyId: 'AKIAFIXTURE000000001', secretAccessKey: 'fixture-secret-access-key-not-real' };
const queueUrl = 'https://sqs.us-east-1.amazonaws.com/123456789012/bettercom-inbound';

test('requests are signed as AWS Signature Version 4 specifies', () => {
  // Published examples: the Signature Version 4 test suite's get-vanilla and the Amazon S3 GetObject example.
  const vanilla = signAwsRequest({ method: 'GET', url: 'https://example.amazonaws.com/', region: 'us-east-1', service: 'service',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    date: new Date('2015-08-30T12:36:00Z') });
  assert.equal(vanilla.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
    'SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  assert.equal(vanilla.host, undefined);
  const object = signAwsRequest({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { Range: 'bytes=0-9' },
    region: 'us-east-1', service: 's3', credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }, date: new Date('2013-05-24T00:00:00Z') });
  assert.match(object.authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('SES settings must be complete, and receipts must come from an S3 action', () => {
  assert.equal(configureSesInbound({}), null);
  assert.throws(() => configureSesInbound({ SUPPORT_SES_INBOUND_QUEUE_URL: queueUrl }), /SUPPORT_SES_INBOUND_QUEUE_URL/);
  assert.throws(() => configureSesInbound({ SUPPORT_SES_INBOUND_QUEUE_URL: 'https://sqs.example.test/1/q',
    SUPPORT_SES_INBOUND_ACCESS_KEY_ID: credentials.accessKeyId, SUPPORT_SES_INBOUND_SECRET_ACCESS_KEY: credentials.secretAccessKey }), /SUPPORT_SES_INBOUND_QUEUE_URL/);
  const settings = { SUPPORT_SES_INBOUND_QUEUE_URL: queueUrl, SUPPORT_SES_INBOUND_ACCESS_KEY_ID: credentials.accessKeyId,
    SUPPORT_SES_INBOUND_SECRET_ACCESS_KEY: credentials.secretAccessKey };
  assert.deepEqual(configureSesInbound(settings), { queueUrl, region: 'us-east-1', credentials, endpoint: null, refile: [] });
  assert.deepEqual(configureSesInbound({ ...settings, SUPPORT_SES_INBOUND_REFILE: ' bettercom-inbound/mail/a,bettercom-inbound/mail/b  bettercom-inbound/mail/a ' }).refile,
    [{ bucket: 'bettercom-inbound', key: 'mail/a' }, { bucket: 'bettercom-inbound', key: 'mail/b' }]);
  for (const refile of ['mail-a', 'Bad_Bucket/mail/a', 'bettercom-inbound/', 's3://bettercom-inbound/mail/a'])
    assert.throws(() => configureSesInbound({ ...settings, SUPPORT_SES_INBOUND_REFILE: refile }), /SUPPORT_SES_INBOUND_REFILE/);

  const notification = { notificationType: 'Received', mail: { messageId: 'abc' }, receipt: {
    recipients: ['Inbox+X@Mail.example.test', 'inbox+x@mail.example.test'], dmarcPolicy: 'REJECT',
    spfVerdict: { status: 'FAIL' }, dkimVerdict: { status: 'PASS' }, dmarcVerdict: { status: 'FAIL' }, virusVerdict: { status: 'PASS' },
    action: { type: 'S3', bucketName: 'bettercom-inbound', objectKey: 'mail/abc' } } };
  const expected = { id: 'abc', bucket: 'bettercom-inbound', key: 'mail/abc', recipients: ['inbox+x@mail.example.test'],
    verdicts: { spam: 'UNKNOWN', virus: 'PASS', spf: 'FAIL', dkim: 'PASS', dmarc: 'FAIL', dmarcPolicy: 'reject' } };
  assert.deepEqual(sesReceipt(JSON.stringify(notification)), expected);
  assert.deepEqual(sesReceipt(JSON.stringify({ Type: 'Notification', Message: JSON.stringify(notification) })), expected);
  assert.equal(sesReceipt(JSON.stringify({ notificationType: 'AMAZON_SES_SETUP_NOTIFICATION' })), null);
  assert.equal(sesReceipt(JSON.stringify({ ...notification, receipt: { ...notification.receipt,
    action: { ...notification.receipt.action, bucketName: 'evil.example.com' } } })), null);
  assert.equal(sesReceipt('not json'), null);
});

// The header Amazon SES writes above each email it stores.
const sesHeader = (id, recipient, dmarc = 'pass') => ['Return-Path: <pat@strict.example.test>',
  'Received: from mail-eopbgr.outbound.protection.outlook.com (mail-eopbgr.outbound.protection.outlook.com [40.107.1.2])',
  ` by inbound-smtp.us-east-1.amazonaws.com with SMTP id ${id}`, ` for ${recipient};`, ' Fri, 19 Dec 2026 18:38:38 +0000 (UTC)',
  'X-SES-Spam-Verdict: PASS', 'X-SES-Virus-Verdict: PASS',
  'Received-SPF: fail (spfCheck: domain of strict.example.test does not designate 40.107.1.2 as permitted sender) client-ip=40.107.1.2;',
  'Authentication-Results: amazonses.com;', ' spf=fail (spfCheck: domain of strict.example.test does not designate 40.107.1.2 as permitted sender)',
  ' client-ip=40.107.1.2; envelope-from=pat@strict.example.test; helo=mail-eopbgr.outbound.protection.outlook.com;',
  ' dkim=pass header.i=@strict.example.test;', ` dmarc=${dmarc} header.from=strict.example.test;`];

test('a stored email names its recipient and checks, and one too large to read is filed from its header', () => {
  const head = Buffer.from([...sesHeader('abc123', 'Inbox+Tok@mail.example.test', 'fail'), 'From: Pat Lee <pat@strict.example.test>',
    'To: support@example.test', 'Subject: =?UTF-8?B?w4ljaGFudGlsbG9u?=', 'Message-ID: <sample@example.test>',
    'Content-Type: multipart/mixed;', ' boundary=parts', '', '--parts', 'Content-Type: text/plain', '', 'Private text'].join('\r\n'));
  assert.deepEqual(storedReceipt(head, 'bettercom-inbound', 'mail/abc123'), { id: 'abc123', bucket: 'bettercom-inbound', key: 'mail/abc123',
    recipients: ['inbox+tok@mail.example.test'], verdicts: { spam: 'PASS', virus: 'PASS', spf: 'FAIL', dkim: 'PASS', dmarc: 'FAIL',
      dmarcPolicy: null } });
  // A DMARC policy counts only as its own p= tag.
  const policy = text => storedReceipt(Buffer.from(`Authentication-Results: amazonses.com; ${text}\r\n\r\n`), 'b-1', 'mail/x').verdicts.dmarcPolicy;
  assert.equal(policy('dmarc=fail header.p=reject;'), null);
  assert.equal(policy('dmarc=fail (p=QUARANTINE) header.from=x.test;'), 'quarantine');
  // Without the Received line SES writes, nobody can tell whom it was for.
  assert.deepEqual(storedReceipt(Buffer.from('From: pat@strict.example.test\r\n\r\nHi'), 'bettercom-inbound', 'mail/xyz').recipients, []);

  const notice = oversizeNotice(head, 45 * 1024 * 1024 + 300_000).toString();
  assert.equal(notice, ['From: Pat Lee <pat@strict.example.test>', 'To: support@example.test', 'Subject: =?UTF-8?B?w4ljaGFudGlsbG9u?=',
    'Message-ID: <sample@example.test>', 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit', '', 'This email was 45.3 MB, more than the 40 MB PlentyChat can receive, so only its sender and ' +
    'subject were kept. Ask the sender to send large files another way, such as a download link.', ''].join('\r\n'));
  // A header cut short loses its last field, which may be missing folded lines.
  const cut = oversizeNotice(head.subarray(0, head.indexOf('Content-Type')), NaN).toString();
  assert.match(cut, /^From: .*\r\nTo: .*\r\nSubject: .*\r\nMIME-Version: 1\.0\r\n/);
  assert.match(cut, /\r\n\r\nThis email was larger than the 40 MB PlentyChat can receive/);
});

// A stand-in for SQS and path-style S3 that checks every request's signature.
async function fakeAws(t) {
  const queue = [];
  const objects = new Map();
  const deleted = { messages: [], objects: [] };
  const ranges = [];
  // Keys served without Content-Length, which S3 always sends.
  const unsized = new Set();
  const waiting = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const service = req.url === '/' ? 'sqs' : 's3';
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) =>
      ['content-type', 'x-amz-target', 'range'].includes(name)));
    const stamp = req.headers['x-amz-date'];
    const date = new Date(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
    const expected = signAwsRequest({ method: req.method, url: 'http://' + req.headers.host + req.url, headers, body,
      region: 'us-east-1', service, credentials, date });
    if (req.headers.authorization !== expected.authorization) return res.writeHead(403).end('{"__type":"SignatureDoesNotMatch"}');
    if (service === 'sqs') {
      const input = JSON.parse(body);
      assert.equal(input.QueueUrl, queueUrl);
      const action = req.headers['x-amz-target'];
      if (action === 'AmazonSQS.DeleteMessage') {
        deleted.messages.push(input.ReceiptHandle);
        return res.writeHead(200).end('{}');
      }
      assert.equal(action, 'AmazonSQS.ReceiveMessage');
      if (!queue.length) await new Promise(resolve => { waiting.push(resolve); setTimeout(resolve, 200); });
      return res.writeHead(200).end(JSON.stringify({ Messages: queue.splice(0, input.MaxNumberOfMessages) }));
    }
    const key = decodeURIComponent(req.url.slice(1));
    if (req.method === 'DELETE') {
      deleted.objects.push(key);
      objects.delete(key);
      return res.writeHead(204).end();
    }
    if (!objects.has(key)) return res.writeHead(404).end();
    const object = Buffer.from(objects.get(key));
    const range = /^bytes=0-(\d+)$/.exec(req.headers.range ?? '');
    if (range) {
      ranges.push(key);
      const part = object.subarray(0, Number(range[1]) + 1);
      return res.writeHead(206, { 'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes 0-${part.length - 1}/${object.length}` }).end(part);
    }
    return res.writeHead(200, { 'Content-Type': 'application/octet-stream',
      ...(!unsized.has(key) && { 'Content-Length': object.length }) }).end(object);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  let count = 0;
  return {
    endpoint: 'http://127.0.0.1:' + server.address().port,
    deleted, objects, ranges, unsized,
    // lines: an email's lines, or its bytes.
    receive(recipients, lines, receipt = {}) {
      const id = 'ses-' + ++count;
      objects.set('bettercom-inbound/mail/' + id, Buffer.isBuffer(lines) ? lines : lines.join('\r\n'));
      queue.push({ MessageId: 'm' + count, ReceiptHandle: 'handle-' + count, Body: JSON.stringify({ Type: 'Notification',
        Message: JSON.stringify({ notificationType: 'Received', mail: { messageId: id }, receipt: { recipients,
          spfVerdict: { status: 'FAIL' }, dkimVerdict: { status: 'FAIL' }, dmarcVerdict: { status: 'PASS' },
          virusVerdict: { status: 'PASS' }, spamVerdict: { status: 'PASS' }, ...receipt,
          action: { type: 'S3', bucketName: 'bettercom-inbound', objectKey: 'mail/' + id } } }) }) });
      for (const resolve of waiting.splice(0)) resolve();
      return 'handle-' + count;
    },
  };
}

// Runs the server against the fake AWS, on PGlite when the suite runs on Postgres.
async function startApp(t, aws, env = {}) {
  const origin = 'https://desk.example.test';
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:', SUPPORT_ORIGIN: origin,
      ...(process.env.SUPPORT_TEST_DATABASE && { SUPPORT_TEST_DATABASE: process.env.SUPPORT_TEST_DATABASE }),
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password', SUPPORT_WORKSPACE_NAME: 'Acme Support',
      SUPPORT_EMAIL_FORWARDING_ADDRESS: 'inbox@mail.example.test',
      SUPPORT_EMAIL_FORWARDING_SECRET: 'fixture-forwarding-secret-not-for-production',
      SUPPORT_EMAIL_WORKSPACE_DOMAIN: 'mail.example.test',
      SUPPORT_SES_INBOUND_QUEUE_URL: queueUrl, SUPPORT_SES_INBOUND_ACCESS_KEY_ID: credentials.accessKeyId,
      SUPPORT_SES_INBOUND_SECRET_ACCESS_KEY: credentials.secretAccessKey, SUPPORT_SES_INBOUND_ENDPOINT: aws.endpoint, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  app.stdout.on('data', data => { output += data; });
  app.stderr.on('data', data => { output += data; });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    }
  });
  const base = await new Promise((resolve, reject) => {
    app.stdout.on('data', () => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(output);
      if (url) resolve(url[0]);
    });
    app.once('error', reject);
    app.once('exit', () => reject(new Error(output)));
  });

  const authorization = 'Basic ' + Buffer.from('owner:fixture-owner-password').toString('base64');
  async function desk(path, method = 'GET', data, expected = 200) {
    const headers = { Authorization: authorization, Origin: origin };
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: data && JSON.stringify(data) });
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    return body;
  }
  async function until(check, attempts = 100) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const value = await check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Timed out. Server output:\n' + output);
  }
  return { base, authorization, desk, until, output: () => output };
}

test('mail received by Amazon SES is filed even when forwarding breaks its authentication', { timeout: 30_000 }, async t => {
  const aws = await fakeAws(t);
  const { desk, until, output: log } = await startApp(t, aws);
  const email = ({ from = 'Pat Lee <pat@strict.example.test>', to, subject, id }) =>
    ['From: ' + from, 'To: ' + to, 'Subject: ' + subject, 'Message-ID: <' + id + '@example.test>', '', 'Where is my order?'];
  const subjects = async () => (await desk('/api/workspaces/1/inbox')).conversations.map(thread => thread.subject).sort();

  const api = '/api/workspaces/1/email';
  const support = 'support@example.test';
  const pending = await desk(api + '/forwarding', 'POST', { address: support });
  const own = 'acme-support@mail.example.test';

  // The provider's forwarding test arrives through SES and connects the address.
  const test = aws.receive([pending.destination], email({ to: support, subject: pending.testSubject, id: 'test' }));
  await until(() => aws.deleted.messages.includes(test));
  assert.equal((await desk(api)).state, 'connected');

  // A forwarded email fails SPF, DKIM and the sender's DMARC policy, as Microsoft 365 forwards do. It is still filed.
  const forwarded = aws.receive([pending.destination], email({ to: support, subject: 'Custom labels', id: 'forwarded' }),
    { dmarcVerdict: { status: 'FAIL' }, dmarcPolicy: 'reject' });
  await until(() => aws.deleted.messages.includes(forwarded));
  assert.deepEqual(await subjects(), ['Custom labels']);
  assert.ok(aws.deleted.objects.includes('bettercom-inbound/mail/ses-2'));

  // Mail sent straight to the workspace address must pass a strict DMARC policy, as Cloudflare required.
  const spoofed = aws.receive([own], email({ from: 'Billing <billing@bank.example.test>', to: own, subject: 'Spoofed', id: 'spoofed' }),
    { dmarcVerdict: { status: 'FAIL' }, dmarcPolicy: 'reject' });
  const direct = aws.receive([own], email({ from: 'Sam Ray <sam@customer.example.test>', to: own, subject: 'Wholesale pricing',
    id: 'direct' }));
  // An email with a virus, and one for an address nobody uses, are dropped and removed from S3.
  const infected = aws.receive([pending.destination], email({ to: support, subject: 'Invoice', id: 'virus' }),
    { virusVerdict: { status: 'FAIL' } });
  const unknown = aws.receive(['nobody@mail.example.test'], email({ to: 'nobody@mail.example.test', subject: 'Hello', id: 'unknown' }));
  await until(() => [spoofed, direct, infected, unknown].every(handle => aws.deleted.messages.includes(handle)));
  assert.deepEqual(await subjects(), ['Custom labels', 'Wholesale pricing']);
  assert.equal(aws.objects.size, 0);
  assert.match(log(), /Amazon SES email ses-5 was dropped because SES found a virus in it\./);
  assert.match(log(), /Amazon SES email ses-6 was filed for 0 of 1 recipients\./);
  assert.doesNotMatch(log(), /polling failed|could not be filed/);
});

// A PNG of exactly `size` bytes: a 64×64 header, random bytes, and its end.
function png(size) {
  const header = Buffer.from('89504e470d0a1a0a0000000d494844520000004000000040080600000000000000', 'hex');
  return Buffer.concat([header, randomBytes(size - header.length - 12), Buffer.from('0000000049454e44ae426082', 'hex')]);
}
const wrapped = bytes => {
  const text = bytes.toString('base64');
  const lines = [];
  for (let at = 0; at < text.length; at += 76) lines.push(text.slice(at, at + 76));
  return lines.join('\r\n');
};
function withFiles({ to, subject, id, text, files }) {
  const parts = [['Content-Type: text/plain; charset=utf-8', '', text].join('\r\n'), ...files.map(([name, type, bytes]) =>
    [`Content-Type: ${type}`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${name}"`, '',
      wrapped(bytes)].join('\r\n'))];
  return Buffer.from(['From: Pat Lee <pat@strict.example.test>', 'To: ' + to, 'Subject: ' + subject, `Message-ID: <${id}@example.test>`,
    'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=part', '', ...parts.flatMap(part => ['--part', part]), '--part--', '']
    .join('\r\n'));
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('large emails reach the Inbox with each file that fits, the others named, and a notice above the bound', { timeout: 240_000 }, async t => {
  const aws = await fakeAws(t);
  const own = 'acme-support@mail.example.test';
  // An email SES stored twice whose queue messages are gone, as happened to emails over the old 12 MiB limit, is filed
  // again from S3 once, when the server starts. The location with nothing in it is reported.
  const stored = id => Buffer.from([...sesHeader(id, own), 'From: Pat Lee <pat@strict.example.test>', 'To: ' + own,
    'Subject: Skipped earlier', 'Message-ID: <skipped@example.test>', '', 'Please file me.'].join('\r\n'));
  aws.objects.set('bettercom-inbound/mail/refile-1', stored('refile-1'));
  aws.objects.set('bettercom-inbound/mail/refile-2', stored('refile-2'));
  // Files move on to a file store, as they move to R2 in production.
  const store = mkdtempSync(join(tmpdir(), 'bettercom-ses-files-'));
  t.after(() => rmSync(store, { recursive: true, force: true }));
  // A file being written is a .partial file until it is renamed, so it may vanish between listing and reading.
  const storedSizes = () => readdirSync(store, { recursive: true }).map(name => join(store, String(name)))
    .filter(path => !path.endsWith('.partial')).map(path => statSync(path, { throwIfNoEntry: false }))
    .filter(stats => stats?.isFile()).map(stats => stats.size).sort((a, b) => a - b);
  const { base, authorization, desk, until, output: log } = await startApp(t, aws, { SUPPORT_FILE_STORE: store,
    SUPPORT_SES_INBOUND_REFILE: 'bettercom-inbound/mail/refile-1 bettercom-inbound/mail/refile-2 bettercom-inbound/mail/missing' });
  const conversations = async () => (await desk('/api/workspaces/1/inbox')).conversations;
  const opened = async subject => {
    const thread = (await conversations()).find(item => item.subject === subject);
    return thread && desk('/api/workspaces/1/inbox/' + thread.id);
  };
  await until(() => /mail\/missing is not in S3/.test(log()), 400);
  assert.deepEqual((await conversations()).map(thread => thread.subject), ['Skipped earlier']);
  assert.equal((await opened('Skipped earlier')).messages.filter(message => message.sender === 'customer').length, 1);
  assert.match(log(), /Amazon SES email refile-1 was filed again from S3\./);
  assert.match(log(), /Amazon SES email refile-2 was filed again from S3\./);
  assert.equal(aws.objects.size, 0);

  const support = 'support@example.test';
  const pending = await desk('/api/workspaces/1/email/forwarding', 'POST', { address: support });
  const connect = aws.receive([pending.destination], ['From: Pat Lee <pat@strict.example.test>', 'To: ' + support,
    'Subject: ' + pending.testSubject, 'Message-ID: <test@example.test>', '', 'Test']);
  await until(() => aws.deleted.messages.includes(connect));

  // Just over the old 12 MiB limit, with one large photo: filed whole.
  const photo = png(Math.round(9.5 * 1024 * 1024));
  const large = withFiles({ to: support, subject: 'Damaged bag', id: 'damaged', text: 'The bag arrived torn.', files: [['bag.png', 'image/png', photo]] });
  assert.ok(large.length > 12 * 1024 * 1024);
  const first = aws.receive([pending.destination], large);
  await until(() => aws.deleted.messages.includes(first), 1200);
  const damaged = await opened('Damaged bag');
  assert.equal(damaged.messages[0].body, 'The bag arrived torn.');
  assert.deepEqual(damaged.messages[0].attachments.map(file => [file.name, file.safety, file.size]), [['bag.png', 'permitted', photo.length]]);
  const downloaded = async () => {
    const download = await fetch(`${base}/api/workspaces/1/inbox/${damaged.id}/attachments/${damaged.messages[0].attachments[0].id}`,
      { headers: { Authorization: authorization } });
    assert.equal(download.status, 200);
    return digest(Buffer.from(await download.arrayBuffer()));
  };
  assert.equal(await downloaded(), digest(photo));

  // Several files, one more than the 25 MiB kept from an email: the others are kept and the one left out is named. A
  // document of a type the policy never permits keeps its name and size and doesn't count.
  const many = withFiles({ to: support, subject: 'Return photos', id: 'returns', text: 'Photos of the return.', files: [
    ['huge.png', 'image/png', png(26 * 1024 * 1024)], ['label.png', 'image/png', png(200 * 1024)],
    ['notes.txt', 'text/plain', Buffer.from('Order 1042')], ['manual.pdf', 'application/pdf', randomBytes(1024 * 1024)]] });
  assert.ok(many.length < maxSesMailBytes);
  const second = aws.receive([pending.destination], many);
  await until(() => aws.deleted.messages.includes(second), 1200);
  const returns = await opened('Return photos');
  assert.deepEqual(returns.messages[0].attachments.map(file => [file.name, file.safety]),
    [['label.png', 'permitted'], ['notes.txt', 'permitted'], ['manual.pdf', 'quarantined']]);
  assert.equal(returns.messages[0].body, 'Photos of the return.\n\nNot kept because this email\'s files add up to more than the 25 MB ' +
    'PlentyChat keeps from one email: huge.png (26 MB).');
  // Every kept file with bytes reaches the file store, and reads come from there.
  await until(() => storedSizes().length === 3, 1200);
  assert.deepEqual(storedSizes(), [10, 200 * 1024, photo.length]);
  assert.equal(await downloaded(), digest(photo));

  // Over the 40 MiB bound: only the header is read, and the sender and subject are filed with a note. The stored copy stays.
  const video = Buffer.concat([Buffer.from(['From: Pat Lee <pat@strict.example.test>', 'To: ' + support, 'Subject: Factory video',
    'Message-ID: <video@example.test>', 'Content-Type: text/plain', '', ''].join('\r\n')), Buffer.alloc(maxSesMailBytes + 1024 * 1024, 'a')]);
  const third = aws.receive([pending.destination], video);
  // Without a declared length, reading stops once it passes the bound.
  aws.unsized.add('bettercom-inbound/mail/ses-5');
  const unsized = aws.receive([pending.destination], Buffer.concat([Buffer.from(['From: Pat Lee <pat@strict.example.test>',
    'To: ' + support, 'Subject: Second video', 'Message-ID: <video-2@example.test>', '', ''].join('\r\n')), video.subarray(200)]));
  await until(() => [third, unsized].every(handle => aws.deleted.messages.includes(handle)), 1200);
  const notice = await opened('Factory video');
  assert.equal(notice.messages[0].body, 'This email was 41 MB, more than the 40 MB PlentyChat can receive, so only its sender and ' +
    'subject were kept. Ask the sender to send large files another way, such as a download link.');
  assert.deepEqual(notice.messages[0].attachments, []);
  assert.match((await opened('Second video')).messages[0].body, /^This email was larger than the 40 MB PlentyChat can receive/);
  for (const id of ['ses-4', 'ses-5']) {
    assert.ok(aws.objects.has('bettercom-inbound/mail/' + id));
    assert.ok(aws.ranges.includes('bettercom-inbound/mail/' + id));
    assert.match(log(), new RegExp(`Amazon SES email ${id} is larger than 40 MiB, so only its sender and subject were filed, for 1 of 1 ` +
      `recipients\\. It stays in S3 as mail/${id}\\.`));
  }
  assert.match(log(), /Amazon SES email ses-2 was filed for 1 of 1 recipients\./);
  assert.match(log(), /Amazon SES email ses-3 was filed for 1 of 1 recipients\./);
  assert.doesNotMatch(log(), /polling failed|could not be filed|was not filed/);
});
