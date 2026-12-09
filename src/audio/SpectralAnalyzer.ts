/** Measures a recorded clip's resonance (formants → vocal-tract length) and
 *  vocal weight (harmonic tilt). This is the browser half: it decodes the clip
 *  and resamples it to the analysis rate; the measuring itself is the pure DSP
 *  in spectralFeatures.ts. Returns null when the clip is too short or quiet. */

import { SPECTRUM, analyzeSpectrum, type SpectralAnalysis } from './spectralFeatures';

export class SpectralAnalyzer {
  async analyze(blob: Blob): Promise<SpectralAnalysis | null> {
    const { samples, sampleRate } = await decodeMono(blob);
    return analyzeSpectrum(samples, sampleRate, yieldToEventLoop);
  }
}

/** Decode + resample to the analysis rate, downmixed to mono. */
async function decodeMono(blob: Blob): Promise<{ samples: Float32Array; sampleRate: number }> {
  // decodeAudioData resamples to the context's sample-rate, so this also resamples.
  const ctx = new OfflineAudioContext(1, 1, SPECTRUM.sampleRate);
  const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
  const length = buffer.length;
  const mono = new Float32Array(length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) {
      mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / buffer.numberOfChannels;
    }
  }
  return { samples: mono, sampleRate: buffer.sampleRate };
}

/** Lets the page repaint (and the spinner spin) during a long clip. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
