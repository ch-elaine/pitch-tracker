/** Loudness over time (filled area) on a linear dBFS axis, in the same frame and
 *  time window as the pitch graph so the two read as a synchronized pair.
 *
 *  When noise reduction is on, the noise gate's threshold is drawn as a dashed
 *  line: sound below it is treated as background and not pitch-tracked, so the
 *  line shows what the setting is actually doing.
 *
 *  Render-only; the controller pushes per-frame values and calls render();
 *  hovering also triggers a render. */

import { TimePlot, condense, lowerBound, nearestIndex } from './TimePlot';
import type { Palette } from './palette';
import { formatClock } from '../../lib/time';

const FLOOR_DB = -60;
const CEIL_DB = 0;
const GRID_DB = [0, -20, -40, -60];

const clampDb = (db: number): number =>
  Number.isFinite(db) ? Math.max(FLOOR_DB, Math.min(CEIL_DB, db)) : FLOOR_DB;

export class VolumeGraph {
  private readonly plot: TimePlot;
  private readonly times: number[] = [];
  private readonly values: number[] = [];
  private readonly gate: (number | null)[] = [];

  constructor(canvasEl: HTMLCanvasElement, private readonly palette: Palette) {
    this.plot = new TimePlot(canvasEl, palette, () => this.render());
    this.render();
  }

  /**
   * Append one live frame.
   * @param tS     seconds since the recording started.
   * @param db     smoothed loudness (dBFS).
   * @param gateDb the noise gate's threshold right now, or null if none.
   */
  push(tS: number, db: number, gateDb: number | null = null): void {
    this.times.push(tS);
    this.values.push(clampDb(db));
    this.gate.push(gateDb === null ? null : clampDb(gateDb));
    this.plot.live(tS);
  }

  /** Stop scrolling and show everything recorded so far, start to finish. */
  showAll(durationS: number): void {
    this.plot.fitTo(durationS);
    this.render();
  }

  /** Replace the data with a complete series and show it start to finish. */
  loadSeries(
    times: readonly number[],
    values: readonly number[],
    gate: readonly (number | null)[],
    durationS: number,
  ): void {
    this.times.length = 0;
    this.values.length = 0;
    this.gate.length = 0;
    for (let i = 0; i < times.length; i++) {
      const gateDb = gate[i] ?? null;
      this.times.push(times[i] ?? 0);
      this.values.push(clampDb(values[i] ?? FLOOR_DB));
      this.gate.push(gateDb === null ? null : clampDb(gateDb));
    }
    this.showAll(durationS);
  }

  clear(): void {
    this.times.length = 0;
    this.values.length = 0;
    this.gate.length = 0;
    this.plot.live(0);
    this.render();
  }

  render(): void {
    const { plot } = this;
    if (!plot.begin()) {
      plot.hideHover();
      return;
    }
    const { ctx } = plot;
    const { x0, x1, y0, y1 } = plot.rect;
    const colors = this.palette.current;
    const yFor = (db: number): number =>
      y1 - ((db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)) * (y1 - y0);

    plot.drawValueAxis(GRID_DB.map((db) => ({ y: yFor(db), label: String(db) })));
    plot.drawTimeAxis();

    const [t0, t1] = plot.domain;
    const from = lowerBound(this.times, t0);
    const to = lowerBound(this.times, t1 + 1e-6);
    const maxPoints = (x1 - x0) * 2;
    const level = condense(this.times, this.values, from, to, maxPoints, 'max');
    const gate = condense(this.times, this.gate, from, to, maxPoints, 'mean');
    const n = level.t.length;

    if (n >= 2) {
      plot.clipped(() => {
        // A light wash under the line; the line itself carries the reading.
        ctx.beginPath();
        ctx.moveTo(plot.xFor(level.t[0] ?? 0), y1);
        for (let i = 0; i < n; i++) {
          ctx.lineTo(plot.xFor(level.t[i] ?? 0), yFor(level.v[i] ?? FLOOR_DB));
        }
        ctx.lineTo(plot.xFor(level.t[n - 1] ?? 0), y1);
        ctx.closePath();
        ctx.fillStyle = this.palette.tint('primary', 0.12);
        ctx.fill();

        ctx.strokeStyle = colors.primary;
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const x = plot.xFor(level.t[i] ?? 0);
          const y = yFor(level.v[i] ?? FLOOR_DB);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Dashed, because it is a threshold rather than a measurement.
        ctx.strokeStyle = colors.label;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        let drawing = false;
        for (let i = 0; i < gate.t.length; i++) {
          const db = gate.v[i];
          if (db == null) {
            drawing = false;
            continue;
          }
          const x = plot.xFor(gate.t[i] ?? 0);
          const y = yFor(db);
          if (drawing) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
          drawing = true;
        }
        ctx.stroke();
      });
    }

    // Name the threshold beside where it currently sits.
    const gateNow = lastValue(gate.v);
    if (gateNow !== null) {
      const y = yFor(gateNow);
      plot.drawRail([
        { from: y, to: y, color: colors.label, label: 'Noise gate', short: 'Gate' },
      ]);
    }

    this.drawHover(level.t, level.v, yFor);
  }

  private drawHover(
    times: readonly number[],
    values: readonly (number | null)[],
    yFor: (db: number) => number,
  ): void {
    const hovered = this.plot.hoverTime();
    const index = hovered === null ? -1 : nearestIndex(times, hovered);
    const db = values[index];
    const t = times[index];
    if (db == null || t === undefined) {
      this.plot.hideHover();
      return;
    }
    this.plot.drawHover(
      this.plot.xFor(t),
      yFor(db),
      `${Math.round(db)} dBFS · ${formatClock(t, true)}`,
    );
  }
}

function lastValue(values: readonly (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i--) {
    const value = values[i];
    if (value != null) return value;
  }
  return null;
}
