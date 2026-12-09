---
name: voice-gender-analysis
description: Post-recording analysis that scores how Male / Androgynous / Female a voice sounds from pitch, resonance (vocal-tract length from formants) and vocal weight, and renders the result card. Read before changing GenderAnalyzer, genderModel, spectralFeatures or GenderGauge. Heuristic only — includes required framing/disclaimer.
---

# Voice Gender Analysis

After recording stops, score the voice on a continuous **Male ↔ Androgynous ↔
Female** spectrum and render it. This is a **perceptual acoustic heuristic**, not
a determination of a person's gender or identity — see "Framing" below; it must
be presented that way in the UI.

## Inputs

Run on the **whole recording**, not single frames. Three cues, each from its own
measurement:

1. **Pitch** — every voiced F0 from the live loop (see [[pitch-detection]] /
   [[audio-capture]]'s `genderAnalyzer.collect(hz, t)`), summarized by its
   **median** (robust to octave-error outliers).
2. **Resonance** — the length of the vocal tract, from the **spacing of formants
   F1–F4**. A single formant mostly says which vowel was spoken; the spacing
   between them (c / 2L for a uniform tube) says how long the tract is.
3. **Vocal weight** — **H1\*–H2\***: the level of the first harmonic over the
   second, with the boost F1 and F2 give each removed. Light, breathy voices put
   more energy in the fundamental.

Resonance and weight come from `src/audio/spectralFeatures.ts`, which is pure DSP
on PCM (`SpectralAnalyzer` is the browser wrapper that decodes the blob and
resamples it to 11 025 Hz). Per frame, **voiced frames only**:

```
energy gate → autocorrelation voicing + F0 → pre-emphasis → Hamming →
autocorrelation → Levinson-Durbin LPC (order 12) → polynomial roots → F1–F4;
harmonic levels at F0 and 2·F0 → H1*–H2*
```

The clip's formants are the **median of each formant across frames**; the spacing
is then the least-squares fit of a uniform tube to those four medians, and the
tract length is `35000 / (2 · spacing)` cm. Medians first, spacing second: that
averages over the vowels spoken.

A **Live** session keeps no audio, so it is scored on pitch alone.

## Scoring model (`src/audio/genderModel.ts`)

Each cue is scored on its own, `tanh((value − center) / spread)`, giving −1
(masculine-typical) … +1 (feminine-typical). The result is the **weighted average
of the cues that could be measured** — a missing cue hands its share to the
others. No cue can carry the result further than its weight, so a voice whose
cues disagree lands in between.

| Cue | Measurement | Center | Spread | Weight |
|-----|-------------|--------|--------|--------|
| `pitch` | median F0 (Hz) | 165 | 35 | 0.50 |
| `resonance` | formant spacing (Hz); 1080 Hz ≈ 16.2 cm | 1080 | 60 | 0.45 |
| `weight` | H1\*–H2\* (dB) | 4 | 3.5 | 0.05 |

Map score → label: `score < -0.33` Male, `|score| <= 0.33` Androgynous,
`score > 0.33` Female. Also expose the raw continuous score for the timeline.
With these constants pitch alone reads androgynous between about 153 and 177 Hz
(`f0BandThresholds()`, which the pitch graphs shade from).

**Do not hand-tune these numbers.** They were set with
`npm run evaluate:voice -- labels.csv` (`scripts/evaluate-voice.mjs`), which runs
this same analysis over labelled recordings and reports each cue's separation,
the model's accuracy, and the constants the set suggests; the readme's
"Voice-character model" section records the set used and the results. Change a
measurement or add a cue → re-run it, and only keep what holds up on held-out
speakers. (Pitch range was tried as a fourth cue and dropped: it did not
separate the groups.)

## Output shape

```ts
interface GenderResult {
  score: number;                 // -1 (male-typ) .. +1 (female-typ)
  label: 'Male' | 'Androgynous' | 'Female';
  confidence: number;            // 0..1
  medianF0: number;
  resonance?: { formants: [number, number, number, number]; spacing: number; tractCm: number };
  tilt?: number;                 // H1*–H2*, dB
  breakdown?: { f0Samples: number[]; cueScores: CueValues; timeline: VoiceTimelinePoint[] };
}
```

Confidence combines how much voiced speech there was, how much of the model's
weight the measured cues cover (pitch alone covers half), and how well the cues
agree. Show it in the UI.

Only `GenderSummary` (score, label, confidence, medianF0) is stored with a
recording; everything else is measured again from the audio on Preview.

## Rendering (`src/ui/graphs/GenderGauge.ts`)

Visualize the **continuous spectrum over time**, not just a label:

- `VoiceTimeline` (canvas): the score from `voiceTimeline.ts` — the same model run
  over a sliding ~1 s window — plotted against the recording's clock. Above the
  neutral midline is feminine-leaning, below is masculine-leaning; the area
  between line and midline is filled in that side's color. The whole-recording
  `score` is a dashed reference line. The timeline lives in
  `GenderResult.breakdown` and is recomputed for previews, never persisted.
- A segmented bar with the share of voiced time in each zone (`voiceShares()`).
- Show `medianF0`, label, and confidence in a DaisyUI `stat` block, and one line
  saying which cues the result rests on.
- `GenderDetails` ("How this was calculated"): the pitch histogram, resonance and
  weight placed on the masculine→feminine scale (centred where the model reads
  neutral) with the measured F1–F4 spelled out, and one score row per cue with
  its share of the blend.
- Colors come from the `--voice-masculine` / `--voice-neutral` /
  `--voice-feminine` custom properties in `style.css`: two opposite hues with a
  **neutral gray midpoint** (never a third hue for "androgynous"). Use them for
  every voice-character visual so a color means the same thing everywhere.

## Framing (required in UI copy)

Display a short disclaimer near the gauge, e.g.:

> "This estimates acoustic vocal characteristics (pitch, resonance, vocal
> weight) on a feminine–masculine spectrum. It is not a measure of gender
> identity."

Keep wording neutral and respectful. Do not phrase results as detecting a
person's gender; phrase as how the *voice sounds* acoustically.
