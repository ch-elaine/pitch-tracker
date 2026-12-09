/** Shared interfaces. Keeping contracts narrow lets the controller depend on
 *  abstractions rather than concrete classes (Dependency Inversion). */

import type { NoiseReductionLevel } from '../audio/noiseReduction';

/** The acoustic cues the voice-character score is built from (see
 *  audio/genderModel.ts for how each is scored and weighted):
 *    pitch     — median fundamental frequency
 *    resonance — vocal-tract length, from the spacing of the formants
 *    weight    — vocal weight: how much of the energy sits in the fundamental */
export type VoiceCue = 'pitch' | 'resonance' | 'weight';

/** One number per cue, for whichever cues could be measured. */
export type CueValues = Partial<Record<VoiceCue, number>>;

/** Continuous voice-character estimate from the recording's acoustic statistics. */
export interface GenderResult {
  /** -1 = masculine-typical … 0 = androgynous … +1 = feminine-typical. */
  score: number;
  label: 'Male' | 'Androgynous' | 'Female';
  /** 0..1 — from how much voiced speech there was, how many of the cues could
   *  be measured, and how well they agree with each other. */
  confidence: number;
  /** Median fundamental frequency (Hz) across voiced frames. */
  medianF0: number;
  /** Resonance, present when the recording's spectrum could be analyzed. */
  resonance?: {
    /** Median F1–F4 (Hz). */
    formants: [number, number, number, number];
    /** Average spacing between formants (Hz). */
    spacing: number;
    /** Length (cm) of the vocal tract that spacing corresponds to. */
    tractCm: number;
  };
  /** Vocal weight as H1*–H2* (dB): higher is lighter. Present when measurable. */
  tilt?: number;
  /** Underlying data for the transparency graphs. Omitted from persisted records
   *  (the raw per-frame samples would bloat storage); present for live display. */
  breakdown?: GenderBreakdown;
}

/** What is kept of a result alongside a stored recording — enough for the
 *  list's badge. Everything else is measured again from the audio on Preview. */
export type GenderSummary = Pick<GenderResult, 'score' | 'label' | 'confidence' | 'medianF0'>;

/** The raw inputs behind a GenderResult, surfaced for user transparency. */
export interface GenderBreakdown {
  /** Every voiced per-frame F0 (Hz) that fed the median. */
  f0Samples: number[];
  /** -1..+1 sub-score of each cue that could be measured. */
  cueScores: CueValues;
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
  gender?: GenderSummary;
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
