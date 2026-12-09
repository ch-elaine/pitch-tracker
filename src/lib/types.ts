/** Shared interfaces. Keeping contracts narrow lets the controller depend on
 *  abstractions rather than concrete classes (Dependency Inversion). */

import type { NoiseReductionLevel } from '../audio/noiseReduction';

/** Continuous voice-character estimate from the recording's acoustic statistics. */
export interface GenderResult {
  /** -1 = masculine-typical … 0 = androgynous … +1 = feminine-typical. */
  score: number;
  label: 'Male' | 'Androgynous' | 'Female';
  /** 0..1 — based on voiced-frame count, pitch dispersion, and F0/formant agreement. */
  confidence: number;
  /** Median fundamental frequency (Hz) across voiced frames. */
  medianF0: number;
  /** Which signals contributed to the score. */
  method: 'f0' | 'f0+formants';
  /** Median formant frequencies (Hz), present when formant analysis succeeded. */
  formants?: { f1: number; f2: number };
  /** Underlying data for the transparency graphs. Omitted from persisted records
   *  (the raw per-frame samples would bloat storage); present for live display. */
  breakdown?: GenderBreakdown;
}

/** The raw inputs behind a GenderResult, surfaced for user transparency. */
export interface GenderBreakdown {
  /** Every voiced per-frame F0 (Hz) that fed the median. */
  f0Samples: number[];
  /** -1..+1 sub-score from pitch alone. */
  f0Score: number;
  /** -1..+1 sub-score from formants, when available. */
  formantScore?: number;
  /** The same score computed over a sliding window, so the UI can show which
   *  parts of the recording sound more masculine or more feminine. */
  timeline: VoiceTimelinePoint[];
}

/** One step of the voice-character timeline (see audio/voiceTimeline.ts). */
export interface VoiceTimelinePoint {
  /** Window centre, in seconds from the start of the recording. */
  t: number;
  /** -1..+1 like GenderResult.score; null where there was too little voice. */
  score: number | null;
  /** Median F0 (Hz) of the window; null where there was too little voice. */
  f0: number | null;
}

/** A recording persisted in the browser. */
export interface StoredRecording {
  id: string;
  /** Display name: `M-D-YYYY, h.mm.ss AM/PM` for takes recorded here (see
   *  lib/time.ts), the file's own name for uploads. */
  name: string;
  /** When the entry was added (epoch ms) — for a take recorded here, also when
   *  it was made. Orders the list. */
  createdAt: number;
  /** Where the audio came from. Absent on entries stored before uploads existed
   *  (those were all recorded here). */
  source?: 'recorded' | 'uploaded';
  /** For uploads: when the audio was originally recorded (epoch ms), if the
   *  file's metadata says. An upload's `createdAt` is only when it was added. */
  recordedAt?: number;
  blob: Blob;
  mimeType: string;
  durationMs: number;
  gender?: GenderResult;
  /** Noise-reduction level the take was analyzed with, so a preview re-runs the
   *  same pipeline. Absent on recordings made before the setting existed. */
  noiseReduction?: NoiseReductionLevel;
}

/** Persistence contract for recordings (implemented over IndexedDB). */
export interface RecordingStore {
  add(rec: StoredRecording): Promise<void>;
  list(): Promise<StoredRecording[]>;
  get(id: string): Promise<StoredRecording | undefined>;
  delete(id: string): Promise<void>;
}

export interface Mp3Options {
  kbps?: number;
  /** Written into the file's metadata (ID3), so they survive a rename. */
  title?: string;
  recordedAt?: Date;
}

/** Encodes a recorded audio blob to an MP3 blob (client-side). */
export type Mp3Encode = (blob: Blob, options?: Mp3Options) => Promise<Blob>;
