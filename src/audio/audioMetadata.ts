/** What an audio file says about itself, readable without decoding the audio:
 *  when it was recorded, and how long it is.
 *
 *  The recording time is what lets an exported MP3 be re-uploaded later and
 *  still show when the take was made, whatever the file has been renamed to.
 *  It is written as an ID3v2.4 tag (`TDRC`, the standard "recording time" frame)
 *  and read back from there — or from an MP4/M4A container's creation time,
 *  which is where phone voice-memo apps put it. Other formats report nothing.
 *
 *  No DOM beyond the media element used to ask the browser for a duration. */

export interface Mp3Tags {
  title?: string;
  recordedAt?: Date;
}

/** Tags larger than this are not searched (embedded cover art can be huge). */
const MAX_TAG_BYTES = 4 * 1024 * 1024;
/** Give up on an MP4 that has more top-level boxes than any real file would. */
const MAX_BOXES = 256;
/** MP4 counts seconds from 1904-01-01; Unix time starts this much later. */
const MP4_EPOCH_OFFSET_S = 2_082_844_800;
/** Dates before this are a writer's placeholder, not a real recording time. */
const EARLIEST_PLAUSIBLE = Date.UTC(1990, 0, 1);

// ---- Writing ----------------------------------------------------------------

/** An ID3v2.4 tag to put in front of the MP3 frames; empty if there is nothing
 *  to say. Timestamps are stored in UTC, as the ID3 standard requires. */
export function buildId3Tag(tags: Mp3Tags): Uint8Array<ArrayBuffer> {
  const frames: Uint8Array[] = [];
  if (tags.title) frames.push(textFrame('TIT2', tags.title));
  if (tags.recordedAt) {
    // "2026-12-08T16:46:28" — ISO 8601 without the zone suffix; UTC is implied.
    frames.push(textFrame('TDRC', tags.recordedAt.toISOString().slice(0, 19)));
  }
  if (frames.length === 0) return new Uint8Array(0);

  const bodySize = frames.reduce((sum, frame) => sum + frame.length, 0);
  const tag = new Uint8Array(10 + bodySize);
  tag.set([0x49, 0x44, 0x33, 4, 0, 0]); // "ID3", version 2.4.0, no flags
  tag.set(synchsafe(bodySize), 6);
  let offset = 10;
  for (const frame of frames) {
    tag.set(frame, offset);
    offset += frame.length;
  }
  return tag;
}

function textFrame(id: string, text: string): Uint8Array {
  const body = new TextEncoder().encode(text);
  const frame = new Uint8Array(10 + 1 + body.length);
  frame.set(new TextEncoder().encode(id));
  frame.set(synchsafe(1 + body.length), 4); // bytes 8–9 (frame flags) stay zero
  frame[10] = 3; // text encoding: UTF-8
  frame.set(body, 11);
  return frame;
}

/** ID3 sizes use 7 bits per byte so they can never look like an MP3 frame sync. */
function synchsafe(value: number): number[] {
  return [(value >> 21) & 0x7f, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f];
}

// ---- Reading ----------------------------------------------------------------

/** When the audio in `file` was recorded, according to the file's own metadata;
 *  null when it doesn't say (or says something implausible). */
export async function readRecordedAt(file: Blob): Promise<Date | null> {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  let found: Date | null = null;
  if (ascii(head, 0, 3) === 'ID3') found = await readId3RecordingTime(file, head);
  else if (ascii(head, 4, 4) === 'ftyp') found = await readMp4CreationTime(file);

  if (!found || Number.isNaN(found.getTime())) return null;
  const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
  return found.getTime() >= EARLIEST_PLAUSIBLE && found.getTime() <= tomorrow ? found : null;
}

