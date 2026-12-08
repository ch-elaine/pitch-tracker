/** Orchestrates the recording lifecycle: starts capture, runs the single
 *  per-frame analysis loop (noise gate → pitch + volume + gender accumulation),
 *  and on stop scores the voice, persists the recording, and refreshes the UI.
 *
 *  Live tracking runs the very same loop with the microphone open but no
 *  recorder: nothing is captured or stored, and stopping it only summarizes
 *  what was heard.
 *
 *  Depends only on abstractions/views passed in — no DSP math or DOM lives here
 *  (Dependency Inversion / Single Responsibility, see project-architecture). */

import type { AudioCapture } from '../audio/AudioCapture';
import { CaptureError } from '../audio/AudioCapture';
import type { PitchDetector } from '../audio/PitchDetector';
import type { PitchStabilizer } from '../audio/PitchStabilizer';
import type { PitchReadout } from '../audio/PitchReadout';
import { NoiseGate } from '../audio/NoiseGate';
import { NOISE_PROFILES, type NoiseReductionLevel } from '../audio/noiseReduction';
import type { VolumeMeter } from '../audio/VolumeMeter';
import { dbToPercent } from '../audio/VolumeMeter';
import type { GenderAnalyzer } from '../audio/GenderAnalyzer';
import type { FormantAnalyzer } from '../audio/FormantAnalyzer';
import type { OfflineAnalyzer, PreviewData } from '../audio/OfflineAnalyzer';
import type { GenderResult, Mp3Encode, RecordingStore, StoredRecording } from '../lib/types';
import type { AppState } from './AppState';
import type { RecorderView } from '../ui/RecorderView';
import type { PitchGraph } from '../ui/graphs/PitchGraph';
import type { VolumeGraph } from '../ui/graphs/VolumeGraph';
import type { GenderGauge } from '../ui/graphs/GenderGauge';
import type { GenderDetails } from '../ui/graphs/GenderDetails';
import type { RecordingsList } from '../ui/RecordingsList';
import { hzToNoteName } from '../lib/notes';
import { formatElapsed, formatRecordingName, stripExtension, toSafeFilename } from '../lib/time';
import { downloadBlob } from '../lib/download';

export interface RecorderDeps {
  capture: AudioCapture;
  pitch: PitchDetector;
  stabilizer: PitchStabilizer;
  readout: PitchReadout;
  volume: VolumeMeter;
  gender: GenderAnalyzer;
  formant: FormantAnalyzer;
  offline: OfflineAnalyzer;
  store: RecordingStore;
  encodeMp3: Mp3Encode;
  /** When a file's own metadata says its audio was recorded, if it does. */
  readRecordedAt: (file: Blob) => Promise<Date | null>;
  /** A file's playing time (s) from its header, without decoding it. */
  probeDuration: (file: Blob) => Promise<number | null>;
  state: AppState;
  view: RecorderView;
  /** The user's noise-reduction choice (read when a take starts). */
  noise: { readonly level: NoiseReductionLevel; setEnabled(enabled: boolean): void };
  pitchGraph: PitchGraph;
  volumeGraph: VolumeGraph;
  gauge: GenderGauge;
  details: GenderDetails;
  list: RecordingsList;
  notify: (message: string, kind?: 'info' | 'success' | 'warning' | 'error') => void;
}

/** How often the numeric readouts refresh (ms). The graphs render every frame;
 *  text that changes more than about three times a second can't be read. */
const STAT_UPDATE_MS = 300;

/** Longest file accepted for upload (s). Analysis decodes the whole clip to raw
 *  samples in memory — hundreds of megabytes at this length — so a long file
 *  would take the tab down rather than fail politely. */
const MAX_UPLOAD_S = 10 * 60;

export class RecorderController {
  private rafId = 0;
  private startedAt = new Date();
  private lastStatAt = 0;
  /** Noise settings for the take in progress (fixed when the mic is opened). */
  private noiseLevel: NoiseReductionLevel = 'off';
  private gate: NoiseGate | null = null;

  constructor(private readonly d: RecorderDeps) {}

