const sqliteHeader = new TextEncoder().encode('SQLite format 3\0');
const lockByteOffset = 0x40000000;

function pageSizeIsValid(size) {
  return size >= 512 && size <= 65_536 && (size & (size - 1)) === 0;
}

export function sqliteImage(bytes) {
  if (bytes.length < 100 || !sqliteHeader.every((value, offset) => bytes[offset] === value))
    throw new Error('Invalid SQLite database image.');
  const headerSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(16);
  const size = headerSize === 1 ? 65_536 : headerSize;
  if (!pageSizeIsValid(size) || bytes.length % size !== 0)
    throw new Error('Incomplete SQLite database image.');
  return { size, count: bytes.length / size };
}

export function sqliteLockPage(size) {
  return lockByteOffset / size + 1;
}

export function sqliteWal(bytes) {
  if (bytes.length < 32) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0);
  const littleEndian = magic === 0x377f0682;
  const size = view.getUint32(8);
  if ((!littleEndian && magic !== 0x377f0683) || view.getUint32(4) !== 3007000 || !pageSizeIsValid(size))
    throw new Error('Invalid SQLite write-ahead log header.');
  let first = 0;
  let second = 0;
  function checksum(from, length) {
    for (let index = from; index < from + length; index += 8) {
      first = (first + view.getUint32(index, littleEndian) + second) >>> 0;
      second = (second + view.getUint32(index + 4, littleEndian) + first) >>> 0;
    }
  }
  checksum(0, 24);
  if (view.getUint32(24) !== first || view.getUint32(28) !== second)
    throw new Error('Invalid SQLite write-ahead log checksum.');
  const salt1 = view.getUint32(16);
  const salt2 = view.getUint32(20);
  const frameSize = 24 + size;
  let count = 0;
  let committedThrough = 32;
  for (let offset = 32; offset + frameSize <= bytes.length; offset += frameSize) {
    if (view.getUint32(offset + 8) !== salt1 || view.getUint32(offset + 12) !== salt2) break;
    if (view.getUint32(offset) === 0) throw new Error('Invalid SQLite write-ahead log page number.');
    checksum(offset, 8);
    checksum(offset + 24, size);
    if (view.getUint32(offset + 16) !== first || view.getUint32(offset + 20) !== second) break;
    const committedPages = view.getUint32(offset + 4);
    if (committedPages) {
      count = committedPages;
      committedThrough = offset + frameSize;
    }
  }
  if (!count) return null;
  const pages = new Map();
  for (let offset = 32; offset < committedThrough; offset += frameSize) {
    const page = view.getUint32(offset);
    if (page <= count && page !== sqliteLockPage(size)) pages.set(page, bytes.subarray(offset + 24, offset + frameSize));
  }
  return { size, count, pages, committedThrough, salt1, salt2 };
}

// The committed frames of a write-ahead log from byte offset `from` on, as a log of their own that sqliteWal
// accepts: the original header, then those frames with their checksums chained again from it. A writer uses it
// to send only the commits it hasn't sent yet while the local log still holds older frames that a reader needs.
export function sqliteWalSegment(bytes, from = 32) {
  const wal = sqliteWal(bytes);
  if (!wal) return null;
  const frameSize = 24 + wal.size;
  if (!Number.isSafeInteger(from) || from < 32 || (from - 32) % frameSize)
    throw new Error('The write-ahead log segment must start at a frame.');
  if (from >= wal.committedThrough) return null;
  const segment = new Uint8Array(32 + wal.committedThrough - from);
  segment.set(bytes.subarray(0, 32));
  segment.set(bytes.subarray(from, wal.committedThrough), 32);
  const view = new DataView(segment.buffer);
  const littleEndian = view.getUint32(0) === 0x377f0682;
  let first = view.getUint32(24);
  let second = view.getUint32(28);
  function checksum(start, length) {
    for (let index = start; index < start + length; index += 8) {
      first = (first + view.getUint32(index, littleEndian) + second) >>> 0;
      second = (second + view.getUint32(index + 4, littleEndian) + first) >>> 0;
    }
  }
  for (let offset = 32; offset < segment.length; offset += frameSize) {
    checksum(offset, 8);
    checksum(offset + 24, wal.size);
    view.setUint32(offset + 16, first);
    view.setUint32(offset + 20, second);
  }
  return { bytes: segment, committedThrough: wal.committedThrough, salt1: wal.salt1, salt2: wal.salt2 };
}

