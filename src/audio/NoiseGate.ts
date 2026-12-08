/** Adaptive noise gate for the analysis path. It learns how loud the room is
 *  when nobody is speaking and tells the caller whether a frame rises far enough
 *  above that to be worth pitch-tracking — so a fan, hum, or distant chatter is
 *  not plotted as if it were the speaker's voice.
 *
 *  Two levels are tracked from the recent loudness history:
 *    • the background — the 10th percentile of the last 30 s. Pauses between
 *      phrases land there; speech does not.
 *    • the voice — the 95th percentile of the last minute.
 *  A frame passes if it clears the background by the configured margin.
 *
 *  Loudness alone cannot tell a steady hum from a steadily held note: both are
 *  one unbroken level. So the gate never closes on the loudest material it has
 *  heard — anything within 10 dB of the voice level always passes. Getting that
 *  wrong the other way would silence a sung note, which is far worse than
 *  plotting a hum. The one exception is the first two seconds of a take, where a
 *  steady level is assumed to be the room: people are rarely mid-note when they
 *  press record, and this keeps room tone out of the start of every recording.
 *
 *  The decision is per frame, with no hold or hysteresis on purpose: a frame
 *  that only just clears the background is mostly background, and analyzing it
 *  is exactly what lets a hum leak in at the edges of words. (Bridging short
 *  gaps for display is PitchStabilizer's job.)
 *
 *  Pure logic driven by caller-supplied timestamps, so the live loop and the
 *  offline re-analysis behave the same. Never touches the audio itself. */

const SAMPLE_INTERVAL_MS = 50;
/** The first frames of a take are part silence (the analysis buffer is still
 *  filling, the microphone still fading in). Learning from them would put the
 *  background far too low, so they are skipped. */
const STARTUP_MS = 100;
/** How long to listen before trusting the estimate (and opening at all). */
const LISTEN_MS = 300;
/** For this long a steady level is taken to be the room, not the voice. */
const QUIET_START_MS = 2_000;

const BACKGROUND_WINDOW_MS = 30_000;
const BACKGROUND_PERCENTILE = 0.1;
const VOICE_WINDOW_MS = 60_000;
const VOICE_PERCENTILE = 0.95;
/** Anything this close (dB) to the voice level passes, whatever the background. */
const ALWAYS_PASS_RANGE_DB = 10;

/** Levels are tallied in 1 dB steps from here up to 0 dBFS. */
const LOWEST_DB = -120;

export class NoiseGate {
  /** Every level sample of the take: when it was heard and its 1 dB step. */
  private readonly times: number[] = [];
  private readonly steps: number[] = [];
  private readonly background = new LevelWindow(BACKGROUND_WINDOW_MS);
  private readonly voice = new LevelWindow(VOICE_WINDOW_MS);
  private threshold: number | null = null;

  /** @param marginDb how far above the background counts as signal. */
  constructor(private readonly marginDb: number) {}

  /** Level (dBFS) a frame must reach to pass; null while still listening. */
  get thresholdDb(): number | null {
    return this.threshold;
  }

  /** Feed one frame's un-smoothed level. Returns true if it should be analyzed. */
  process(db: number, tMs: number): boolean {
    this.learn(db, tMs);
    return this.threshold !== null && db >= this.threshold;
  }

  private learn(db: number, tMs: number): void {
    if (tMs < STARTUP_MS) return;
    const last = this.times[this.times.length - 1];
    if (last !== undefined && tMs - last < SAMPLE_INTERVAL_MS) return;

    this.times.push(tMs);
    this.steps.push(Math.max(0, Math.min(-LOWEST_DB, Math.round(db) - LOWEST_DB)));
    this.background.advance(this.times, this.steps);
    this.voice.advance(this.times, this.steps);
    if (tMs - (this.times[0] ?? tMs) < LISTEN_MS) return;

    let threshold = this.background.percentile(BACKGROUND_PERCENTILE) + this.marginDb;
    if (tMs >= QUIET_START_MS) {
      const alwaysPass = this.voice.percentile(VOICE_PERCENTILE) - ALWAYS_PASS_RANGE_DB;
      threshold = Math.min(threshold, alwaysPass);
    }
    this.threshold = threshold;
  }
}

/** A tally of the level samples from the last `spanMs`, kept up to date as the
 *  log grows, so a percentile is a short scan instead of a sort per frame. */
class LevelWindow {
  private readonly counts = new Uint32Array(-LOWEST_DB + 1);
  private size = 0;
  /** Index of the oldest log entry still inside the window. */
  private oldest = 0;

  constructor(private readonly spanMs: number) {}

  /** Take in the newest log entry and let go of those that have aged out. */
  advance(times: readonly number[], steps: readonly number[]): void {
    const newest = times.length - 1;
    const added = steps[newest] ?? 0;
    this.counts[added] = (this.counts[added] ?? 0) + 1;
    this.size++;

    const cutoff = (times[newest] ?? 0) - this.spanMs;
    while ((times[this.oldest] ?? Infinity) < cutoff) {
      const dropped = steps[this.oldest] ?? 0;
      this.counts[dropped] = (this.counts[dropped] ?? 0) - 1;
      this.size--;
      this.oldest++;
    }
  }

  /** The level (dBFS) that fraction `p` of the window's samples fall below. */
  percentile(p: number): number {
    let rank = Math.floor(this.size * p);
    for (let step = 0; step < this.counts.length; step++) {
      rank -= this.counts[step] ?? 0;
      if (rank < 0) return step + LOWEST_DB;
    }
    return 0;
  }
}
