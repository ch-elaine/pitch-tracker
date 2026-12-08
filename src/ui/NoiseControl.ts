/** The noise-reduction selector: lists the levels defined in
 *  audio/noiseReduction.ts, explains the selected one, and remembers the choice.
 *  View + its own small bit of persistence (no audio logic). */

import { byId } from '../lib/dom';
import {
  DEFAULT_NOISE_LEVEL,
  NOISE_LEVELS,
  NOISE_PROFILES,
  isNoiseLevel,
  type NoiseReductionLevel,
} from '../audio/noiseReduction';

const STORAGE_KEY = 'pitch-tracker:noise-reduction';

export class NoiseControl {
  private readonly select = byId<HTMLSelectElement>('noise-level');
  private readonly hint = byId('noise-hint');

  constructor() {
    for (const level of NOISE_LEVELS) {
      this.select.add(new Option(NOISE_PROFILES[level].label, level));
    }
    const stored = localStorage.getItem(STORAGE_KEY);
    this.select.value = isNoiseLevel(stored) ? stored : DEFAULT_NOISE_LEVEL;
    this.describe();

    this.select.addEventListener('change', () => {
      localStorage.setItem(STORAGE_KEY, this.level);
      this.describe();
    });
  }

  get level(): NoiseReductionLevel {
    return isNoiseLevel(this.select.value) ? this.select.value : DEFAULT_NOISE_LEVEL;
  }

  /** Lock the selector while a take is in progress — the level is fixed when
   *  the microphone is opened. */
  setEnabled(enabled: boolean): void {
    this.select.disabled = !enabled;
  }

  private describe(): void {
    this.hint.textContent = NOISE_PROFILES[this.level].description;
  }
}
