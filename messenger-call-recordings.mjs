export const callAudioLimit = 12 * 1024 * 1024;
export const callRecordingDuration = 15 * 60_000;
const defaultGreeting = 'Support would like to record audio from this call.';
const recordingMime = 'audio/webm';

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

function invalidAudio() {
  reject(415, 'Choose a valid single-track Opus WebM audio recording.');
}

function variable(buffer, offset, end, identifier = false) {
  const first = buffer[offset];
  if (!first || offset >= end) invalidAudio();
  const width = Math.clz32(first) - 23;
  if (offset + width > end || (identifier && width > 4)) invalidAudio();
  let value = BigInt(identifier ? first : first & ((1 << (8 - width)) - 1));
  for (let cursor = 1; cursor < width; cursor++) value = value * 256n + BigInt(buffer[offset + cursor]);
  if (!identifier && value === (1n << BigInt(width * 7)) - 1n) return { value: null, end: offset + width };
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) invalidAudio();
  return { value: Number(value), end: offset + width };
}

function* elements(buffer, start, end, limit) {
  let offset = start;
  while (offset < end) {
    if (--limit < 0) invalidAudio();
    const identifier = variable(buffer, offset, end, true);
    const size = variable(buffer, identifier.end, end);
    if (size.value === null && ![0x18538067, 0x1f43b675].includes(identifier.value)) invalidAudio();
    const next = size.value === null ? end : size.end + size.value;
    if (next > end) invalidAudio();
    yield { id: identifier.value, start: size.end, end: next };
    offset = next;
  }
}

export function verifyCallAudio(buffer, mime) {
  if (!Buffer.isBuffer(buffer) || mime !== recordingMime || buffer.length < 96 || buffer.length > callAudioLimit) invalidAudio();
  const [header, segment, extra] = elements(buffer, 0, buffer.length, 3);
  if (header?.id !== 0x1a45dfa3 || segment?.id !== 0x18538067 || extra) invalidAudio();
  const child = (entry, limit) => elements(buffer, entry.start, entry.end, limit);
  const type = [...child(header, 24)].find(item => item.id === 0x4282);
  if (!type || buffer.toString('ascii', type.start, type.end) !== 'webm') invalidAudio();

  let audioTrack = false;
  let samples = false;
  for (const part of child(segment, 2048)) {
    if (part.id === 0x18538067) invalidAudio();
    if (part.id === 0x1654ae6b) {
      const tracks = [...child(part, 8)].filter(entry => entry.id === 0xae);
      if (audioTrack || tracks.length !== 1) invalidAudio();
      const fields = [...child(tracks[0], 32)];
      const trackType = fields.find(field => field.id === 0x83);
      const trackNumber = fields.find(field => field.id === 0xd7);
      const codec = fields.find(field => field.id === 0x86);
      if (trackType?.end - trackType?.start !== 1 || buffer[trackType.start] !== 2 ||
          trackNumber?.end - trackNumber?.start !== 1 || buffer[trackNumber.start] !== 1 ||
          !codec || buffer.toString('ascii', codec.start, codec.end) !== 'A_OPUS') invalidAudio();
      audioTrack = true;
    }
    if (part.id === 0x1f43b675 && !samples) {
      for (const entry of child(part, 4096)) {
        if (entry.id === 0xa3 && entry.end - entry.start > 4 && buffer[entry.start] === 0x81) {
          samples = true;
          break;
        }
      }
    }
  }
  if (!audioTrack || !samples) invalidAudio();
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openMessengerCallRecordings(db) {
  const policy = db.prepare('SELECT enabled, greeting FROM messenger_call_recording_settings WHERE workspace_id = ?');
  const savePolicy = db.prepare(`INSERT INTO messenger_call_recording_settings(workspace_id, enabled, greeting) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET enabled = excluded.enabled, greeting = excluded.greeting`);
  const insert = db.prepare(`INSERT INTO messenger_call_recordings
    (call_id, owner_id, agent_consent_at, customer_consent_at, started_at, ended_at, audio)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM messenger_call_sessions
      WHERE id = ? AND workspace_id = ? AND conversation_id = ? AND ended_at IS NULL)
    ON CONFLICT(call_id) DO NOTHING`);
  const where = `FROM messenger_call_recordings r JOIN messenger_call_sessions c ON c.id = r.call_id
    WHERE c.workspace_id = ? AND c.conversation_id = ? AND (? = 1 OR r.owner_id = ?)`;
  const columns = `r.call_id AS id, r.started_at AS startedAt, r.ended_at AS endedAt, r.transcript,
    r.agent_consent_at AS agentConsentAt, r.customer_consent_at AS customerConsentAt`;
  const list = db.prepare(`SELECT ${columns} ${where} ORDER BY r.started_at DESC LIMIT 100`);
  // A recording moved to the file store has an empty audio column and its key and size: the caller reads it with
  // storedFiles.load (file-store.mjs).
  const audio = db.prepare(`SELECT r.audio AS content, r.audio_key AS contentKey, r.audio_size AS contentSize ${where} AND r.call_id = ?`);
  const update = db.prepare(`UPDATE messenger_call_recordings SET transcript = ? WHERE call_id IN
      (SELECT r.call_id ${where} AND r.call_id = ?) RETURNING transcript`);

  async function settings(workspace) {
    const current = await policy.get(workspace);
    return { enabled: Boolean(current?.enabled), greeting: current?.greeting || defaultGreeting };
  }

  return {
    settings,
    async configure(workspace, input) {
      if (typeof input.enabled !== 'boolean' || typeof input.greeting !== 'string' || input.greeting.trim().length > 220)
        reject(400, 'Enter a consent greeting of up to 220 characters.');
      await savePolicy.run(workspace, Number(input.enabled), input.greeting.trim() || defaultGreeting);
      return settings(workspace);
    },
    async save(room, recording, bytes, time) {
      const inserted = await insert.run(room.id, room.teammate, recording.agentAt, recording.customerAt, recording.startedAt,
        time, bytes, room.id, room.workspace, room.thread);
      if (!inserted.changes) reject(409, 'This call can no longer save a recording.');
    },
    async list(workspace, thread, user, owner) { return list.all(workspace, thread, Number(owner), user); },
    async audio(workspace, thread, user, owner, id) {
      return (await audio.get(workspace, thread, Number(owner), user, id)) ?? null;
    },
    async transcript(workspace, thread, user, owner, id, transcript) {
      if (typeof transcript !== 'string' || transcript.length > 20_000) reject(400, 'Enter a transcript of up to 20,000 characters.');
      return update.get(transcript.trim(), workspace, thread, Number(owner), user, id);
    },
  };
}
