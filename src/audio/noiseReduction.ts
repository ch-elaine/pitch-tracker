/** Noise-reduction levels: what each one switches on, in one place so the
 *  capture graph, the offline re-analysis, and the settings UI can't disagree.
 *
 *  Three independent tools are combined, mildest first:
 *    1. Rumble filter — a high-pass below the voice band, on the ANALYSIS path
 *       only (the saved recording is not altered by it).
 *    2. Noise gate — frames no louder than the room's own background are not
 *       pitch-tracked (see NoiseGate.ts). Also analysis-only.
 *    3. Browser noise suppression — the `noiseSuppression` microphone constraint.
 *       This one changes the captured audio itself, so it cleans the recording
 *       too, at the cost of slightly colouring loudness/formant readings. */

export type NoiseReductionLevel = 'off' | 'low' | 'medium' | 'high';

export const NOISE_LEVELS: readonly NoiseReductionLevel[] = ['off', 'low', 'medium', 'high'];

export const DEFAULT_NOISE_LEVEL: NoiseReductionLevel = 'low';

export interface NoiseProfile {
  label: string;
  /** One-line, user-facing explanation shown under the selector. */
  description: string;
  /** High-pass cutoff (Hz) for the analysis path, or null for no filter. */
  rumbleCutoffHz: number | null;
  /** How far (dB) above the measured background a frame must be to count as
   *  voice, or null for no gate. */
  gateMarginDb: number | null;
  /** Ask the browser to noise-suppress the microphone track. */
  browserSuppression: boolean;
}

export const NOISE_PROFILES: Record<NoiseReductionLevel, NoiseProfile> = {
  off: {
    label: 'Off',
    description: 'Raw microphone signal — nothing is filtered.',
    rumbleCutoffHz: null,
    gateMarginDb: null,
    browserSuppression: false,
  },
  low: {
    label: 'Low',
    description:
      'Filters low rumble and ignores steady background noise when tracking pitch. ' +
      'The saved recording is untouched.',
    rumbleCutoffHz: 70,
    gateMarginDb: 6,
    browserSuppression: false,
  },
  medium: {
    label: 'Medium',
    description:
      'Also turns on your browser’s microphone noise suppression, which cleans up ' +
      'the saved recording as well.',
    rumbleCutoffHz: 70,
    gateMarginDb: 9,
    browserSuppression: true,
  },
  high: {
    label: 'High',
    description:
      'For noisy rooms: only sound well above the background counts as voice. ' +
      'Very quiet speech may be skipped.',
    rumbleCutoffHz: 85,
    gateMarginDb: 14,
    browserSuppression: true,
  },
};

export function isNoiseLevel(value: unknown): value is NoiseReductionLevel {
  return typeof value === 'string' && (NOISE_LEVELS as readonly string[]).includes(value);
}

/** Resonance of the two biquad stages that together form a 4th-order
 *  Butterworth high-pass (24 dB/octave, no passband ripple). Web Audio expresses
 *  a high-pass's Q in decibels: these are 20·log10 of the classic 0.541 / 1.307. */
const BUTTERWORTH_STAGE_Q_DB = [-5.33, 2.32] as const;

/** Builds the rumble filter in any audio context (live or offline) so both
 *  paths filter identically. Connect a source to `input`; read from `output`. */
export function createRumbleFilter(
  ctx: BaseAudioContext,
  cutoffHz: number,
): { input: AudioNode; output: AudioNode } {
  const stages = BUTTERWORTH_STAGE_Q_DB.map((q) => {
    const stage = ctx.createBiquadFilter();
    stage.type = 'highpass';
    stage.frequency.value = cutoffHz;
    stage.Q.value = q;
    return stage;
  });
  const [first, second] = stages as [BiquadFilterNode, BiquadFilterNode];
  first.connect(second);
  return { input: first, output: second };
}
