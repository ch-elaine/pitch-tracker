/** Composition root: constructs concrete implementations and wires them into the
 *  controller. This is the only place that knows about concrete classes — every
 *  module otherwise depends on the interfaces in lib/types.ts. */

import './style.css';

import { initThemeToggle } from './ui/theme';
import { initReadingPrompt } from './ui/ReadingPrompt';
import { showAlert } from './ui/alerts';
import { byId } from './lib/dom';

import { AppState } from './app/AppState';
import { RecorderController } from './app/RecorderController';

import { AudioCapture } from './audio/AudioCapture';
import { PitchDetector } from './audio/PitchDetector';
import { PitchStabilizer } from './audio/PitchStabilizer';
import { PitchReadout } from './audio/PitchReadout';
import { VolumeMeter } from './audio/VolumeMeter';
import { GenderAnalyzer } from './audio/GenderAnalyzer';
import { SpectralAnalyzer } from './audio/SpectralAnalyzer';
import { OfflineAnalyzer } from './audio/OfflineAnalyzer';
import { encodeToMp3 } from './audio/Mp3Encoder';
import { probeDurationS, readRecordedAt } from './audio/audioMetadata';
import { IndexedDbRecordingStore } from './storage/RecordingStore';

import { RecorderView } from './ui/RecorderView';
import { NoiseControl } from './ui/NoiseControl';
import { RecordingsList } from './ui/RecordingsList';
import { Palette } from './ui/graphs/palette';
import { PitchGraph } from './ui/graphs/PitchGraph';
import { VolumeGraph } from './ui/graphs/VolumeGraph';
import { GenderGauge } from './ui/graphs/GenderGauge';
import { GenderDetails } from './ui/graphs/GenderDetails';

function bootstrap(): void {
  initThemeToggle();
  initReadingPrompt();

  const palette = new Palette();
  const capture = new AudioCapture();
  const view = new RecorderView();
  const spectral = new SpectralAnalyzer();

  // `list` and `controller` reference each other; the handlers defer to the
  // controller, which is constructed immediately after. Explicit annotations
  // break the type-inference cycle.
  const list: RecordingsList = new RecordingsList({
    onPreview: (id) => controller.preview(id),
    onDownload: (id) => controller.download(id),
    onDelete: (id) => controller.remove(id),
    onUpload: (file) => controller.upload(file),
  });

  const controller: RecorderController = new RecorderController({
    capture,
    pitch: new PitchDetector(capture.fftSize),
    stabilizer: new PitchStabilizer(),
    readout: new PitchReadout(),
    volume: new VolumeMeter(),
    gender: new GenderAnalyzer(),
    spectral,
    offline: new OfflineAnalyzer(spectral),
    store: new IndexedDbRecordingStore(),
    encodeMp3: encodeToMp3,
    readRecordedAt,
    probeDuration: probeDurationS,
    state: new AppState(),
    view,
    noise: new NoiseControl(),
    pitchGraph: new PitchGraph(byId<HTMLCanvasElement>('pitch-canvas'), palette),
    volumeGraph: new VolumeGraph(byId<HTMLCanvasElement>('volume-canvas'), palette),
    gauge: new GenderGauge(palette),
    details: new GenderDetails(palette),
    list,
    notify: showAlert,
  });

  view.setState('idle');
  view.resetLive();
  void controller.init();
}

bootstrap();
