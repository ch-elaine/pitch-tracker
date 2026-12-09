# Pitch Tracker

A **fully client-side, static** web app for **pitch and volume detection**. Record
your voice in the browser and watch live pitch and volume graphs evaluate in real
time. When the recording stops, the app analyzes how **Male / Androgynous /
Female** the voice sounds and shows it on a spectrum gauge. Recordings are stored
locally in your browser and can be downloaded as **MP3**.

No backend, no accounts, no uploads — everything runs in your browser and can be
hosted for free on **GitHub Pages**.

## Features

- 🎙️ **In-browser recording** via `getUserMedia` + `MediaRecorder`.
- 🎚️ **Live tracking** — open the mic and watch pitch and volume without recording
  or saving anything.
- 📈 **Live pitch graph** (fundamental frequency) on a plain Hz axis, drawn over the
  typical masculine / androgynous / feminine pitch ranges.
- 🔊 **Live volume meter + graph** (RMS / dBFS) with clipping warning.
- 🚻 **Voice character analysis** after recording — a timeline showing which parts of
  the take sound more masculine or more feminine, how the voiced time divides
  between the three zones, and an overall result from three cues: pitch,
  resonance (vocal-tract length, from formants F1–F4) and vocal weight. See
  [Voice-character model](#voice-character-model).
- 🔇 **Noise reduction** in four levels (Off / Low / Medium / High): a rumble filter,
  an adaptive noise gate, and the browser's own microphone noise suppression.
- 📤 **Upload an audio file** (MP3, WAV, M4A, OGG, WebM, … up to 10 minutes) to get
  the same analysis as a recorded take. The file never leaves the browser.
- 💾 **Local storage** of recordings in IndexedDB (survive page reloads).
- ⬇️ **MP3 download** — recordings exported client-side with lamejs, with the
  recording time written into the file's metadata (ID3) as well as its name.
- 🕒 Recordings named by date and time, like **`9-23-2026, 11.36.23 AM`**;
  uploads keep their file name. Every entry shows when it was created under its
  name — the recording time (from an upload's metadata, where it has one) or
  else the upload time.
- 📱 **Responsive** for mobile and desktop.
- 🌐 **Fully static** — deployable to GitHub Pages, no server.
- 🐳 **Docker image** — the built site behind nginx, plus a containerized dev server.
- 📲 **Installable PWA** — works fully offline (service worker precaches the app)
  and can be installed to the home screen / desktop.

> The gender analysis is a perceptual **acoustic heuristic** (pitch, resonance and
> vocal weight on a feminine–masculine spectrum). It is **not** a measure of a
> person's gender identity.

## Tech stack

- **Vite** + **TypeScript** (strict), no UI framework.
- **TailwindCSS** + **DaisyUI** (component-first UI).
- **Web Audio API** / `MediaRecorder` / `getUserMedia` for audio.
- **pitchy** (pitch), **@breezystack/lamejs** (MP3), **IndexedDB** (storage).

## Getting started

```bash
npm install
npm run dev       # local dev (localhost is a secure context, mic works)
npm run build     # emits static files to dist/
npm run preview   # serve the built dist/ to verify before deploy
```

Microphone access requires a **secure context** (HTTPS or `localhost`). GitHub
Pages serves over HTTPS, so production works out of the box.

## Docker

No Node needed on the host — the image builds the app and serves it with nginx.

```bash
docker compose up --build      # production build -> http://localhost:8080
PORT=3000 docker compose up    # same, on another host port
```

To work on the code with hot reload, run the Vite dev server in a container
instead (your working tree is mounted into it):

```bash
docker compose --profile dev up dev                 # -> http://localhost:5173
docker compose --profile dev up --build -V dev      # after changing dependencies
```

Without Compose: `docker build -t pitch-tracker .` then
`docker run --rm -p 8080:8080 pitch-tracker`.

The container speaks plain HTTP. That is fine on `localhost`, but browsers only
allow the microphone on a secure origin — to use the app from another device,
put the container behind a reverse proxy that terminates HTTPS (Caddy, Traefik,
nginx, …). The nginx config lives in [`docker/nginx.conf`](docker/nginx.conf).

## Project structure

See [`.claude/skills/`](.claude/skills/) for the design playbook that guides
implementation:

| Skill | Purpose |
|-------|---------|
| `project-architecture` | Tech stack, folder layout, SOLID/clean-code conventions |
| `audio-capture` | getUserMedia, Web Audio graph, MediaRecorder, lifecycle |
| `pitch-detection` | F0 estimation + live pitch graph |
| `volume-detection` | RMS/dBFS metering + live volume graph |
| `voice-gender-analysis` | Post-recording Male/Androgynous/Female scoring + gauge |
| `audio-storage-mp3` | IndexedDB persistence + MP3 export + download |
| `ui-daisyui-responsive` | Tailwind/DaisyUI setup, components, responsive/a11y |
| `github-pages-deploy` | Static build + GitHub Pages deployment |

## Voice-character model

The result is a score from −1 (masculine-typical) through 0 (androgynous) to +1
(feminine-typical). Each cue is scored on its own and the result is their
weighted average; a cue that could not be measured hands its share to the
others. Everything lives in [`src/audio/genderModel.ts`](src/audio/genderModel.ts).

| Cue | What is measured | Neutral at | Weight |
|-----|------------------|------------|--------|
| Pitch | Median fundamental frequency of the voiced frames | 165 Hz | 0.50 |
| Resonance | Spacing of formants F1–F4 on voiced frames, which gives the length of the vocal tract | 1080 Hz apart (16.2 cm) | 0.45 |
| Vocal weight | H1\*–H2\*: how far the first harmonic stands above the second, with the formants' boost removed | 4 dB | 0.05 |

Resonance and vocal weight are measured on the saved audio, so a **Live**
session, which keeps none, is scored on pitch alone.

### How the numbers were set

`npm run evaluate:voice -- labels.csv` runs the app's own analysis over a set of
labelled recordings (see the header of
[`scripts/evaluate-voice.mjs`](scripts/evaluate-voice.mjs) for the CSV format; it
needs `ffmpeg`). It reports how well each cue separates the two groups, how the
model as it stands scores the set, and which centres, spreads and weights the
set suggests.

The current constants come from 480 clips of 20–50 s by 80 speakers (40 labelled
male, 40 female) cut from the `dev-clean` and `test-clean` parts of
[LibriSpeech](https://www.openslr.org/12) — read English audiobooks. For each
speaker, consecutive utterances (in file-name order) were joined until a clip
reached 20 s, and the first six such clips kept. The audio is not part of this
repository.

| On that set | Masculine | Feminine | AUC |
|-------------|-----------|----------|-----|
| Pitch | 126 ± 27 Hz | 198 ± 23 Hz | 0.962 |
| Resonance (formant spacing) | 1016 ± 42 Hz (17.2 cm) | 1136 ± 42 Hz (15.4 cm) | 0.980 |
| Vocal weight | 2.8 ± 3.3 dB | 5.4 ± 3.7 dB | 0.720 |

| Model | Right side of neutral | AUC | Named Male / Female as labelled | Named Androgynous | Named the opposite |
|-------|-----------------------|-----|---------------------------------|-------------------|--------------------|
| Before: pitch + F1/F2 | 92.9% | 0.970 | 76.9% | 20.4% | 2.7% |
| Now: pitch + resonance + weight | 96.5% | 0.989 | 87.7% | 11.0% | 1.3% |

What that does and does not show:

- Nearly all of the gain is resonance. With weights refitted on four fifths of
  the speakers and tested on the rest, pitch + resonance scored 95.4% (AUC
  0.988) and adding vocal weight 95.0% (AUC 0.987) — no measurable difference,
  which is why weight carries only 5%.
- A fourth cue, how wide a pitch range the speech covers, was measured and left
  out: on this set it did not separate the groups in any form tried (AUC 0.43
  for the 10th–90th percentile range in semitones).
- The labels are speaker sex in read speech from one corpus. They can place the
  line between typically masculine and typically feminine voices; they say
  nothing about how wide the androgynous band should be, which remains a design
  choice (a score within ±0.33).

## Deployment

Build with Vite and publish `dist/` to GitHub Pages (a ready-to-use Actions
workflow is described in the `github-pages-deploy` skill). Set Vite's `base` to
`/<repo-name>/` for project pages.

## License

Released under the [MIT License](LICENSE).

## Changelog

All notable changes are documented here. Format based on
[Keep a Changelog](https://keepachangelog.com/); dates are `YYYY-MM-DD`.

### [Unreleased]

#### Added
- **2026-12-09** — `npm run evaluate:voice` (`scripts/evaluate-voice.mjs`): scores
  a folder of labelled recordings with the app's own analysis and proposes model
  constants from them.
- **2026-12-08** — Upload. An **Upload** button on the recordings card takes an
  audio file from the device, runs it through the same offline pipeline as
  Preview, stores it alongside the recordings (`source: 'uploaded'`), and loads
  its analysis into the page. Uploads are listed under their file name. Every
  entry in the list now shows its creation time beneath the name: "Recorded …"
  for takes made here and for uploads whose metadata says when the audio was
  recorded (`recordedAt`), "Uploaded …" for uploads that carry no such time.
  Files the browser can't decode are refused with a message,
  as are files over 10 minutes (the whole clip is decoded to raw samples in
  memory, so the length is checked from the header first).
- **2026-12-08** — Recording time in MP3 metadata. Exports now start with an
  ID3v2.4 tag carrying the title and the recording time (`TDRC`, in UTC), so the
  time survives the file being renamed. `audioMetadata.ts` writes the tag and
  reads the time back on upload — from ID3 `TDRC`, or from an MP4/M4A
  container's creation time (where phone voice-memo apps put it). An uploaded
  file exports under its own name (`memo.m4a` → `memo.mp3`) and keeps the time
  its metadata gave, if any.
- **2026-12-08** — Live tracking. A **Live** button beside Record opens the
  microphone and runs the same analysis loop — graphs, readouts, noise
  reduction — with no `MediaRecorder`, so nothing is captured or stored
  (`AudioCapture.start(noise, record = false)`, new `monitoring` app phase).
  Stopping releases the mic, fits the session to the graphs, and shows the
  voice-character card from pitch alone (formants need a decoded recording).
  Record and Live are mutually exclusive while either is running.
- **2026-12-08** — Docker. A multi-stage `Dockerfile` builds the app with Node and
  ships it on unprivileged nginx (port 8080, hashed assets cached long-term, the
  page and service worker always revalidated). `compose.yaml` runs it with
  `docker compose up --build`, and a `dev` profile runs the Vite dev server with
  hot reload in a container, so Node is not needed on the host.
- **2026-12-08** — Voice character over time. The result card's slider is replaced
  by a timeline (`VoiceTimeline`): the same pitch + formant model is run over a
  sliding ~1 s window (`voiceTimeline.ts`), so the graph shows which parts of the
  take sound more masculine (below the midline) or more feminine (above it),
  with the whole-recording result as a dashed reference line. A segmented bar
  underneath shows the share of voiced time spent in each zone.
  `FormantAnalyzer` now returns its per-frame track for this.
- **2026-12-08** — Noise reduction, selectable as Off / Low / Medium / High and
  remembered between visits. *Low* adds a 70 Hz high-pass on the analysis path
  and an adaptive noise gate (`NoiseGate`) that learns the room's background
  level and skips pitch-tracking for frames that don't rise above it — the saved
  audio is untouched. *Medium* also enables the browser's microphone noise
  suppression (which does clean the recording). *High* widens the gate's margin
  for noisy rooms. The gate's threshold is drawn on the volume graph, the level
  is stored with each recording so previews re-run the same pipeline, and the
  gate never closes on the loudest material it has heard, so a held note is not
  mistaken for a hum.

#### Changed
- **2026-12-09** — Voice-character model rebuilt around three cues. Resonance is
  now vocal-tract length from the spacing of formants F1–F4 (LPC roots instead
  of envelope peaks, voiced frames only) rather than raw F1/F2, which mostly
  followed the vowels being spoken; vocal weight (H1\*–H2\*) is new. Centres and
  weights were set on labelled speech — pitch 0.50, resonance 0.45, weight 0.05 —
  and the neutral pitch moved from 170 Hz to 165 Hz, which also shifts the shaded
  ranges on the pitch graph by 5 Hz. On the evaluation set the share of clips
  named Male / Female as labelled went from 76.9% to 87.7% (see
  [Voice-character model](#voice-character-model)). "How this was calculated"
  shows the new cues: vocal-tract length and vocal weight on the masculine→feminine
  scale, the measured F1–F4, and a score row per cue. `FormantAnalyzer` is
  replaced by `SpectralAnalyzer` (decoding) + `spectralFeatures.ts` (pure DSP).
  Badges on recordings saved before this change keep the old model's label;
  Preview shows the new one.
- **2026-12-09** — Date format. Recording names, the "Recorded …" / "Uploaded …"
  line under each entry and MP3 download names now read `9-23-2026, 11.36.23 AM`
  (month-day-year, 12-hour clock) instead of `23.09.2026-11:36:23`. Takes already
  stored under the old format are shown, and downloaded, in the new one.
- **2026-12-08** — Pitch graph redesign. Linear Hz axis with round gridlines
  (50, 100, 150 … 350) instead of the log scale's octave values (65, 131, 262 …);
  the axis stretches in round steps when the voice goes above 350 Hz. The typical
  masculine / androgynous / feminine pitch ranges are shaded behind the line and
  named beside the plot. Both live graphs are now time-based: a clock axis along
  the bottom, a 10 s scrolling window while recording, and the whole take fitted
  to the width once it stops — all three graphs share one frame (`TimePlot`), so
  their time axes line up down the page.
- **2026-12-08** — Calmer Pitch readout. The number now shows the median of the
  last ~0.7 s of voiced frames, refreshed about three times a second (was the
  instantaneous value at 10 Hz), holds — dimmed — through short pauses instead
  of blanking, and shows the take's median once recording stops. The three stat
  boxes have fixed, equal widths so they no longer shift as digits change.
- **2026-12-08** — Voice-character colors are now blue ↔ gray ↔ pink everywhere
  (timeline, pitch-range bands, pitch histogram, formant bars). The previous blue
  and teal for the two ends were too alike to tell apart reliably.

#### Removed
- **2026-12-08** — The PayPal donation links (navbar "Support" button, footer
  link, and the readme's license section).

#### Fixed
- **2026-12-09** — The graphs under "How this was calculated" kept the previous
  theme's colors (dark text on a dark panel) when the theme was switched while a
  result was showing.
- **2026-12-08** — The pulsing "recording" dot next to the status line was visible
  while idle (its `hidden` class was overridden by a second display utility).

#### Added
- **2026-06-07** — Progressive Web App. Added `vite-plugin-pwa` (Workbox
  `generateSW`, `autoUpdate`) with a web app manifest and a service worker that
  precaches the build output, so the app is installable and works fully offline.
  Generated an icon set (192/512/maskable + apple-touch) via a zero-dependency
  Node PNG generator (`npm run icons`) — the icon is the transgender pride flag
  with indigo "pitch bars" — plus a matching `favicon.svg`. Manifest scope,
  start_url, and the SW registration all honor the GitHub Pages base path.
- **2026-06-07** — Reading prompt. A large editable textarea pre-filled with the
  Rainbow Passage (first paragraph) to read aloud while recording; edits persist
  to localStorage and a "Reset to default" button restores the passage.
- **2026-06-07** — Preview saved recordings. Each recording in the list gained a
  "Preview" button that re-analyzes the stored clip and loads it back into the
  whole page — pitch graph, volume graph, voice-character gauge, the transparency
  panel, and the summary readouts. Rather than persisting per-frame data, an
  `OfflineAnalyzer` decodes the blob and re-runs the same pitch/volume/gender
  pipeline frame-by-frame (the audio file stays the source of truth, storage
  stays lean). The pitch/volume graphs gained a fit-to-width `loadSeries()` mode
  so a full clip is shown scaled to the canvas instead of the live scrolling
  window.
- **2026-06-07** — Voice-analysis transparency panel. The result card gained a
  "How this was calculated" section (`GenderDetails`) with three graphs showing
  the actual inputs to the estimate: (1) a pitch-distribution histogram of every
  voiced frame, colored by the male/androgynous/female bands with the median
  marked; (2) the measured F1/F2 plotted against the masculine→feminine
  reference ranges; (3) a score breakdown showing the F0 sub-score, formant
  sub-score, their weights, and the blended result on one −1…+1 axis. All
  scoring constants/functions were extracted to `genderModel.ts` as a single
  source of truth so the graphs and the math can't diverge. `ResponsiveCanvas`
  now redraws on resize (so the canvases render correctly when the collapsed
  panel is expanded).
- **2026-06-07** — Interactive graphs. Both the pitch and volume graphs now draw
  Y-axis tick labels (Hz/note for pitch, dBFS for volume) and show a hover
  crosshair + tooltip reading the exact value at the cursor (reusable
  `GraphPointer`/`HoverTooltip` helpers).
- **2026-06-07** — Advanced (Tier 2) voice-character analysis. New
  `FormantAnalyzer` estimates F1/F2 via LPC (decode → resample to 11 kHz →
  pre-emphasis → Hamming framing → autocorrelation → Levinson-Durbin → spectral-
  envelope peak-picking, median across voiced frames). `GenderAnalyzer` blends
  the formant score with the F0 score (0.6 F0 / 0.4 formant) and factors cue
  agreement into confidence; the result card now reports F1/F2 and which method
  was used. Falls back to F0-only when formants can't be extracted.

#### Changed
- **2026-06-07** — Reading prompt textarea is taller and auto-grows to fit its
  content, so the full Rainbow Passage is visible without an inner scrollbar.
- **2026-06-07** — Stabilized the live readouts. Added `PitchStabilizer` (median
  over a short rolling window + a ~200ms "hold" that bridges natural breaths/
  pauses so the pitch no longer blanks mid-speech), and throttled the numeric
  Time/Pitch/Volume readouts to ~10 Hz so the digits stay readable while the
  graphs keep rendering every frame. Gender analysis still consumes the raw
  pitch stream so held values don't bias its median.

#### Fixed
- **2026-06-07** — Recording crash (`this.canvas is undefined`). The graphs'
  `ResponsiveCanvas` was invoking its `onResize` redraw hook during its own
  constructor — before the owning graph had finished assigning its `canvas`
  field. The initial sizing no longer fires `onResize`; only later
  `ResizeObserver`-driven resizes do (which run after construction completes).
- **2026-06-07** — iOS home-screen icon. The `apple-touch-icon` is now generated
  as a flattened, opaque RGB PNG (no alpha channel) at 180×180 with an explicit
  `sizes`, so iOS renders it correctly (Android, which uses the manifest icons,
  was already fine). Note: if you previously added the app to your iOS home
  screen, remove and re-add it to pick up the new icon.
- **2026-06-07** — Clipped graph axis labels. The lowest (and highest) Y-axis
  labels on the pitch/volume graphs were drawn at the canvas edge and got cut
  off; the plot area is now inset with small top/bottom padding so every gridline
  label is fully visible.
- **2026-06-07** — Recording playback seek bar. `MediaRecorder` WebM/Opus blobs
  ship with no duration in their header, breaking the native `<audio>` progress
  bar. The real duration is now written into the WebM header at capture time
  (`fix-webm-duration`), so the seek bar is correct everywhere. This replaces the
  earlier client-side seek-to-end workaround, which made the bar flash to full
  when playback began (the forced seek couldn't resolve until media data loaded).

#### Added
- **2026-06-07** — Recording & analysis functionality (the full audio pipeline).
  - `AudioCapture`: `getUserMedia` (echo-cancel/noise-suppress/AGC disabled for
    accurate measurement) + Web Audio `AnalyserNode` + `MediaRecorder` with
    container feature-detection, plus strict lifecycle cleanup and typed
    `CaptureError`s (denied / no-device / busy / insecure).
  - `PitchDetector` (McLeod Pitch Method via `pitchy`, clarity-gated, voice-band
    clamped), `VolumeMeter` (RMS→dBFS, smoothing, clipping detection), and
    `GenderAnalyzer` (median-F0 → continuous masculine↔feminine score + label +
    confidence).
  - Live, theme-aware canvas graphs: `PitchGraph` (log-frequency, gapped on
    unvoiced frames, octave gridlines) and `VolumeGraph` (dBFS area), both DPR-
    aware via `ResponsiveCanvas`; single rAF loop in `RecorderController`.
  - `IndexedDbRecordingStore` (Blob persistence via `idb`) and `Mp3Encoder`
    (decode → PCM → `@breezystack/lamejs`) with client-side download named
    `dd.mm.yyyy-hh:mm:ss.mp3`.
  - `RecordingsList` view (inline playback, MP3 download with spinner, delete),
    `GenderGauge` result card, and an `AppState` lifecycle machine wiring it all
    through `RecorderController` (dependency-injected in `main.ts`).
- **2026-06-07** — UI shell, build tooling & deployment.
  - Vite + TypeScript (strict) project scaffold with TailwindCSS 4 + DaisyUI 5
    (CSS-based config, light/dark themes).
  - Responsive (mobile/desktop) UI shell built from DaisyUI components: navbar
    with dark-mode `theme-controller`, recorder panel with record button + live
    `stat` readouts (time/pitch/volume), pitch & volume graph cards (canvas
    placeholders), volume `radial-progress` meter, voice-character spectrum card
    with disclaimer, and a sticky recordings list with empty state.
  - View modules following the architecture skill (`RecorderView`, theme, alerts,
    DOM/time helpers incl. the `dd.mm.yyyy-hh:mm:ss` name formatter).
  - GitHub Actions workflow (`.github/workflows/deploy.yml`) building to `dist/`
    and publishing via the Pages artifact flow; `vite.config.ts` switches the
    `base` path to `/<repo>/` under CI.
- **2026-06-07** — Project design & skills scaffolding. Added eight SKILL playbooks
  under `.claude/skills/` (architecture, audio capture, pitch detection, volume
  detection, voice gender analysis, audio storage + MP3 export, DaisyUI/responsive
  UI, GitHub Pages deploy) and this README describing the project, stack, and
  requirements.

#### Planned
- Move MP3 encoding (and the spectral analysis) to a Web Worker for long recordings.
- Storage-usage display (`navigator.storage.estimate()`).
