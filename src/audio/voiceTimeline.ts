/** Scores the voice over time instead of once for the whole clip, so the UI can
 *  show which parts of a recording sound more masculine or more feminine.
 *
 *  Every `hopS` seconds the same model as the overall result (genderModel.ts) is
 *  applied to a window centred on that moment: the window's median F0 gives the
 *  pitch score, its median F1/F2 the formant score, and the two are blended with
 *  the model's own weights. Windows with too little voiced audio score null and
 *  are drawn as gaps.
 *
 *  A window holds only a handful of syllables, so this is noisier than the
 *  whole-clip estimate — formants especially shift with which vowels were
 *  spoken. They therefore get a wider window than pitch. Pure functions. */

import type { VoiceTimelinePoint } from '../lib/types';
import type { FormantFrame } from './FormantAnalyzer';
import { GENDER_MODEL, f0ToScore, formantsToScore, scoreToLabel } from './genderModel';

export const TIMELINE = {
  /** Spacing of timeline points (s). */
  hopS: 0.1,
  /** Width of the pitch window (s). */
  pitchWindowS: 1,
  /** Width of the formant window (s) — wider, to average over several vowels. */
  formantWindowS: 2,
  /** A window needs at least this many voiced frames… */
  minVoicedFrames: 5,
  /** …making up at least this share of its frames. */
  minVoicedFraction: 0.2,
  /** Formant frames needed before a window uses its own formants. */
  minFormantFrames: 4,
} as const;

export interface TimelineInput {
  /** Timestamp (s) of every analyzed frame, ascending. */
  times: readonly number[];
  /** F0 for each frame, null where unvoiced. Same length as `times`. */
  pitches: readonly (number | null)[];
  /** Per-frame formants, ascending in time. Omit for a pitch-only timeline. */
  formantTrack?: readonly FormantFrame[];
  /** Whole-clip formant score, used by windows with too few formant frames. */
  fallbackFormantScore?: number;
  durationS: number;
}

export function buildVoiceTimeline(input: TimelineInput): VoiceTimelinePoint[] {
  const { times, pitches, formantTrack, fallbackFormantScore, durationS } = input;
  const points: VoiceTimelinePoint[] = [];
  const steps = Math.floor(durationS / TIMELINE.hopS);

  // Window edges only ever move forward, so each cursor sweeps its array once.
  let pLo = 0;
  let pHi = 0;
  let fLo = 0;
  let fHi = 0;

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
    let score = f0ToScore(f0);

    let formantScore = fallbackFormantScore;
    if (formantTrack) {
      const fFrom = t - TIMELINE.formantWindowS / 2;
      const fTo = t + TIMELINE.formantWindowS / 2;
      while (fLo < formantTrack.length && (formantTrack[fLo]?.t ?? 0) < fFrom) fLo++;
      while (fHi < formantTrack.length && (formantTrack[fHi]?.t ?? 0) <= fTo) fHi++;
      if (fHi - fLo >= TIMELINE.minFormantFrames) {
        const window = formantTrack.slice(fLo, fHi);
        formantScore = formantsToScore(
          median(window.map((f) => f.f1)),
          median(window.map((f) => f.f2)),
        );
      }
    }
    if (formantScore !== undefined) {
      score = GENDER_MODEL.f0Weight * score + (1 - GENDER_MODEL.f0Weight) * formantScore;
    }

    points.push({ t, score, f0 });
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
