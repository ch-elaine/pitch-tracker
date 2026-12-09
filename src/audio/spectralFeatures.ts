/** Spectral measurements of a voice, taken on voiced frames only:
 *
 *    • resonance — the first four formants (F1–F4) and, from them, the average
 *      formant spacing. A uniform tube closed at one end resonates at
 *      (2n − 1)·c / 4L, so the spacing between formants is c / 2L: it measures
 *      the length of the vocal tract, and unlike any single formant it barely
 *      depends on which vowel is being spoken.
 *    • vocal weight — H1*–H2*, the level of the first harmonic over the second
 *      with the vocal tract's own boost removed. A light, breathy voice puts
 *      more of its energy in the fundamental; a heavy, pressed one less.
 *
 *  Pipeline per frame:
 *
 *    energy gate → autocorrelation voicing + F0 → pre-emphasis → Hamming →
 *    autocorrelation → Levinson-Durbin LPC → polynomial roots → F1–F4 →
 *    formant spacing; harmonic levels at F0 and 2·F0 → H1*–H2*
 *
 *  Pure DSP on PCM samples: no decoding, no DOM, so the same code runs in the
 *  browser and in the evaluation script (scripts/evaluate-voice.mjs). */

export const SPECTRUM = {
  /** Rate (Hz) the samples should be at: F1–F4 lie below its ~5.5 kHz Nyquist. */
  sampleRate: 11025,
  /** Frame length in samples (~46 ms: three periods of the lowest voices). */
  frame: 512,
  hop: 256,
  /** Speed of sound in the warm, humid air of the vocal tract (cm/s). */
  speedOfSound: 35_000,
} as const;

/** The four formants, lowest first (Hz). */
export type Formants = [number, number, number, number];

/** One voiced frame's measurements, stamped with the frame's centre time (s). */
export interface SpectralFrame {
  t: number;
  formants: Formants;
  /** H1*–H2* (dB); null where the harmonics could not be measured. */
  tilt: number | null;
}

/** Whole-clip medians plus the frames behind them, in time order — the track
 *  lets the voice timeline score a recording window by window. */
export interface SpectralAnalysis {
  /** Median of each formant across the voiced frames (Hz). */
  formants: Formants;
  /** Formant spacing (Hz) of those medians. */
  spacing: number;
  /** Median H1*–H2* (dB); null if too few frames allowed measuring it. */
  tilt: number | null;
  track: SpectralFrame[];
}

const PRE_EMPHASIS = 0.97;
/** Two poles per formant: room for six resonances below the Nyquist. */
const LPC_ORDER = 12;
/** Frames quieter than this share of the loud frames' level are skipped. */
const ENERGY_GATE = 0.15;
const LOUD_PERCENTILE = 0.95;
/** Speaking-pitch search range (Hz). */
const F0_MIN = 65;
const F0_MAX = 400;
/** Normalized autocorrelation a frame needs at its pitch period to be voiced. */
const VOICING_THRESHOLD = 0.5;
/** A shorter period is preferred over a longer one this close to the best
 *  match — the longer one is usually just two periods of the same voice. */
const OCTAVE_GUARD = 0.9;
/** Resonances broader than this (Hz) are spectral slope, not formants. */
const MAX_BANDWIDTH = 600;
/** Where each formant can plausibly sit in adult speech (Hz). */
const FORMANT_RANGES: readonly (readonly [number, number])[] = [
  [180, 1100],
  [550, 2900],
  [1400, 4000],
  [2500, 5200],
];
/** Minimum distance (Hz) between neighbouring formants. */
const MIN_FORMANT_GAP = 150;
/** Typical bandwidths (Hz) of F1 and F2, assumed when removing a formant's
 *  boost from a harmonic. */
const CORRECTION_BANDWIDTHS = [90, 110] as const;
/** How far (as a share of the frequency) a harmonic is searched for around
 *  where the pitch estimate puts it. */
const HARMONIC_SEARCH = 0.06;
const HARMONIC_STEPS = 7;
/** Frames needed before their median is taken to describe the voice. */
const MIN_VOICED_FRAMES = 15;
/** Frames analyzed between pauses (see `pause`). */
const FRAMES_PER_SLICE = 200;

/** Positions of F1–F4 along a uniform tube, in units of the formant spacing. */
const TUBE_POSITIONS = [0.5, 1.5, 2.5, 3.5] as const;
const TUBE_NORM = TUBE_POSITIONS.reduce((sum, x) => sum + x * x, 0);

/** Length (cm) of the uniform tube whose resonances are `spacing` Hz apart. */
export function spacingToTractCm(spacing: number): number {
  return SPECTRUM.speedOfSound / (2 * spacing);
}

