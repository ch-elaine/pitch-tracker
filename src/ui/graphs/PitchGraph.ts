/** Pitch over time on a linear Hz axis with round-number gridlines, drawn over
 *  the pitch ranges the voice model treats as masculine / androgynous / feminine
 *  so a reading has context, not just a number.
 *
 *  Render-only: the controller pushes one value per analysis frame and calls
 *  render() from the shared rAF loop; hovering also triggers a render. Unvoiced
 *  frames are pushed as null and drawn as gaps (not a line to zero).
 *
 *  The axis runs 50–350 Hz, which covers speech, and grows in round steps when
 *  the voice goes higher (singing, a squeak) instead of clipping it. */

import { TimePlot, condense, lowerBound, nearestIndex, type RailItem } from './TimePlot';
import type { Palette } from './palette';
import { f0BandThresholds } from '../../audio/genderModel';
import { hzToNoteName } from '../../lib/notes';
import { formatClock } from '../../lib/time';

/** Bottom of the axis. Nothing below 60 Hz is ever detected. */
const MIN_HZ = 50;
/** Top of the axis for ordinary speech… */
const BASE_MAX_HZ = 350;
/** …and the furthest it will stretch (the detector's own ceiling). */
const CEIL_HZ = 1000;
/** Room kept between the highest visible value and the top of the axis. */
const HEADROOM_HZ = 20;
/** Samples further apart than this (s) are not joined — e.g. the tab was hidden. */
const MAX_GAP_S = 0.25;
/** Share of the remaining distance the axis top covers per frame while live. */
const AXIS_EASE = 0.12;

export class PitchGraph {
  private readonly plot: TimePlot;
  private readonly times: number[] = [];
  private readonly values: (number | null)[] = [];
  /** Current top of the Hz axis (eases toward what the visible data needs). */
  private topHz = BASE_MAX_HZ;

  constructor(canvasEl: HTMLCanvasElement, private readonly palette: Palette) {
    this.plot = new TimePlot(canvasEl, palette, () => this.render());
    this.render();
  }

  /** Append one live frame. `tS` is seconds since the recording started. */
  push(tS: number, hz: number | null): void {
    this.times.push(tS);
    this.values.push(hz);
    this.plot.live(tS);
  }

  /** Stop scrolling and show everything recorded so far, start to finish. */
  showAll(durationS: number): void {
    this.plot.fitTo(durationS);
    this.render();
  }

  /** Replace the data with a complete series and show it start to finish. */
  loadSeries(times: readonly number[], values: readonly (number | null)[], durationS: number): void {
    this.times.length = 0;
    this.values.length = 0;
    for (let i = 0; i < times.length; i++) {
      this.times.push(times[i] ?? 0);
      this.values.push(values[i] ?? null);
    }
    this.showAll(durationS);
  }

  clear(): void {
    this.times.length = 0;
    this.values.length = 0;
    this.plot.live(0);
    this.topHz = BASE_MAX_HZ;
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

    const [t0, t1] = plot.domain;
    const from = lowerBound(this.times, t0);
    const to = lowerBound(this.times, t1 + 1e-6);
    const series = condense(this.times, this.values, from, to, (x1 - x0) * 2, 'mean');

    // Ease the axis while scrolling so it doesn't jump; snap when showing a clip.
    const target = axisTopFor(series.v);
    this.topHz = plot.isLive ? this.topHz + (target - this.topHz) * AXIS_EASE : target;
    if (Math.abs(target - this.topHz) < 0.5) this.topHz = target;
    const topHz = this.topHz;
    const yFor = (hz: number): number => y1 - ((hz - MIN_HZ) / (topHz - MIN_HZ)) * (y1 - y0);

    // Reference bands: a light wash each, named on the rail at the right.
    const { maleMax, femaleMin } = f0BandThresholds();
    const bands: (RailItem & { wash: string })[] = [
      {
        from: yFor(topHz),
        to: yFor(femaleMin),
        color: colors.feminine,
        wash: this.palette.tint('feminine', 0.1),
        label: 'Feminine',
        short: 'Fem',
      },
      {
        from: yFor(femaleMin),
        to: yFor(maleMax),
        color: colors.neutral,
        wash: this.palette.tint('neutral', 0.12),
        label: 'Androgynous',
        short: 'Andro',
      },
      {
        from: yFor(maleMax),
        to: yFor(MIN_HZ),
        color: colors.masculine,
        wash: this.palette.tint('masculine', 0.1),
        label: 'Masculine',
        short: 'Masc',
      },
    ];
    for (const band of bands) {
      ctx.fillStyle = band.wash;
      ctx.fillRect(x0, band.from, x1 - x0, band.to - band.from);
    }

    // Gridlines on round multiples of the step (100, 200, … once it widens).
    const step = tickStepFor(topHz);
    const ticks: { y: number; label: string }[] = [];
    for (let hz = Math.ceil(MIN_HZ / step) * step; hz <= topHz + 0.5; hz += step) {
      ticks.push({ y: yFor(hz), label: String(hz) });
    }
    plot.drawValueAxis(ticks);
    plot.drawTimeAxis();
    plot.drawRail(bands);

    plot.clipped(() => {
      ctx.strokeStyle = colors.primary;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      let previous: number | null = null;
      for (let i = 0; i < series.t.length; i++) {
        const hz = series.v[i];
        const t = series.t[i] ?? 0;
        if (hz == null) {
          previous = null; // break the line across unvoiced gaps
          continue;
        }
        const x = plot.xFor(t);
        const y = yFor(hz);
        if (previous !== null && t - previous <= MAX_GAP_S) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        previous = t;
      }
      ctx.stroke();
    });

    // While recording, mark where "now" is on the line.
    const lastHz = series.v[series.v.length - 1];
    if (plot.isLive && lastHz != null) {
      plot.drawDot(plot.xFor(series.t[series.t.length - 1] ?? 0), Math.max(y0, yFor(lastHz)));
    }

    this.drawHover(series.t, series.v, yFor);
  }

  private drawHover(
    times: readonly number[],
    values: readonly (number | null)[],
    yFor: (hz: number) => number,
  ): void {
    const hovered = this.plot.hoverTime();
    const index = hovered === null ? -1 : nearestIndex(times, hovered);
    const hz = values[index];
    const t = times[index];
    if (hz == null || t === undefined) {
      this.plot.hideHover();
      return;
    }
    this.plot.drawHover(
      this.plot.xFor(t),
      Math.max(this.plot.rect.y0, yFor(hz)),
      `${Math.round(hz)} Hz · ${hzToNoteName(hz)} · ${formatClock(t, true)}`,
    );
  }
}

/** Smallest round axis top that shows the given values with some headroom. The
 *  99th percentile is used rather than the maximum, so one stray octave error
 *  can't flatten everything else against the bottom of the plot. */
function axisTopFor(values: readonly (number | null)[]): number {
  const voiced = values.filter((v): v is number => v != null).sort((a, b) => a - b);
  if (voiced.length === 0) return BASE_MAX_HZ;
  const high = voiced[Math.min(voiced.length - 1, Math.floor(voiced.length * 0.99))] ?? 0;
  const needed = Math.ceil((high + HEADROOM_HZ) / 50) * 50;
  return Math.max(BASE_MAX_HZ, Math.min(CEIL_HZ, needed));
}

/** Gridline spacing that keeps the labels readable as the axis stretches. */
function tickStepFor(topHz: number): number {
  const span = topHz - MIN_HZ;
  if (span <= 400) return 50;
  if (span <= 700) return 100;
  return 200;
}
