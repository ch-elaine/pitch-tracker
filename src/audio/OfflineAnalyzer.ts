/** Re-derives the pitch/volume time series and the voice-character result from a
 *  saved recording, by decoding the blob and running the same detectors offline
 *  (frame-by-frame over the PCM instead of the live AnalyserNode). This is how
 *  "Preview" reconstructs the whole page without us having to persist per-frame
 *  data — the audio file is the source of truth.
 *
 *  The pipeline mirrors the live loop step for step — same frame rate, same
 *  rumble filter, same noise gate — so a preview shows what recording showed. */

import type { GenderResult } from '../lib/types';
import { PitchDetector } from './PitchDetector';
import { PitchStabilizer } from './PitchStabilizer';
import { VolumeMeter } from './VolumeMeter';
import { GenderAnalyzer } from './GenderAnalyzer';
import { NoiseGate } from './NoiseGate';
import { createRumbleFilter, type NoiseProfile } from './noiseReduction';
import type { FormantAnalyzer } from './FormantAnalyzer';

export interface PreviewData {
  /** Timestamp (s) of each frame; the series below are parallel to it. */
  times: number[];
  pitch: (number | null)[];
  volume: number[];
  /** Noise-gate threshold (dBFS) per frame; null while off or still learning. */
  gate: (number | null)[];
  durationS: number;
  gender: GenderResult | null;
  /** Representative loudness (median dBFS) for the summary readout. */
  medianDb: number;
}

const SAMPLE_RATE = 48000;
const FFT_SIZE = 2048;
/** 60 frames per second of audio — the cadence of the live rAF loop, which the
 *  stabilizer's and gate's time constants are tuned for. */
const HOP = SAMPLE_RATE / 60;
/** Frames analyzed between yields to the event loop, so a long clip doesn't
 *  freeze the page (and the Preview button's spinner) while it is processed. */
const FRAMES_PER_SLICE = 600;

export class OfflineAnalyzer {
  constructor(private readonly formant: FormantAnalyzer) {}

  /** @param noise the profile the take was recorded with (see noiseReduction.ts). */
  async analyze(blob: Blob, noise: NoiseProfile): Promise<PreviewData> {
    const decoded = await decodeMono(blob);
    const durationS = decoded.length / SAMPLE_RATE;
    const mono =
      noise.rumbleCutoffHz === null ? decoded : await rumbleFilter(decoded, noise.rumbleCutoffHz);

    const detector = new PitchDetector(FFT_SIZE);
    const stabilizer = new PitchStabilizer();
    const meter = new VolumeMeter();
    const gender = new GenderAnalyzer();
    const gate = noise.gateMarginDb === null ? null : new NoiseGate(noise.gateMarginDb);

    const times: number[] = [];
    const pitch: (number | null)[] = [];
    const volume: number[] = [];
    const gateSeries: (number | null)[] = [];
    const frame = new Float32Array(FFT_SIZE);

    for (let start = 0; start + FFT_SIZE <= mono.length; start += HOP) {
      frame.set(mono.subarray(start, start + FFT_SIZE));
      // Stamp the frame at its end, as the live loop does (an AnalyserNode frame
      // is the audio that just finished playing).
      const t = (start + FFT_SIZE) / SAMPLE_RATE;

      const level = meter.measure(frame);
      const open = gate ? gate.process(level.instantDb, t * 1000) : true;
      const raw = open ? detector.detect(frame, SAMPLE_RATE) : null;

      times.push(t);
      pitch.push(stabilizer.push(raw));
      volume.push(level.db);
      gateSeries.push(gate?.thresholdDb ?? null);
      gender.collect(raw, t);

      if (times.length % FRAMES_PER_SLICE === 0) await yieldToEventLoop();
    }

    let formants = null;
    try {
      formants = await this.formant.analyze(blob);
    } catch {
      formants = null;
    }

    return {
      times,
      pitch,
      volume,
      gate: gateSeries,
      durationS,
      gender: gender.analyze(formants, durationS),
      medianDb: median(volume),
    };
  }
}

async function decodeMono(blob: Blob): Promise<Float32Array<ArrayBuffer>> {
  const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
  const length = buffer.length;
  const mono = new Float32Array(length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) {
      mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / buffer.numberOfChannels;
    }
  }
  return mono;
}

/** Runs the samples through the same high-pass the live analysis path uses. */
async function rumbleFilter(
  samples: Float32Array<ArrayBuffer>,
  cutoffHz: number,
): Promise<Float32Array> {
  if (samples.length === 0) return samples;
  const ctx = new OfflineAudioContext(1, samples.length, SAMPLE_RATE);
  const buffer = ctx.createBuffer(1, samples.length, SAMPLE_RATE);
  buffer.copyToChannel(samples, 0);

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const filter = createRumbleFilter(ctx, cutoffHz);
  source.connect(filter.input);
  filter.output.connect(ctx.destination);
  source.start();

  return (await ctx.startRendering()).getChannelData(0);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function median(values: number[]): number {
  if (values.length === 0) return -Infinity;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  return sorted[mid] ?? 0;
}