  /** Wire the UI and load any previously stored recordings. */
  async init(): Promise<void> {
    this.d.view.bindToggle(() => void this.toggle());
    this.d.view.bindLiveToggle(() => void this.toggleLive());
    this.d.list.render(await safe(() => this.d.store.list(), []));
  }

  private async toggle(): Promise<void> {
    const phase = this.d.state.current;
    if (phase === 'recording') await this.stop();
    else if (phase === 'idle' || phase === 'done') await this.start('recording');
    // ignore presses during requesting/analyzing/monitoring
  }

  private async toggleLive(): Promise<void> {
    const phase = this.d.state.current;
    if (phase === 'monitoring') this.stopLive();
    else if (phase === 'idle' || phase === 'done') await this.start('monitoring');
  }

  /** Open the microphone and run the analysis loop, with or without a recorder. */
  private async start(mode: 'recording' | 'monitoring'): Promise<void> {
    this.d.state.set('requesting');
    this.resetForNewTake();

    this.noiseLevel = this.d.noise.level;
    const profile = NOISE_PROFILES[this.noiseLevel];
    this.gate = profile.gateMarginDb === null ? null : new NoiseGate(profile.gateMarginDb);
    this.d.noise.setEnabled(false);

    try {
      await this.d.capture.start(profile, mode === 'recording');
    } catch (err) {
      this.handleStartError(err);
      return;
    }
    if (this.d.capture.browserSuppressionDeclined) {
      this.d.notify(
        'This browser did not turn on its microphone noise suppression. ' +
          'The rumble filter and noise gate are still active.',
        'info',
      );
    }

    this.startedAt = new Date();
    this.d.state.set(mode);
    this.d.view.setState(mode === 'recording' ? 'recording' : 'live');
    this.loop();
  }