/** The median of each formant over a run of frames. Taking the medians first
 *  and the spacing second averages over the vowels that were spoken, which is
 *  what makes the spacing a property of the speaker rather than of the text. */
export function medianFormants(frames: readonly SpectralFrame[]): Formants {
  return [0, 1, 2, 3].map((i) => median(frames.map((frame) => frame.formants[i] ?? 0))) as Formants;
}

/** Least-squares formant spacing: the uniform tube that best fits F1–F4. Higher
 *  formants pull harder, which suits them — they depend least on the vowel. */
export function formantSpacing(formants: Readonly<Formants>): number {
  let sum = 0;
  for (let i = 0; i < TUBE_POSITIONS.length; i++) {
    sum += (TUBE_POSITIONS[i] ?? 0) * (formants[i] ?? 0);
  }
  return sum / TUBE_NORM;
}

/**
 * Measure a clip. Returns null when it holds too little voiced speech.
 * @param samples    mono PCM, ideally at `SPECTRUM.sampleRate`.
 * @param sampleRate the rate `samples` are actually at.
 * @param pause      awaited every few hundred frames, so a caller on the UI
 *                   thread can let the page breathe during a long clip.
 */
export async function analyzeSpectrum(
  samples: Float32Array,
  sampleRate: number,
  pause?: () => Promise<void>,
): Promise<SpectralAnalysis | null> {
  const { frame: size, hop } = SPECTRUM;
  if (samples.length < size * 2) return null;

  // Per-frame level, to skip silence and breaths.
  const levels: number[] = [];
  for (let start = 0; start + size <= samples.length; start += hop) {
    let sum = 0;
    for (let i = 0; i < size; i++) {
      const v = samples[start + i] ?? 0;
      sum += v * v;
    }
    levels.push(Math.sqrt(sum / size));
  }
  const loud = percentile(levels, LOUD_PERCENTILE);
  if (loud === 0) return null;
  const gate = loud * ENERGY_GATE;

  const window = hammingWindow(size);
  const raw = new Float64Array(size);
  const shaped = new Float64Array(size);
  const track: SpectralFrame[] = [];

  for (let index = 0; index < levels.length; index++) {
    if (index > 0 && index % FRAMES_PER_SLICE === 0) await pause?.();
    if ((levels[index] ?? 0) < gate) continue;
    const start = index * hop;

    // The frame as recorded, centred on zero…
    let mean = 0;
    for (let i = 0; i < size; i++) mean += samples[start + i] ?? 0;
    mean /= size;
    for (let i = 0; i < size; i++) raw[i] = (samples[start + i] ?? 0) - mean;

    const f0 = estimatePitch(raw, sampleRate);
    if (f0 === null) continue;

    // …and pre-emphasized + windowed for the LPC, which would otherwise spend
    // its poles on the voice's downward spectral slope.
    let previous = start > 0 ? (samples[start - 1] ?? 0) - mean : 0;
    for (let i = 0; i < size; i++) {
      const current = raw[i] ?? 0;
      shaped[i] = (current - PRE_EMPHASIS * previous) * (window[i] ?? 0);
      previous = current;
    }
    const autocorr = autocorrelation(shaped, LPC_ORDER);
    if ((autocorr[0] ?? 0) === 0) continue;
    const formants = pickFormants(lpcResonances(levinsonDurbin(autocorr, LPC_ORDER), sampleRate));
    if (!formants) continue;

    for (let i = 0; i < size; i++) raw[i] = (raw[i] ?? 0) * (window[i] ?? 0);
    track.push({
      t: (start + size / 2) / sampleRate,
      formants,
      tilt: harmonicTilt(raw, f0, formants, sampleRate),
    });
  }

  if (track.length < MIN_VOICED_FRAMES) return null;
  const formants = medianFormants(track);
  return { formants, spacing: formantSpacing(formants), tilt: medianTilt(track), track };
}

/** Median H1*–H2* (dB) over a run of frames, or null if too few of them have one. */
export function medianTilt(frames: readonly SpectralFrame[]): number | null {
  const tilts = frames.map((frame) => frame.tilt).filter((v): v is number => v !== null);
  return tilts.length >= MIN_VOICED_FRAMES ? median(tilts) : null;
}

/** F0 (Hz) of a voiced frame from its normalized autocorrelation, or null when
 *  the frame is not periodic enough to be voiced. */
