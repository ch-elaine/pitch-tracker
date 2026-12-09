/** Time + filename formatting helpers. Single source of truth for the
 *  `M-D-YYYY, h.mm.ss AM/PM` recording naming convention. */

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Display name for a recording, e.g. `9-23-2026, 11.36.23 AM` (local time,
 *  12-hour clock). Month, day and hour are not zero-padded; minutes and seconds
 *  are. No `:` or `/`, so the name is also a valid file name everywhere. */
export function formatRecordingName(d: Date): string {
  const hours = d.getHours();
  return (
    `${d.getMonth() + 1}-${d.getDate()}-${d.getFullYear()}, ` +
    `${hours % 12 || 12}.${pad2(d.getMinutes())}.${pad2(d.getSeconds())} ` +
    (hours < 12 ? 'AM' : 'PM')
  );
}

/** The `dd.mm.yyyy-hh:mm:ss` names takes were given before the format changed;
 *  such a name is still what older stored recordings carry. */
const LEGACY_RECORDING_NAME = /^\d{2}\.\d{2}\.\d{4}-\d{2}:\d{2}:\d{2}$/;

export function isLegacyRecordingName(name: string): boolean {
  return LEGACY_RECORDING_NAME.test(name);
}

/** Filesystem-safe variant of a display name (`:` is illegal on Windows). A
 *  recording name has none, but an uploaded file's own name may. */
export function toSafeFilename(displayName: string, ext: string): string {
  const safe = displayName.replaceAll(':', '-');
  return `${safe}.${ext.replace(/^\./, '')}`;
}

/** A file name without its extension (`memo.m4a` → `memo`), so exporting an
 *  uploaded file doesn't produce `memo.m4a.mp3`. Only a short alphanumeric
 *  suffix counts — the dots inside a `…, 11.36.23 AM` name are left alone. */
export function stripExtension(fileName: string): string {
  return fileName.replace(/\.[a-z0-9]{1,5}$/i, '') || fileName;
}

/** Elapsed milliseconds formatted as `mm:ss` (or `h:mm:ss` past an hour). */
export function formatElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

/** Position within a recording as `m:ss` (graph axes), or `m:ss.d` with
 *  `tenths` for hover readouts where a second is too coarse. */
export function formatClock(seconds: number, tenths = false): string {
  const safe = Math.max(0, seconds);
  if (!tenths) {
    const whole = Math.round(safe);
    return `${Math.floor(whole / 60)}:${pad2(whole % 60)}`;
  }
  const deci = Math.round(safe * 10);
  return `${Math.floor(deci / 600)}:${pad2(Math.floor(deci / 10) % 60)}.${deci % 10}`;
}