  /** Single rAF loop driving all live analysis + graphs (see audio-capture). */
  private loop = (): void => {
    const frame = this.d.capture.readFrame();
    const sampleRate = this.d.capture.sampleRate;
    const now = this.d.capture.elapsedMs();
    const seconds = now / 1000;

    // Loudness first: the gate needs it to decide whether this frame is voice
    // or just the room, and only voice is worth pitch-tracking.
    const vol = this.d.volume.measure(frame);
    const isSignal = this.gate ? this.gate.process(vol.instantDb, now) : true;
    const rawHz = isSignal ? this.d.pitch.detect(frame, sampleRate) : null;
    const hz = this.d.stabilizer.push(rawHz); // smoothed + gap-bridged for display

    // Gender uses the RAW stream so held/duplicated values don't bias the median.
    this.d.gender.collect(rawHz, seconds);
    this.d.readout.push(rawHz, now);

    // Graphs render every frame for smoothness, on the stabilized pitch.
    this.d.pitchGraph.push(seconds, hz);
    this.d.volumeGraph.push(seconds, vol.db, this.gate?.thresholdDb ?? null);
    this.d.pitchGraph.render();
    this.d.volumeGraph.render();

    // Numeric readouts refresh on a slower cadence so the digits stay readable.
    if (now - this.lastStatAt >= STAT_UPDATE_MS) {
      this.lastStatAt = now;
      const reading = this.d.readout.read(now);
      this.d.view.updateTime(now);
      this.d.view.updatePitch(
        reading.hz,
        reading.hz === null ? null : hzToNoteName(reading.hz),
        reading.stale ? 'held' : 'live',
      );
      this.d.view.updateVolume(vol.db, vol.percent, vol.clipping);
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  private async stop(): Promise<void> {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.d.state.set('analyzing');
    this.d.view.setState('idle');
    this.d.view.setStatus('Analyzing…');

    let result;
    try {
      result = await this.d.capture.stop();
    } catch {
      this.d.notify('Recording failed to finalize.', 'error');
      this.cleanupAfterStop();
      return;
    }

    // Swap the scrolling window for the whole take, so the graphs share one
    // time axis with the voice-character timeline below them.
    const durationS = result.durationMs / 1000;
    this.d.pitchGraph.showAll(durationS);
    this.d.volumeGraph.showAll(durationS);

    // Estimate formants (Tier 2) from the recorded clip, then score the voice.
    const formants = await safe(() => this.d.formant.analyze(result.blob), null);
    const gender = this.d.gender.analyze(formants, durationS);
    this.showGender(gender, durationS);

    const recording: StoredRecording = {
      id: crypto.randomUUID(),
      name: formatRecordingName(this.startedAt),
      createdAt: this.startedAt.getTime(),
      source: 'recorded',
      blob: result.blob,
      mimeType: result.mimeType,
      durationMs: result.durationMs,
      // Persist only the summary — the breakdown's raw per-frame samples would
      // bloat storage and are only needed for the live transparency panel.
      ...(gender ? { gender: stripBreakdown(gender) } : {}),
      noiseReduction: this.noiseLevel,
    };

    try {
      await this.d.store.add(recording);
      this.d.list.render(await this.d.store.list());
    } catch (err) {
      this.d.notify(
        err instanceof DOMException && err.name === 'QuotaExceededError'
          ? 'Storage is full — delete some recordings and try again.'
          : 'Could not save the recording locally.',
        'error',
      );
    }

    this.cleanupAfterStop();
    this.d.state.set('done');
  }

  /** End a live-tracking session. There is no audio to finalize or save — just
   *  release the mic and summarize the session from the pitch that was tracked. */
  private stopLive(): void {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    const durationS = this.d.capture.elapsedMs() / 1000;
    this.d.view.setState('idle');

    this.d.pitchGraph.showAll(durationS);
    this.d.volumeGraph.showAll(durationS);
    // Pitch-only: formants are estimated from a decoded recording, which a live
    // session deliberately doesn't have.
    this.showGender(this.d.gender.analyze(null, durationS), durationS, 'live');

    this.cleanupAfterStop();
    this.d.state.set('done');
  }

  /** Encode a stored recording to MP3 and trigger download. */
  async download(id: string): Promise<void> {
    const rec = await this.d.store.get(id);
    if (!rec) return;
    // The time goes into the file's metadata as well as its name, so it is still
    // known if the file is renamed and uploaded back. For an upload that is the
    // time its own metadata gave, if any — when it was *added* here is not when
    // it was recorded.
    const uploaded = rec.source === 'uploaded';
    const recordedAt = uploaded ? rec.recordedAt : rec.createdAt;
    try {
      const mp3 = await this.d.encodeMp3(rec.blob, {
        title: uploaded ? stripExtension(rec.name) : rec.name,
        ...(recordedAt !== undefined ? { recordedAt: new Date(recordedAt) } : {}),
      });
      downloadBlob(mp3, toSafeFilename(uploaded ? stripExtension(rec.name) : rec.name, 'mp3'));
    } catch {
      this.d.notify('Could not encode this recording to MP3.', 'error');
    }
  }

  /** Re-analyze a stored recording and load its data into the whole page. */
  async preview(id: string): Promise<void> {
    // Don't disturb an in-progress capture.
    if (this.d.state.current !== 'idle' && this.d.state.current !== 'done') return;

    const rec = await this.d.store.get(id);
    if (!rec) return;

    // Re-run with the noise settings the take was made with, so the preview
    // matches what was shown at the time (older takes had none).
    const profile = NOISE_PROFILES[rec.noiseReduction ?? 'off'];
    const data = await safe(() => this.d.offline.analyze(rec.blob, profile), null);
    if (!data) {
      this.d.notify('Could not analyze this recording.', 'error');
      return;
    }

    this.present(rec.name, rec.durationMs, data);
    this.d.state.set('done');
  }

  /** Analyze an audio file from the user's device, keep it alongside the
   *  recordings, and show its analysis — as if it had just been recorded. */
  async upload(file: File): Promise<void> {
    const before = this.d.state.current;
    if (before !== 'idle' && before !== 'done') {
      this.d.notify('Stop the microphone before uploading a file.', 'warning');
      return;
    }

    // Hold the 'analyzing' phase so Record/Live/Preview can't start underneath.
    this.d.state.set('analyzing');
    this.d.view.setStatus(`Analyzing ${file.name}…`);
    let shown = false;
    try {
      const length = await safe(() => this.d.probeDuration(file), null);
      if (length !== null && length > MAX_UPLOAD_S) {
        this.d.notify(
          `“${file.name}” is ${formatElapsed(length * 1000)} long. Files over ` +
            `${MAX_UPLOAD_S / 60} minutes are too large to analyze in the browser.`,
          'error',
        );
        return;
      }

      const level = this.d.noise.level;
      const data = await safe(() => this.d.offline.analyze(file, NOISE_PROFILES[level]), null);
      if (!data) {
        this.d.notify(`Could not read any audio from “${file.name}”.`, 'error');
        return;
      }
      const recordedAt = await safe(() => this.d.readRecordedAt(file), null);

      const recording: StoredRecording = {
        id: crypto.randomUUID(),
        name: file.name,
        createdAt: Date.now(),
        source: 'uploaded',
        blob: file,
        mimeType: file.type,
        durationMs: data.durationS * 1000,
        ...(recordedAt ? { recordedAt: recordedAt.getTime() } : {}),
        ...(data.gender ? { gender: stripBreakdown(data.gender) } : {}),
        noiseReduction: level,
      };
      try {
        await this.d.store.add(recording);
        this.d.list.render(await this.d.store.list());
      } catch (err) {
        // The analysis is still worth showing even if the file can't be kept.
        this.d.notify(
          err instanceof DOMException && err.name === 'QuotaExceededError'
            ? 'Storage is full — the file was analyzed but not saved.'
            : 'The file was analyzed but could not be saved locally.',
          'warning',
        );
      }

      this.present(recording.name, recording.durationMs, data);
      shown = true;
    } finally {
      if (!shown) this.d.view.setStatus('Ready to record');
      this.d.state.set(shown ? 'done' : before);
    }
  }

  /** Load a finished analysis into the whole page: graphs, card, and readouts. */
  private present(name: string, durationMs: number, data: PreviewData): void {
    this.d.pitchGraph.loadSeries(data.times, data.pitch, data.durationS);
    this.d.volumeGraph.loadSeries(data.times, data.volume, data.gate, data.durationS);
    this.showGender(data.gender, data.durationS);

    this.d.view.updateTime(durationMs);
    this.d.view.updateVolume(data.medianDb, dbToPercent(data.medianDb));
    this.d.view.setStatus(`Previewing ${name}`);
  }

  async remove(id: string): Promise<void> {
    await this.d.store.delete(id);
    this.d.list.render(await this.d.store.list());
  }

  /** Fill (or blank) the voice-character card and the pitch readout from a result. */
  private showGender(
    gender: GenderResult | null,
    durationS: number,
    source: 'recording' | 'live' = 'recording',
  ): void {
    if (gender) {
      this.d.gauge.show(gender, durationS, source);
      this.d.details.show(gender);
      this.d.view.updatePitch(gender.medianF0, hzToNoteName(gender.medianF0), 'median');
    } else {
      this.d.gauge.showInsufficient();
      this.d.details.hide();
      this.d.view.updatePitch(null, null);
    }
  }

  private resetForNewTake(): void {
    this.lastStatAt = 0;
    this.d.gender.reset();
    this.d.stabilizer.reset();
    this.d.readout.reset();
    this.d.volume.reset();
    this.d.pitchGraph.clear();
    this.d.volumeGraph.clear();
    this.d.gauge.hide();
    this.d.details.hide();
    this.d.view.resetLive();
  }

  private cleanupAfterStop(): void {
    this.d.capture.dispose();
    this.d.noise.setEnabled(true);
    this.d.view.setStatus('Ready to record');
  }

  private handleStartError(err: unknown): void {
    const message =
      err instanceof CaptureError ? err.message : 'Could not start recording.';
    this.d.notify(message, 'error');
    this.d.capture.dispose();
    this.d.noise.setEnabled(true);
    this.d.view.setState('idle');
    this.d.state.set('idle');
  }
}

/** Drop the transparency breakdown (raw samples) before persisting a result. */
function stripBreakdown(gender: GenderResult): GenderResult {
  const { breakdown: _breakdown, ...summary } = gender;
  return summary;
}

/** Run an async producer, returning a fallback if it throws (e.g. DB blocked). */
async function safe<T>(producer: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await producer();
  } catch {
    return fallback;
  }
}