function estimatePitch(frame: Float64Array, sampleRate: number): number | null {
  const size = frame.length;
  const minLag = Math.floor(sampleRate / F0_MAX);
  const maxLag = Math.min(Math.ceil(sampleRate / F0_MIN), size - 2);

  // Running sums of squares, so each lag's two segment energies cost nothing.
  const energy = new Float64Array(size + 1);
  for (let i = 0; i < size; i++) energy[i + 1] = (energy[i] ?? 0) + (frame[i] ?? 0) ** 2;
  const total = energy[size] ?? 0;
  if (total === 0) return null;

  const scores = new Float64Array(maxLag + 2);
  let best = 0;
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let sum = 0;
    const span = size - lag;
    for (let i = 0; i < span; i++) sum += (frame[i] ?? 0) * (frame[i + lag] ?? 0);
    const norm = Math.sqrt((energy[span] ?? 0) * (total - (energy[lag] ?? 0)));
    const score = norm > 0 ? sum / norm : 0;
    scores[lag] = score;
    if (lag >= minLag && lag <= maxLag && score > best) best = score;
  }
  if (best < VOICING_THRESHOLD) return null;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const here = scores[lag] ?? 0;
    const before = scores[lag - 1] ?? 0;
    const after = scores[lag + 1] ?? 0;
    if (here < best * OCTAVE_GUARD || here < before || here < after) continue;
    // Parabola through the peak and its neighbours, for sub-sample precision.
    const curve = before - 2 * here + after;
    const offset = curve < 0 ? (0.5 * (before - after)) / curve : 0;
    return sampleRate / (lag + offset);
  }
  return null;
}

function hammingWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (size - 1));
  return w;
}

function autocorrelation(x: Float64Array, order: number): Float64Array {
  const r = new Float64Array(order + 1);
  for (let k = 0; k <= order; k++) {
    let sum = 0;
    for (let n = 0; n < x.length - k; n++) sum += (x[n] ?? 0) * (x[n + k] ?? 0);
    r[k] = sum;
  }
  return r;
}

/** Solve the Toeplitz LPC normal equations. Returns A(z) coefficients, a[0] = 1. */
function levinsonDurbin(r: Float64Array, order: number): Float64Array {
  const a = new Float64Array(order + 1);
  a[0] = 1;
  let error = r[0] ?? 0;

  for (let i = 1; i <= order; i++) {
    let acc = r[i] ?? 0;
    for (let j = 1; j < i; j++) acc += (a[j] ?? 0) * (r[i - j] ?? 0);
    const k = error === 0 ? 0 : -acc / error;

    const prev = a.slice(0, i); // a[0..i-1] before this iteration
    for (let j = 1; j < i; j++) a[j] = (prev[j] ?? 0) + k * (prev[i - j] ?? 0);
    a[i] = k;

    error *= 1 - k * k;
    if (error <= 0) break;
  }
  return a;
}

interface Resonance {
  frequency: number;
  bandwidth: number;
}

/** The resonances of the LPC filter 1/A(z): each complex root of A at radius r
 *  and angle θ is a resonance at θ·fs/2π with bandwidth −ln(r)·fs/π. Roots are
 *  found by Durand–Kerner iteration on all of them at once. */
function lpcResonances(a: Float64Array, sampleRate: number): Resonance[] {
  let degree = a.length - 1;
  while (degree > 0 && (a[degree] ?? 0) === 0) degree--;
  if (degree < 2) return [];

  const re = new Float64Array(degree);
  const im = new Float64Array(degree);
  for (let k = 0; k < degree; k++) {
    const angle = (2 * Math.PI * k) / degree + 0.4;
    re[k] = 0.9 * Math.cos(angle);
    im[k] = 0.9 * Math.sin(angle);
  }

  let moved = Infinity;
  for (let pass = 0; pass < 200 && moved > 1e-10; pass++) {
    moved = 0;
    for (let k = 0; k < degree; k++) {
      const zr = re[k] ?? 0;
      const zi = im[k] ?? 0;
      // p = A evaluated at this root estimate (Horner), q = ∏ (z − other roots).
      let pr = 1;
      let pi = 0;
      for (let j = 1; j <= degree; j++) {
        const next = pr * zr - pi * zi + (a[j] ?? 0);
        pi = pr * zi + pi * zr;
        pr = next;
      }
      let qr = 1;
      let qi = 0;
      for (let j = 0; j < degree; j++) {
        if (j === k) continue;
        const dr = zr - (re[j] ?? 0);
        const di = zi - (im[j] ?? 0);
        const next = qr * dr - qi * di;
        qi = qr * di + qi * dr;
        qr = next;
      }
      const denom = qr * qr + qi * qi;
      if (denom === 0) continue;
      const stepR = (pr * qr + pi * qi) / denom;
      const stepI = (pi * qr - pr * qi) / denom;
      re[k] = zr - stepR;
      im[k] = zi - stepI;
      moved = Math.max(moved, Math.abs(stepR) + Math.abs(stepI));
    }
  }
  if (!(moved < 1e-6)) return [];

  const resonances: Resonance[] = [];
  for (let k = 0; k < degree; k++) {
    const zi = im[k] ?? 0;
    if (zi <= 0) continue; // one of each conjugate pair
    const zr = re[k] ?? 0;
    const frequency = (Math.atan2(zi, zr) * sampleRate) / (2 * Math.PI);
    const bandwidth = (-Math.log(Math.hypot(zr, zi)) * sampleRate) / Math.PI;
    if (bandwidth > 0 && bandwidth <= MAX_BANDWIDTH) resonances.push({ frequency, bandwidth });
  }
  return resonances.sort((x, y) => x.frequency - y.frequency);
}

