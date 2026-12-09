/** Accumulates the per-frame F0 stream during a recording, then scores the voice
 *  on a continuous masculine↔androgynous↔feminine spectrum from up to three
 *  cues: pitch from the F0 stream itself, resonance and vocal weight from a
 *  spectral analysis of the recording when there is one. The scoring model lives
 *  in genderModel.ts so the transparency graphs render the exact same math.
 *
 *  Frames are kept with their timestamps so the same model can also be run over
 *  a sliding window (voiceTimeline.ts) — the whole-clip score answers "how does
 *  this voice sound", the timeline answers "where".
 *
 *  This is a perceptual ACOUSTIC heuristic — not a determination of gender
 *  identity (see the voice-gender-analysis skill). */

import type { CueValues, GenderResult } from '../lib/types';
import type { SpectralAnalysis } from './spectralFeatures';
import { spacingToTractCm } from './spectralFeatures';
import { GENDER_MODEL, VOICE_CUES, blendCues, cueShares, scoreCues, scoreToLabel } from './genderModel';
import { buildVoiceTimeline } from './voiceTimeline';

/** Minimum voiced frames before a result is meaningful. */
const MIN_VOICED_FRAMES = 12;
/** Voiced frames at which the amount of speech stops limiting confidence. */
const FULL_CONFIDENCE_FRAMES = 100;

export class GenderAnalyzer {
  /** Every analyzed frame, voiced or not, in time order. */
  private readonly times: number[] = [];
  private readonly pitches: (number | null)[] = [];
  /** The voiced subset, which is all the whole-clip statistics need. */
  private readonly f0s: number[] = [];

  /**
   * Feed each per-frame pitch reading.
   * @param hz  detected F0, or null for an unvoiced frame.
   * @param tS  the frame's time in seconds from the start of the recording.
   */
  collect(hz: number | null, tS: number): void {
    const voiced = hz !== null && hz >= 60 && hz <= 1000 ? hz : null;
    this.times.push(tS);
    this.pitches.push(voiced);
    if (voiced !== null) this.f0s.push(voiced);
  }

  reset(): void {
    this.times.length = 0;
    this.pitches.length = 0;
    this.f0s.length = 0;
  }

  /**
   * Score the accumulated recording; null if too few voiced frames.
   * @param spectral  the recording's spectral analysis, for the resonance and
   *                  vocal-weight cues; without it the result rests on pitch.
   * @param durationS clip length; defaults to the last frame's timestamp.
   */
  analyze(spectral?: SpectralAnalysis | null, durationS?: number): GenderResult | null {
    if (this.f0s.length < MIN_VOICED_FRAMES) return null;

    const sorted = [...this.f0s].sort((a, b) => a - b);
    const median = percentile(sorted, 0.5);
    const tilt = spectral?.tilt ?? undefined;

    const values: CueValues = {
      pitch: median,
      ...(spectral ? { resonance: spectral.spacing } : {}),
      ...(tilt !== undefined ? { weight: tilt } : {}),
    };
    const cueScores = scoreCues(values);
    const shares = cueShares(cueScores);
    const score = blendCues(cueScores);

    // Confidence: enough voiced speech, enough of the cues, and cues that agree.
    let coverage = 0;
    let disagreement = 0;
    for (const cue of VOICE_CUES) {
      const cueScore = cueScores[cue];
      if (cueScore === undefined) continue;
      coverage += GENDER_MODEL.cues[cue].weight;
      disagreement += (shares[cue] ?? 0) * Math.abs(cueScore - score);
    }
    const amount = Math.min(1, this.f0s.length / FULL_CONFIDENCE_FRAMES);
    const agreement = Math.max(0, 1 - disagreement);
    const confidence = round2(0.4 * amount + 0.3 * coverage + 0.3 * agreement);

    const timeline = buildVoiceTimeline({
      times: this.times,
      pitches: this.pitches,
      durationS: durationS ?? this.times[this.times.length - 1] ?? 0,
      fallback: cueScores,
      ...(spectral ? { spectralTrack: spectral.track } : {}),
    });

    return {
      score,
      label: scoreToLabel(score),
      confidence,
      medianF0: Math.round(median),
      // Only the medians: the per-frame track would bloat the result.
      ...(spectral
        ? {
            resonance: {
              formants: spectral.formants,
              spacing: spectral.spacing,
              tractCm: spacingToTractCm(spectral.spacing),
            },
          }
        : {}),
      ...(tilt !== undefined ? { tilt } : {}),
      breakdown: { f0Samples: [...this.f0s], cueScores, timeline },
    };
  }
}

function percentile(sortedAsc: number[], p: number): number {
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.floor(sortedAsc.length * p)));
  return sortedAsc[idx] ?? 0;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