// The commits a write-ahead log gained after `from`, read without going over what came before: `from` is the
// `next` of the last segment this returned (or null), holding where it ended and the checksum chain there, so
// only the header and the new frames are read. While a reader keeps the log from being checkpointed it keeps
// growing, and reading it whole for every commit would make each one slower than the last. `read(position,
// length)` returns the log's bytes from `position` (fewer at its end). Returns the new commits as a log of their
// own that sqliteWal accepts, as sqliteWalSegment does, or null when there are none. A log restarted in place
// (new salts in its header) is read from its first frame; the stale frames after its new ones are left unread
// but for the first, whose salts end the search.
export function sqliteWalTail(read, from = null) {
  const header = read(0, 32);
  if (header.length < 32) return null;
  const view = new DataView(header.buffer, header.byteOffset, 32);
  const magic = view.getUint32(0);
  const littleEndian = magic === 0x377f0682;
  const size = view.getUint32(8);
  if ((!littleEndian && magic !== 0x377f0683) || view.getUint32(4) !== 3007000 || !pageSizeIsValid(size))
    throw new Error('Invalid SQLite write-ahead log header.');
  let first = 0;
  let second = 0;
  const sum = (bytes, start, length) => {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let index = start; index < start + length; index += 8) {
      first = (first + data.getUint32(index, littleEndian) + second) >>> 0;
      second = (second + data.getUint32(index + 4, littleEndian) + first) >>> 0;
    }
  };
  sum(header, 0, 24);
  if (view.getUint32(24) !== first || view.getUint32(28) !== second)
    throw new Error('Invalid SQLite write-ahead log checksum.');
  const salt1 = view.getUint32(16);
  const salt2 = view.getUint32(20);
  const frameSize = 24 + size;
  const continues = from && from.salt1 === salt1 && from.salt2 === salt2 && from.size === size;
  const start = continues ? from.through : 32;
  if (continues) [first, second] = [from.first, from.second];
  const chunks = [];
  let position = start;
  let committed = { through: start, first, second, chunks: 0 };
  // One frame first, so a log with nothing new costs one frame's read; then larger reads, up to 4 MiB.
  for (let frames = 1; ; frames = Math.min(frames * 4, Math.max(1, Math.floor(4 * 1024 * 1024 / frameSize)))) {
    const bytes = read(position, frames * frameSize);
    const frame = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;
    for (; offset + frameSize <= bytes.length; offset += frameSize) {
      if (frame.getUint32(offset + 8) !== salt1 || frame.getUint32(offset + 12) !== salt2) break;
      if (frame.getUint32(offset) === 0) throw new Error('Invalid SQLite write-ahead log page number.');
      sum(bytes, offset, 8);
      sum(bytes, offset + 24, size);
      if (frame.getUint32(offset + 16) !== first || frame.getUint32(offset + 20) !== second) break;
      if (frame.getUint32(offset + 4)) {
        committed = { through: position + offset + frameSize, first, second, chunks: chunks.length + 1 };
      }
    }
    chunks.push(bytes.subarray(0, offset));
    position += offset;
    if (offset < frames * frameSize) break;
  }
  if (committed.through === start) return null;
  const segment = new Uint8Array(32 + committed.through - start);
  segment.set(header);
  let filled = 32;
  for (const chunk of chunks.slice(0, committed.chunks)) {
    const length = Math.min(chunk.length, segment.length - filled);
    segment.set(chunk.subarray(0, length), filled);
    filled += length;
  }
  // The frames' checksums chained again from the header, as if the log began with them.
  [first, second] = [view.getUint32(24), view.getUint32(28)];
  const out = new DataView(segment.buffer);
  for (let offset = 32; offset < segment.length; offset += frameSize) {
    sum(segment, offset, 8);
    sum(segment, offset + 24, size);
    out.setUint32(offset + 16, first);
    out.setUint32(offset + 20, second);
  }
  return {
    bytes: segment, committedThrough: committed.through, salt1, salt2,
    next: { through: committed.through, first: committed.first, second: committed.second, salt1, salt2, size },
  };
}
