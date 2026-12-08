/** View for the recorder panel: the record and live buttons, status line, timer,
 *  and live stat readouts. Pure view — it renders state and emits toggle events;
 *  it holds no audio logic (that belongs to the controller, wired in main.ts). */

import { byId, setVisible } from '../lib/dom';
import { formatElapsed } from '../lib/time';

/** `live` = the mic is open and tracked, but nothing is being recorded. */
export type RecorderState = 'idle' | 'recording' | 'live';

export class RecorderView {
  private readonly btn = byId<HTMLButtonElement>('record-btn');
  private readonly label = byId('record-label');
  private readonly liveBtn = byId<HTMLButtonElement>('live-btn');
  private readonly liveLabel = byId('live-label');
  private readonly status = byId('rec-status');
  private readonly statusDot = byId('rec-status-dot');
  private readonly statusMark = byId('rec-status-mark');
  private readonly statTime = byId('stat-time');
  private readonly statPitch = byId('stat-pitch');
  private readonly statNote = byId('stat-note');
  private readonly statVolume = byId('stat-volume');
  private readonly volumeMeter = byId('volume-meter');

  /** Register the handler fired when the record button is pressed. */
  bindToggle(handler: () => void): void {
    this.btn.addEventListener('click', handler);
  }

  /** Register the handler fired when the live-tracking button is pressed. */
  bindLiveToggle(handler: () => void): void {
    this.liveBtn.addEventListener('click', handler);
  }

  setState(state: RecorderState): void {
    const recording = state === 'recording';
    const live = state === 'live';

    this.btn.classList.toggle('btn-primary', !recording);
    this.btn.classList.toggle('btn-error', recording);
    this.btn.classList.toggle('animate-pulse', recording);
    this.btn.setAttribute('aria-pressed', String(recording));
    this.btn.setAttribute('aria-label', recording ? 'Stop recording' : 'Start recording');
    this.label.textContent = recording ? 'Stop' : 'Record';
    // One mode at a time: each button is unavailable while the other is running.
    this.btn.disabled = live;

    this.liveBtn.classList.toggle('btn-outline', !live);
    this.liveBtn.classList.toggle('btn-primary', !live);
    this.liveBtn.classList.toggle('btn-accent', live);
    this.liveBtn.setAttribute('aria-pressed', String(live));
    this.liveBtn.setAttribute(
      'aria-label',
      live ? 'Stop live tracking' : 'Start live tracking (nothing is recorded)',
    );
    this.liveLabel.textContent = live ? 'Stop' : 'Live';
    this.liveBtn.disabled = recording;

    this.status.textContent = recording
      ? 'Recording…'
      : live
        ? 'Live — nothing is being recorded'
        : 'Ready to record';
    // Red and pulsing means "being recorded"; live tracking gets a calm marker.
    this.statusMark.classList.toggle('status-error', !live);
    this.statusMark.classList.toggle('animate-pulse', !live);
    this.statusMark.classList.toggle('status-accent', live);
    setVisible(this.statusDot, recording || live);
  }

  setStatus(text: string): void {
    this.status.textContent = text;
  }

  updateTime(elapsedMs: number): void {
    this.statTime.textContent = formatElapsed(elapsedMs);
  }

  /**
   * @param hz    the value to show, or null for none.
   * @param note  its nearest note name.
   * @param state 'live' (default) for a current reading; 'held' dims a value
   *              carried over a pause; 'median' labels a whole-recording figure.
   */
  updatePitch(
    hz: number | null,
    note: string | null,
    state: 'live' | 'held' | 'median' = 'live',
  ): void {
    this.statPitch.textContent = hz === null ? '—' : `${Math.round(hz)}`;
    this.statPitch.classList.toggle('opacity-40', state === 'held');
    const parts = ['Hz', ...(note ? [note] : []), ...(state === 'median' ? ['median'] : [])];
    this.statNote.textContent = parts.join(' · ');
  }

  updateVolume(db: number | null, percent: number, clipping = false): void {
    this.statVolume.textContent = db === null ? '—' : `${Math.round(db)}`;
    this.volumeMeter.style.setProperty('--value', String(Math.round(percent)));
    this.volumeMeter.textContent = `${Math.round(percent)}%`;
    const color = clipping ? 'text-error' : percent > 85 ? 'text-warning' : 'text-primary';
    this.volumeMeter.classList.remove('text-error', 'text-warning', 'text-primary');
    this.volumeMeter.classList.add(color);
  }

  /** Reset live readouts back to the idle placeholder values. */
  resetLive(): void {
    this.updateTime(0);
    this.updatePitch(null, null);
    this.updateVolume(null, 0);
  }
}
