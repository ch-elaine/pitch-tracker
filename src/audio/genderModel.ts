/** Single source of truth for the voice-character model: the constants and the
 *  scoring functions. Both GenderAnalyzer (compute) and the transparency graphs
 *  (display) import from here, so the visuals can never drift from the math.
 *
 *  Each cue is scored on its own from -1 (masculine-typical) to +1
 *  (feminine-typical), and the result is the weighted average of the cues that
 *  could be measured. No single cue can therefore carry the result further than
 *  its weight: a voice whose cues disagree lands in between, which is how such
 *  voices are heard.
 *
 *  The centres, spreads and weights were set with scripts/evaluate-voice.mjs on
 *  labelled speech (see the readme for the numbers). */

import type { CueValues, VoiceCue } from '../lib/types';

/** The order cues are listed in wherever they are shown. */
export const VOICE_CUES: readonly VoiceCue[] = ['pitch', 'resonance', 'weight'];

export interface CueModel {
  /** The measurement that reads as neutral (score 0). */
  center: number;
  /** Distance from the centre at which the score reaches tanh(1) ≈ ±0.76. */
  spread: number;
  /** Share of the result when every cue is available. They sum to 1. */
  weight: number;
}

export const GENDER_MODEL = {
  /** |score| below this reads as androgynous. */
  androgynousBand: 0.33,
  cues: {
    /** Median F0 (Hz): the centre of the androgynous band; the tails saturate. */
    pitch: { center: 165, spread: 35, weight: 0.5 },
    /** Formant spacing (Hz) — wider spacing is a shorter vocal tract. 1080 Hz
     *  corresponds to 16.2 cm. */
    resonance: { center: 1080, spread: 60, weight: 0.45 },
    /** H1*–H2* (dB): how far the first harmonic stands above the second. The
     *  groups overlap widely on this one, hence the small weight. */
    weight: { center: 4, spread: 3.5, weight: 0.05 },
  },
} as const satisfies { androgynousBand: number; cues: Record<VoiceCue, CueModel> };

export type GenderLabel = 'Male' | 'Androgynous' | 'Female';

/** A cue's measurement → -1..+1 (lower = masculine-typical, higher = feminine-typical). */
export function cueScore(cue: VoiceCue, value: number): number {
  const { center, spread } = GENDER_MODEL.cues[cue];
  return Math.tanh((value - center) / spread);
}

/** F0 (Hz) → -1..+1 score. */
export function f0ToScore(hz: number): number {
  return cueScore('pitch', hz);
}

/** Score every measurement that is present. */
export function scoreCues(values: CueValues): CueValues {
  const scores: CueValues = {};
  for (const cue of VOICE_CUES) {
    const value = values[cue];
    if (value !== undefined) scores[cue] = cueScore(cue, value);
  }
  return scores;
}

/** Each available cue's share of the blended score (they sum to 1). A cue that
 *  could not be measured hands its share to the others in proportion. */
export function cueShares(scores: CueValues): CueValues {
  let total = 0;
  for (const cue of VOICE_CUES) {
    if (scores[cue] !== undefined) total += GENDER_MODEL.cues[cue].weight;
  }
  const shares: CueValues = {};
  if (total === 0) return shares;
  for (const cue of VOICE_CUES) {
    if (scores[cue] !== undefined) shares[cue] = GENDER_MODEL.cues[cue].weight / total;
  }
  return shares;
}

/** Weighted average of the cue scores that are present; 0 when none are. */
export function blendCues(scores: CueValues): number {
  const shares = cueShares(scores);
  let blended = 0;
  for (const cue of VOICE_CUES) blended += (shares[cue] ?? 0) * (scores[cue] ?? 0);
  return blended;
}

export function scoreToLabel(score: number): GenderLabel {
  if (score < -GENDER_MODEL.androgynousBand) return 'Male';
  if (score > GENDER_MODEL.androgynousBand) return 'Female';
  return 'Androgynous';
}

/** The F0 (Hz) values where the pitch score crosses the androgynous-band
 *  thresholds — used to color the pitch graphs into male / androgynous / female
 *  regions. */
export function f0BandThresholds(): { maleMax: number; femaleMin: number } {
  const { center, spread } = GENDER_MODEL.cues.pitch;
  const half = Math.atanh(GENDER_MODEL.androgynousBand) * spread;
  return { maleMax: center - half, femaleMin: center + half };
}
