/** Scores the voice over time instead of once for the whole clip, so the UI can
 *  show which parts of a recording sound more masculine or more feminine.
 *
 *  Every `hopS` seconds the same model as the overall result (genderModel.ts) is
 *  applied to a window centred on that moment: the window's median F0 gives the
 *  pitch score, its median formant spacing the resonance score, its median
 *  H1*–H2* the vocal-weight score, and they are blended with the model's own
 *  weights. Windows with too little voiced audio score null and are drawn as
 *  gaps.
 *
 *  A window holds only a handful of syllables, so this is noisier than the
 *  whole-clip estimate — the spectral cues especially shift with which sounds
 *  were spoken. They therefore get a wider window than pitch, and a window that
 *  cannot measure a cue itself borrows the whole clip's score for it.
 *  Pure functions. */

import type { CueValues, VoiceTimelinePoint } from '../lib/types';
import { formantSpacing, medianFormants, medianTilt, type SpectralFrame } from './spectralFeatures';
import { blendCues, cueScore, scoreToLabel } from './genderModel';

export const TIMELINE = {
  /** Spacing of timeline points (s). */
  hopS: 0.1,
  /** Width of the pitch window (s). */
  pitchWindowS: 1,
  /** Width of the spectral window (s) — wider, to average over several vowels. */
  spectralWindowS: 2,
  /** A window needs at least this many voiced frames… */
  minVoicedFrames: 5,
  /** …making up at least this share of its frames. */
  minVoicedFraction: 0.2,
  /** Spectral frames needed before a window uses its own resonance and weight
   *  (about a third of a second of vowels). */
  minSpectralFrames: 15,
} as const;

export interface TimelineInput {
  /** Timestamp (s) of every analyzed frame, ascending. */
  times: readonly number[];
  /** F0 for each frame, null where unvoiced. Same length as `times`. */
  pitches: readonly (number | null)[];
  /** Per-frame spectral measurements, ascending in time. Omit for a timeline
   *  without window-by-window resonance and weight. */
  spectralTrack?: readonly SpectralFrame[];
  /** Whole-clip cue scores, used for the cues a window cannot measure itself. */
  fallback?: CueValues;
  durationS: number;
}

export function buildVoiceTimeline(input: TimelineInput): VoiceTimelinePoint[] {
  const { times, pitches, spectralTrack, fallback, durationS } = input;
  const points: VoiceTimelinePoint[] = [];
  const steps = Math.floor(durationS / TIMELINE.hopS);

  // Window edges only ever move forward, so each cursor sweeps its array once.
  let pLo = 0;
  let pHi = 0;
  let sLo = 0;
  let sHi = 0;

  for (let k = 0; k <= steps; k++) {
    const t = k * TIMELINE.hopS;

    const pFrom = t - TIMELINE.pitchWindowS / 2;
    const pTo = t + TIMELINE.pitchWindowS / 2;
    while (pLo < times.length && (times[pLo] ?? 0) < pFrom) pLo++;
    while (pHi < times.length && (times[pHi] ?? 0) <= pTo) pHi++;

    const voiced: number[] = [];
    for (let i = pLo; i < pHi; i++) {
      const hz = pitches[i];
      if (hz != null) voiced.push(hz);
    }
    const total = pHi - pLo;
    if (
      voiced.length < TIMELINE.minVoicedFrames ||
      voiced.length < total * TIMELINE.minVoicedFraction
    ) {
      points.push({ t, score: null, f0: null });
      continue;
    }

    const f0 = median(voiced);
    const scores: CueValues = { ...fallback, pitch: cueScore('pitch', f0) };

    if (spectralTrack) {
      const sFrom = t - TIMELINE.spectralWindowS / 2;
      const sTo = t + TIMELINE.spectralWindowS / 2;
      while (sLo < spectralTrack.length && (spectralTrack[sLo]?.t ?? 0) < sFrom) sLo++;
      while (sHi < spectralTrack.length && (spectralTrack[sHi]?.t ?? 0) <= sTo) sHi++;
      const window = spectralTrack.slice(sLo, sHi);
      if (window.length >= TIMELINE.minSpectralFrames) {
        scores.resonance = cueScore('resonance', formantSpacing(medianFormants(window)));
        const tilt = medianTilt(window);
        if (tilt !== null) scores.weight = cueScore('weight', tilt);
      }
    }

    points.push({ t, score: blendCues(scores), f0 });
  }
  return points;
}

export interface VoiceShares {
  masculine: number;
  androgynous: number;
  feminine: number;
}

/** Fraction of the voiced timeline spent in each band (sums to 1); null when
 *  nothing was scored. */
export function voiceShares(points: readonly VoiceTimelinePoint[]): VoiceShares | null {
  const counts = { Male: 0, Androgynous: 0, Female: 0 };
  let scored = 0;
  for (const point of points) {
    if (point.score === null) continue;
    counts[scoreToLabel(point.score)]++;
    scored++;
  }
  if (scored === 0) return null;
  return {
    masculine: counts.Male / scored,
    androgynous: counts.Androgynous / scored,
    feminine: counts.Female / scored,
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  return sorted[mid] ?? 0;
}
