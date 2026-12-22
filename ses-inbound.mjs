import { awsEncode, signAwsRequest } from './aws-signature.mjs';

// Mail for the forwarding domain can be received by Amazon SES instead of Cloudflare Email Routing. Cloudflare rejects
// forwarded mail whose original sender's SPF or DMARC policy fails, and Microsoft 365 forwards break both, so those
// customers got bounces. SES accepts the mail and reports its checks: a receipt rule stores each email in S3 and
// notifies an SQS queue through SNS, and this module reads the queue, files the email and deletes both.
//
// SUPPORT_SES_INBOUND_REFILE names stored emails to file again, as `<bucket>/<key>` separated by spaces or commas: mail
// SES stored whose queue message is gone, such as an email skipped before PlentyChat filed large ones. The jobs process
// files each once when it starts, through the same steps as a queued email, and a filed email's stored copy is
// deleted, so naming it again later finds nothing.
export function configureSesInbound(env) {
  const queueUrl = env.SUPPORT_SES_INBOUND_QUEUE_URL?.trim();
  const accessKeyId = env.SUPPORT_SES_INBOUND_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.SUPPORT_SES_INBOUND_SECRET_ACCESS_KEY?.trim();
  const endpoint = env.SUPPORT_SES_INBOUND_ENDPOINT?.trim();
  if (!queueUrl && !accessKeyId && !secretAccessKey) return null;
  const queue = /^https:\/\/sqs\.([a-z]{2}(?:-[a-z]+)+-\d)\.amazonaws\.com\/\d{12}\/[A-Za-z0-9_-]{1,80}$/.exec(queueUrl ?? '');
  let local = null;
  try { local = endpoint ? new URL(endpoint) : null; } catch { local = undefined; }
  if (!queue || !/^[A-Z0-9]{16,128}$/.test(accessKeyId ?? '') || !/^\S{16,128}$/.test(secretAccessKey ?? '') ||
      local === undefined || (local && !['http:', 'https:'].includes(local.protocol)))
    throw new Error('Set a valid SUPPORT_SES_INBOUND_QUEUE_URL, SUPPORT_SES_INBOUND_ACCESS_KEY_ID and SUPPORT_SES_INBOUND_SECRET_ACCESS_KEY.');
  const refile = [...new Set((env.SUPPORT_SES_INBOUND_REFILE ?? '').split(/[\s,]+/).filter(Boolean))].map(item => {
    const [, bucket, key] = /^([^/]+)\/(.+)$/.exec(item) ?? [];
    if (!bucketPattern.test(bucket ?? '') || key.length > 1024 || /[\0-\x1f\x7f]/.test(key))
      throw new Error('Set SUPPORT_SES_INBOUND_REFILE to stored emails as <bucket>/<key>, separated by spaces.');
    return { bucket, key };
  });
  return { queueUrl, region: queue[1], credentials: { accessKeyId, secretAccessKey }, endpoint: local?.origin ?? null, refile };
}

const verdictOf = value => typeof value?.status === 'string' ? value.status.toUpperCase() : 'UNKNOWN';
const bucketPattern = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

// Amazon SES stores mail of up to 40 MB, headers included, and bounces anything larger to its sender, so every email
// it accepts is read whole. The bound holds what this process keeps in memory to the email and its decoded files
// (email-inbox.mjs bounds the files kept). An email over it, which only another setup could send, is filed from its
// header alone.
export const maxSesMailBytes = 40 * 1024 * 1024;
// How much of a stored email is read for its header: Microsoft 365's run to tens of kilobytes.
const headerBytes = 256 * 1024;
const headerFields = new Set(['from', 'sender', 'reply-to', 'to', 'cc', 'subject', 'date', 'message-id', 'in-reply-to',
  'references', 'auto-submitted']);

// The header fields of a stored email's first bytes, each with its folded lines. A header cut short loses its last
// field, which may be incomplete.
function headerOf(head) {
  const text = head.toString('latin1');
  const end = /\r?\n\r?\n/.exec(text);
  const lines = (end ? text.slice(0, end.index) : text).split(/\r?\n/);
  const fields = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && fields.length) fields.at(-1).lines.push(line);
    else if (/^[!-9;-~]+:/.test(line)) fields.push({ name: line.slice(0, line.indexOf(':')).toLowerCase(), lines: [line] });
  }
  if (!end) fields.pop();
  return fields;
}

