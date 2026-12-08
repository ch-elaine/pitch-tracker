/** Turns the per-frame pitch stream into a number a person can actually read.
 *  The graph can change sixty times a second; a digit readout cannot — spoken
 *  pitch swings tens of Hz within a syllable, so a fast readout is just a blur.
 *
 *  The readout is the median of the last ~0.7 s of voiced frames. During a pause
 *  it keeps showing the last value for a moment (flagged `stale` so the view can
 *  dim it) instead of flickering to empty between words.
 *
 *  Pure logic, no DOM. Display only — analysis keeps using the raw stream. */

export interface PitchReading {
  hz: number | null;
  /** True when `hz` is a held-over value from before a pause. */
  stale: boolean;
}

/** Voiced frames needed in the window before a fresh value is trusted. */
const MIN_FRAMES = 3;

export class PitchReadout {
  private readonly times: number[] = [];
  private readonly values: number[] = [];
  private held: number | null = null;
  private heldAt = -Infinity;

  constructor(
    private readonly windowMs = 700,
    private readonly holdMs = 1500,
  ) {}

  /** Feed every frame's raw detection (nulls are ignored). */
  push(hz: number | null, tMs: number): void {
    if (hz === null) return;
    this.times.push(tMs);
    this.values.push(hz);
  }

  read(tMs: number): PitchReading {
    while (this.times.length > 0 && (this.times[0] ?? 0) < tMs - this.windowMs) {
      this.times.shift();
      this.values.shift();
    }

    if (this.values.length >= MIN_FRAMES) {
      const sorted = [...this.values].sort((a, b) => a - b);
      this.held = sorted[Math.floor(sorted.length / 2)] ?? null;
      this.heldAt = tMs;
      return { hz: this.held, stale: false };
    }
    if (this.held !== null && tMs - this.heldAt <= this.holdMs) {
      return { hz: this.held, stale: true };
    }
    this.held = null;
    return { hz: null, stale: false };
  }

  reset(): void {
    this.times.length = 0;
    this.values.length = 0;
    this.held = null;
    this.heldAt = -Infinity;
  }
}