async function readId3RecordingTime(file: Blob, header: Uint8Array): Promise<Date | null> {
  const major = header[3] ?? 0;
  const flags = header[5] ?? 0;
  // v2.2 used a different frame layout, and a tag-wide "unsynchronisation" pass
  // would have to be undone first; both are rare and not worth it for one date.
  if ((major !== 3 && major !== 4) || flags & 0x80) return null;

  const size = readSynchsafe(header, 6);
  const body = new Uint8Array(await file.slice(10, 10 + Math.min(size, MAX_TAG_BYTES)).arrayBuffer());
  const view = new DataView(body.buffer);
  const frameSizeAt = (at: number): number =>
    major === 4 ? readSynchsafe(body, at) : view.getUint32(at);

  let pos = 0;
  if (flags & 0x40) pos = major === 4 ? readSynchsafe(body, 0) : 4 + view.getUint32(0); // extended header

  while (pos + 10 <= body.length) {
    const id = ascii(body, pos, 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break; // reached the padding
    const frameSize = frameSizeAt(pos + 4);
    const start = pos + 10;
    const end = start + frameSize;
    if (frameSize <= 0 || end > body.length) break;

    // A non-zero second flag byte means compressed/encrypted/etc. — skip those.
    if (id === 'TDRC' && (body[pos + 9] ?? 0) === 0) {
      const time = parseTimestamp(decodeText(body.subarray(start, end)));
      if (time) return time;
    }
    pos = end;
  }
  return null;
}

/** A text frame's payload: one encoding byte, then the string. */
function decodeText(payload: Uint8Array): string {
  const bytes = payload.subarray(1);
  let label = 'utf-8';
  let from = 0;
  switch (payload[0]) {
    case 0:
      label = 'windows-1252';
      break;
    case 1: // UTF-16 with a byte-order mark
      label = bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-16le';
      from = 2;
      break;
    case 2:
      label = 'utf-16be';
      break;
  }
  return new TextDecoder(label).decode(bytes.subarray(from)).replace(/\0+$/, '');
}

/** `yyyy-MM-ddTHH:mm[:ss]` in UTC. A bare year or date (as on music releases)
 *  is not a recording *time*, so it does not count. */
function parseTimestamp(text: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(text.trim());
  if (!m) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = m
    .slice(1)
    .map((part) => Number(part ?? 0));
  // Date.UTC would quietly roll "month 13" into next year; refuse nonsense instead.
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
}

/** The creation time in an MP4's movie header (`moov` → `mvhd`). */
async function readMp4CreationTime(file: Blob): Promise<Date | null> {
  const moov = await findBox(file, 0, file.size, 'moov');
  const mvhd = moov && (await findBox(file, moov.start, moov.end, 'mvhd'));
  if (!mvhd) return null;

  const box = new DataView(await file.slice(mvhd.start, mvhd.start + 12).arrayBuffer());
  if (box.byteLength < 12) return null;
  // Version 1 widens the timestamps to 64 bits; version 0 has 32.
  const seconds = box.getUint8(0) === 1 ? Number(box.getBigUint64(4)) : box.getUint32(4);
  if (seconds === 0) return null; // "not set" — what most encoders write
  return new Date((seconds - MP4_EPOCH_OFFSET_S) * 1000);
}

/** Walk the boxes in [from, to) and return the contents' byte range of the
 *  first one of the given type. Reads only box headers, never the audio. */
async function findBox(
  file: Blob,
  from: number,
  to: number,
  type: string,
): Promise<{ start: number; end: number } | null> {
  let offset = from;
  for (let i = 0; i < MAX_BOXES && offset + 8 <= to; i++) {
    const head = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
    let size = head.getUint32(0);
    let headerSize = 8;
    if (size === 1) {
      if (head.byteLength < 16) return null;
      size = Number(head.getBigUint64(8)); // 64-bit size follows the type
      headerSize = 16;
    } else if (size === 0) {
      size = to - offset; // "extends to the end of the file"
    }
    if (size < headerSize) return null;

    if (ascii(new Uint8Array(head.buffer), 4, 4) === type) {
      return { start: offset + headerSize, end: Math.min(to, offset + size) };
    }
    offset += size;
  }
  return null;
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

function readSynchsafe(bytes: Uint8Array, at: number): number {
  return (
    (((bytes[at] ?? 0) & 0x7f) << 21) |
    (((bytes[at + 1] ?? 0) & 0x7f) << 14) |
    (((bytes[at + 2] ?? 0) & 0x7f) << 7) |
    ((bytes[at + 3] ?? 0) & 0x7f)
  );
}

// ---- Duration ---------------------------------------------------------------

/** How long the browser says the file plays for (s), from its header alone;
 *  null if it can't tell. Used to turn away files too long to decode in memory
 *  *before* trying to decode them. */
export function probeDurationS(file: Blob, timeoutMs = 5000): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const finish = (seconds: number | null): void => {
      clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
      resolve(seconds);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => finish(null);
    audio.src = url;
  });
}