// The email filed in place of one over maxSesMailBytes: its sender, recipients, subject and threading headers, as
// they were, and a note in place of its content.
export function oversizeNotice(head, size) {
  const fields = headerOf(head).filter(field => headerFields.has(field.name)).map(field => field.lines.join('\r\n'));
  const limit = maxSesMailBytes / 1024 / 1024;
  const note = (Number.isFinite(size) && size > maxSesMailBytes ? `This email was ${(size / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB, more than` :
    'This email was larger than') + ` the ${limit} MB PlentyChat can receive, so only its sender and subject were kept. ` +
    'Ask the sender to send large files another way, such as a download link.';
  return Buffer.concat([Buffer.from(fields.map(field => field + '\r\n').join(''), 'latin1'),
    Buffer.from('MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n' +
      note + '\r\n')]);
}

// What SES recorded in the stored copy of an email it received: its Received line names the one recipient (SES leaves
// the recipient out when there are several) and its own checks follow. Used to file an email again (refile).
export function storedReceipt(head, bucket, key) {
  const fields = headerOf(head);
  const value = name => fields.find(field => field.name === name)?.lines.join(' ').slice(name.length + 1).trim();
  const received = fields.filter(field => field.name === 'received').map(field => field.lines.join(' '))
    .find(line => /\bby inbound-smtp\.[a-z0-9-]+\.amazonaws\.com\b/i.test(line));
  const recipient = received && /\bfor <?([^\s<>;]+@[^\s<>;]+)>?\s*;/i.exec(received)?.[1].toLowerCase();
  const results = (fields.filter(field => field.name === 'authentication-results').map(field => field.lines.join(' '))
    .find(line => /^authentication-results:\s*amazonses\.com\s*;/i.test(line)) ?? '');
  const result = name => new RegExp('[;\\s]' + name + '=([a-z]+)', 'i').exec(results)?.[1].toUpperCase() ?? 'UNKNOWN';
  const verdict = name => /^[A-Za-z_]+$/.test(value(name) ?? '') ? value(name).toUpperCase() : 'UNKNOWN';
  return {
    id: (received && /\bwith SMTP id ([A-Za-z0-9_-]{1,100})/i.exec(received)?.[1]) || key.split('/').at(-1).slice(0, 100),
    bucket, key, recipients: recipient ? [recipient] : [],
    verdicts: { spam: verdict('x-ses-spam-verdict'), virus: verdict('x-ses-virus-verdict'), spf: result('spf'),
      dkim: result('dkim'), dmarc: result('dmarc'), dmarcPolicy: /[;\s(]p=(none|quarantine|reject)\b/i.exec(results)?.[1].toLowerCase() ?? null },
  };
}

// Reads a response's body into one buffer of at most `limit` bytes. Resolves to null, having stopped reading, when the
// body is larger; with `prefix`, to its first `limit` bytes instead.
async function readBody(response, limit, prefix = false) {
  const declared = response.headers.has('content-length') ? Number(response.headers.get('content-length')) : NaN;
  if (!prefix && declared > limit) {
    await response.body?.cancel();
    return null;
  }
  // A body of known length goes straight into a buffer of its size, so a large email is never held twice.
  const target = !prefix && Number.isSafeInteger(declared) && declared >= 0 ? Buffer.allocUnsafe(declared) : null;
  const chunks = [];
  let size = 0;
  const reader = response.body?.getReader();
  try {
    for (;;) {
      const chunk = reader && await reader.read();
      if (!chunk || chunk.done) break;
      const bytes = chunk.value;
      if (target) {
        if (size + bytes.length > target.length) throw new Error('Amazon S3 sent more than it declared.');
        target.set(bytes, size);
      } else chunks.push(bytes);
      size += bytes.length;
      if (!target && size > limit) {
        await reader.cancel();
        return prefix ? Buffer.concat(chunks, size).subarray(0, limit) : null;
      }
    }
  } catch (error) {
    await reader?.cancel().catch(() => {});
    throw error;
  }
  if (target && size !== target.length) throw new Error('Amazon S3 ended the email early.');
  return target ?? Buffer.concat(chunks, size);
}

// The SNS subscription may deliver the SES notification raw or inside an SNS envelope.
export function sesReceipt(body) {
  let notification;
  try {
    notification = JSON.parse(body);
    if (notification?.Type === 'Notification' && typeof notification.Message === 'string') notification = JSON.parse(notification.Message);
  } catch { return null; }
  const receipt = notification?.receipt;
  const action = receipt?.action;
  if (notification?.notificationType !== 'Received' || action?.type !== 'S3' || !bucketPattern.test(action.bucketName ?? '') ||
      typeof action.objectKey !== 'string' || !action.objectKey || !Array.isArray(receipt.recipients)) return null;
  return {
    id: String(notification.mail?.messageId ?? action.objectKey).slice(0, 100),
    bucket: action.bucketName, key: action.objectKey,
    recipients: [...new Set(receipt.recipients.filter(value => typeof value === 'string').map(value => value.toLowerCase()))],
    verdicts: { spam: verdictOf(receipt.spamVerdict), virus: verdictOf(receipt.virusVerdict), spf: verdictOf(receipt.spfVerdict),
      dkim: verdictOf(receipt.dkimVerdict), dmarc: verdictOf(receipt.dmarcVerdict),
      dmarcPolicy: typeof receipt.dmarcPolicy === 'string' ? receipt.dmarcPolicy.toLowerCase() : null },
  };
}

// deliver(source, recipient, verdicts) files one email for one envelope recipient and resolves to true when a
// workspace received it. A delivery that throws leaves the email in the queue, which retries it after
// visibility seconds and moves it to the queue's dead-letter queue after the queue's maximum receives.
/**
 * @param {{ deliver: (...args: any[]) => Promise<any> }} options1
 */
export function startSesInbound(config, { deliver, fetch = globalThis.fetch, log = console, visibility = 300 }) {
  const { region, credentials } = config;
  const sqsUrl = config.endpoint ? config.endpoint + '/' : `https://sqs.${region}.amazonaws.com/`;
  const objectUrl = (bucket, key) => config.endpoint ? `${config.endpoint}/${bucket}/${awsEncode(key, true)}`
    : `https://${bucket}.s3.${region}.amazonaws.com/${awsEncode(key, true)}`;
  let stopped = false;
  let failures = 0;

  async function sqs(action, input, timeout = 10_000) {
    const body = JSON.stringify({ QueueUrl: config.queueUrl, ...input });
    const headers = signAwsRequest({ method: 'POST', url: sqsUrl, body, region, service: 'sqs', credentials,
      headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': 'AmazonSQS.' + action } });
    const response = await fetch(sqsUrl, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeout) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Amazon SQS ${action} failed: ${response.status} ${String(result.__type ?? '').split('#').at(-1)}`.trim());
    return result;
  }

  // The timeout covers reading the body too: a whole email of up to 40 MB gets longer, within the queue's visibility.
  async function s3(method, bucket, key, extra = {}, timeout = 60_000) {
    const url = objectUrl(bucket, key);
    const headers = signAwsRequest({ method, url, region, service: 's3', credentials, headers: extra });
    return fetch(url, { method, headers, signal: AbortSignal.timeout(timeout) });
  }

  // The first bytes of a stored email, which hold its header. Resolves to null when it isn't there.
  async function storedHead(bucket, key) {
    const response = await s3('GET', bucket, key, { range: `bytes=0-${headerBytes - 1}` });
    if (response.status === 404 || response.status === 416) {
      await response.body?.cancel();
      return response.status === 416 ? Buffer.alloc(0) : null;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Amazon S3 GetObject failed: ' + response.status);
    }
    return readBody(response, headerBytes, true);
  }

  async function removeObject(receipt) {
    const response = await s3('DELETE', receipt.bucket, receipt.key);
    await response.body?.cancel();
    if (!response.ok && response.status !== 404) throw new Error('Amazon S3 DeleteObject failed: ' + response.status);
  }

  // Files one stored email for each of its recipients. Resolves to 'filed', 'dropped' (a virus) or 'gone' (no stored copy).
  async function file(receipt) {
    if (receipt.verdicts.virus === 'FAIL') {
      await removeObject(receipt);
      log.warn(`Amazon SES email ${receipt.id} was dropped because SES found a virus in it.`);
      return 'dropped';
    }
    const response = await s3('GET', receipt.bucket, receipt.key, {}, 180_000);
    if (response.status === 404) {
      await response.body?.cancel();
      return 'gone'; // An earlier receive already filed it and removed the stored copy.
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Amazon S3 GetObject failed: ' + response.status);
    }
    const size = Number(response.headers.get('content-length'));
    const whole = await readBody(response, maxSesMailBytes);
    // Too large to read: its sender and subject are filed, so the team sees it arrived, and the stored copy stays in
    // S3 until the bucket's expiry removes it.
    const head = whole ? null : await storedHead(receipt.bucket, receipt.key);
    if (!whole && !head) return 'gone';
    const source = whole ?? oversizeNotice(head, size);
    let filed = 0;
    for (const recipient of receipt.recipients) if (await deliver(source, recipient, receipt.verdicts)) filed++;
    if (!whole) {
      log.warn(`Amazon SES email ${receipt.id} is larger than ${maxSesMailBytes / 1024 / 1024} MiB, so only its sender and subject ` +
        `were filed, for ${filed} of ${receipt.recipients.length} recipients. It stays in S3 as ${receipt.key}.`);
      return 'filed';
    }
    await removeObject(receipt);
    log.log(`Amazon SES email ${receipt.id} was filed for ${filed} of ${receipt.recipients.length} recipients.`);
    return 'filed';
  }

  async function handle(message) {
    const receipt = sesReceipt(message.Body ?? '');
    const done = () => sqs('DeleteMessage', { ReceiptHandle: message.ReceiptHandle });
    if (!receipt) {
      log.warn('Ignored an Amazon SES queue message that is not a received-email notification.');
      return done();
    }
    await file(receipt);
    await done();
  }

  // Each email in config.refile, once. One that fails is logged and left in S3 for another try. An email over the bound
  // keeps its stored copy (file), so it is filed again, as a duplicate the Inbox ignores, each time the process starts.
  async function refile() {
    for (const { bucket, key } of config.refile ?? []) {
      if (stopped) return;
      try {
        const head = await storedHead(bucket, key);
        const receipt = head && storedReceipt(head, bucket, key);
        if (!receipt) log.log(`Amazon SES email ${key} is not in S3, so there was nothing to file again.`);
        else if (!receipt.recipients.length) log.error(`Amazon SES email ${receipt.id} was not filed again: its stored copy doesn't name its recipient.`);
        else {
          const outcome = await file(receipt);
          if (outcome === 'gone') log.log(`Amazon SES email ${receipt.id} is not in S3, so there was nothing to file again.`);
          else if (outcome === 'filed') log.log(`Amazon SES email ${receipt.id} was filed again from S3.`);
        }
      } catch (error) {
        log.error(`Amazon SES email ${key} could not be filed again: ${error.message}`);
      }
    }
  }

  async function poll() {
    while (!stopped) {
      let messages;
      try {
        messages = (await sqs('ReceiveMessage', { MaxNumberOfMessages: 10, WaitTimeSeconds: 20, VisibilityTimeout: visibility },
          35_000)).Messages ?? [];
        if (failures) log.log('Amazon SES email polling recovered.');
        failures = 0;
      } catch (error) {
        if (stopped) return;
        // Report the first failure and then one in ten, so an outage doesn't flood the log.
        if (failures++ % 10 === 0) log.error('Amazon SES email polling failed: ' + error.message);
        await new Promise(resolve => setTimeout(resolve, Math.min(60_000, 2_000 * failures)).unref?.());
        continue;
      }
      for (const message of messages) {
        if (stopped) return;
        try { await handle(message); }
        catch (error) { log.error('An Amazon SES email could not be filed and will be retried: ' + error.message); }
      }
    }
  }

  const running = refile().then(poll);
  return { async stop() { stopped = true; return running; } };
}