/** Label the lowest four resonances that fit the formant ranges as F1–F4. */
function pickFormants(resonances: readonly Resonance[]): Formants | null {
  const picked: number[] = [];
  let next = 0;
  for (const [low, high] of FORMANT_RANGES) {
    const floor = Math.max(low, (picked[picked.length - 1] ?? -Infinity) + MIN_FORMANT_GAP);
    while (next < resonances.length && (resonances[next]?.frequency ?? 0) < floor) next++;
    const candidate = resonances[next];
    if (!candidate || candidate.frequency > high) return null;
    picked.push(candidate.frequency);
    next++;
  }
  return picked as Formants;
}

/** H1*–H2* (dB): the first harmonic's level over the second's, after taking out
 *  what F1 and F2 add to each (Iseli & Alwan's correction). Null if the second
 *  harmonic is out of reach. */
function harmonicTilt(
  windowed: Float64Array,
  f0: number,
  formants: Readonly<Formants>,
  sampleRate: number,
): number | null {
  if (2 * f0 * (1 + HARMONIC_SEARCH) >= sampleRate / 2) return null;
  const h1 = harmonicPeak(windowed, f0, sampleRate);
  const h2 = harmonicPeak(windowed, 2 * f0, sampleRate);

  let correction = 0;
  for (let i = 0; i < CORRECTION_BANDWIDTHS.length; i++) {
    const formant = formants[i] ?? 0;
    const bandwidth = CORRECTION_BANDWIDTHS[i] ?? 0;
    correction +=
      formantBoostDb(h1.frequency, formant, bandwidth, sampleRate) -
      formantBoostDb(h2.frequency, formant, bandwidth, sampleRate);
  }
  return h1.db - h2.db - correction;
}

/** The strongest spectral level (dB) close to where a harmonic is expected. */
function harmonicPeak(
  windowed: Float64Array,
  expected: number,
  sampleRate: number,
): { frequency: number; db: number } {
  let frequency = expected;
  let power = -1;
  for (let step = 0; step < HARMONIC_STEPS; step++) {
    const detune = ((2 * step) / (HARMONIC_STEPS - 1) - 1) * HARMONIC_SEARCH;
    const candidate = expected * (1 + detune);
    const here = spectralPower(windowed, candidate, sampleRate);
    if (here > power) {
      power = here;
      frequency = candidate;
    }
  }
  return { frequency, db: 10 * Math.log10(power + 1e-20) };
}

/** |X(f)|² of the frame at one frequency (a single DTFT bin). */
function spectralPower(x: Float64Array, frequency: number, sampleRate: number): number {
  const w = (2 * Math.PI * frequency) / sampleRate;
  const stepR = Math.cos(w);
  const stepI = Math.sin(w);
  let phaseR = 1;
  let phaseI = 0;
  let re = 0;
  let im = 0;
  for (let n = 0; n < x.length; n++) {
    const v = x[n] ?? 0;
    re += v * phaseR;
    im -= v * phaseI;
    const next = phaseR * stepR - phaseI * stepI;
    phaseI = phaseR * stepI + phaseI * stepR;
    phaseR = next;
  }
  return re * re + im * im;
}

/** Gain (dB, relative to DC) that a formant resonator adds at `frequency`. */
function formantBoostDb(
  frequency: number,
  formant: number,
  bandwidth: number,
  sampleRate: number,
): number {
  const r = Math.exp((-Math.PI * bandwidth) / sampleRate);
  const w = (2 * Math.PI * frequency) / sampleRate;
  const wf = (2 * Math.PI * formant) / sampleRate;
  const numerator = (1 - 2 * r * Math.cos(wf) + r * r) ** 2;
  const denominator =
    (1 - 2 * r * Math.cos(w + wf) + r * r) * (1 - 2 * r * Math.cos(w - wf) + r * r);
  return 10 * Math.log10(numerator / denominator);
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  return sorted[mid] ?? 0;
}
