/** Owns microphone access, the Web Audio analysis graph, and the MediaRecorder.
 *  Produces per-frame time-domain data for analysis and the final recorded blob.
 *  The recorder is optional: live tracking opens the same graph without it, so
 *  nothing is captured to a file.
 *  No DOM, no DSP — just capture plumbing and lifecycle (see audio-capture skill). */

import fixWebmDuration from 'fix-webm-duration';
import { NOISE_PROFILES, createRumbleFilter, type NoiseProfile } from './noiseReduction';

export interface CaptureResult {
  blob: Blob;
  mimeType: string;
  durationMs: number;
}

/** Raised when getUserMedia fails; `kind` lets the UI show a tailored message. */
export class CaptureError extends Error {
  constructor(
    message: string,
    readonly kind: 'insecure' | 'denied' | 'no-device' | 'busy' | 'unknown',
  ) {
    super(message);
    this.name = 'CaptureError';
  }
}

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return PREFERRED_MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
}

export class AudioCapture {
  readonly fftSize = 2048;
  private readonly frameBuffer = new Float32Array(this.fftSize);

  private ctx: AudioContext | undefined;
  private stream: MediaStream | undefined;
  private analyser: AnalyserNode | undefined;
  private recorder: MediaRecorder | undefined;
  private chunks: Blob[] = [];
  private startedAt = 0;
  /** The mimeType we requested; the authoritative fallback when the recorder
   *  reports an empty `mimeType` (some iOS/WebKit versions do). */
  private requestedMime: string | undefined;
  private suppressionDeclined = false;

  /** Effective sample rate of the capture graph (falls back to 44.1k pre-start). */
  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 44100;
  }

  /** True if the last start() asked the browser for noise suppression and the
   *  browser reported that it did not turn it on. */
  get browserSuppressionDeclined(): boolean {
    return this.suppressionDeclined;
  }

  /**
   * @param noise  what to filter (see noiseReduction.ts); defaults to nothing.
   * @param record false to analyze only — no MediaRecorder, so stop() is not
   *               available and the session ends with dispose().
   */
  async start(noise: NoiseProfile = NOISE_PROFILES.off, record = true): Promise<void> {
    if (!window.isSecureContext) {
      throw new CaptureError('Microphone requires HTTPS or localhost.', 'insecure');
    }

    try {
      // Echo cancellation and auto-gain stay off whatever the level: the first
      // warps the spectrum, the second makes loudness readings meaningless.
      // Noise suppression is the user's call — it is the one browser feature
      // that cleans the recording itself, at a small cost in measurement purity.
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: noise.browserSuppression,
          autoGainControl: false,
          channelCount: 1,
        },
      });
    } catch (err) {
      throw this.toCaptureError(err);
    }

    // The constraint is a request, not a guarantee; note when it was not honoured
    // so the UI can say so. (Browsers that don't report the setting are trusted.)
    const applied = this.stream.getAudioTracks()[0]?.getSettings().noiseSuppression;
    this.suppressionDeclined = noise.browserSuppression && applied === false;

    this.ctx = new AudioContext();
    await this.ctx.resume();

    const source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = this.fftSize;
    this.analyser.smoothingTimeConstant = 0; // raw frames; we smooth downstream
    if (noise.rumbleCutoffHz === null) {
      source.connect(this.analyser);
    } else {
      // Analysis path only: the recorder below still gets the unfiltered stream.
      const filter = createRumbleFilter(this.ctx, noise.rumbleCutoffHz);
      source.connect(filter.input);
      filter.output.connect(this.analyser);
    }
    // Intentionally NOT connected to ctx.destination — avoids echoing mic to speakers.

    if (record) {
      this.requestedMime = pickMimeType();
      this.recorder = new MediaRecorder(
        this.stream,
        this.requestedMime ? { mimeType: this.requestedMime } : undefined,
      );
      this.chunks = [];
      this.recorder.ondataavailable = (e) => {
        if (e.data.size > 0) this.chunks.push(e.data);
      };
      // No timeslice: a single, fully-finalized file is emitted on stop(). Passing a
      // timeslice makes iOS/WebKit produce a *fragmented* mp4 whose concatenated chunks
      // have no top-level moov atom — unplayable once stored and re-loaded (both the
      // <audio> element and decodeAudioData error out). Nothing consumes intermediate
      // chunks here; live analysis reads the AnalyserNode, not the recorder.
      this.recorder.start();
    }
    this.startedAt = performance.now();
  }

  /** Fills and returns the shared time-domain buffer (no per-call allocation). */
  readFrame(): Float32Array {
    this.analyser?.getFloatTimeDomainData(this.frameBuffer);
    return this.frameBuffer;
  }

  elapsedMs(): number {
    return this.startedAt === 0 ? 0 : performance.now() - this.startedAt;
  }

  /** Stops recording and resolves with the assembled blob. */
  stop(): Promise<CaptureResult> {
    return new Promise<CaptureResult>((resolve, reject) => {
      const recorder = this.recorder;
      if (!recorder) {
        reject(new Error('stop() called while not recording'));
        return;
      }
      const durationMs = this.elapsedMs();
      recorder.onstop = () => {
        // Prefer what the recorder reports; fall back to the requested type, then
        // the chunk's own type, then webm. iOS sometimes leaves `mimeType` blank.
        const mimeType =
          recorder.mimeType || this.requestedMime || this.chunks[0]?.type || 'audio/webm';
        const blob = new Blob(this.chunks, { type: mimeType });
        // WebM from MediaRecorder lacks duration metadata, which breaks the
        // playback seek bar; write the real duration into the header at the
        // source so every consumer (player, storage, MP3) sees a correct file.
        if (mimeType.includes('webm')) {
          fixWebmDuration(blob, durationMs)
            .then((fixed) => resolve({ blob: fixed, mimeType, durationMs }))
            .catch(() => resolve({ blob, mimeType, durationMs }));
        } else {
          resolve({ blob, mimeType, durationMs });
        }
      };
      recorder.stop();
    });
  }

  /** Releases the mic, audio context, and all node references. Idempotent. */
  dispose(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
    this.stream = undefined;
    this.ctx = undefined;
    this.analyser = undefined;
    this.recorder = undefined;
    this.chunks = [];
    this.startedAt = 0;
  }

  private toCaptureError(err: unknown): CaptureError {
    const name = err instanceof DOMException ? err.name : '';
    switch (name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return new CaptureError('Microphone permission was denied.', 'denied');
      case 'NotFoundError':
        return new CaptureError('No microphone was found.', 'no-device');
      case 'NotReadableError':
        return new CaptureError('The microphone is already in use.', 'busy');
      default:
        return new CaptureError('Could not access the microphone.', 'unknown');
    }
  }
}
