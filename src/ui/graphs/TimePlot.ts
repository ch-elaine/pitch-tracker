/** The frame every time-based graph is drawn in: a plot area with a clock axis
 *  along the bottom, value labels in a left gutter, and room on the right for
 *  the labels of horizontal bands. Pitch, volume, and the voice-character
 *  timeline all use it with identical gutters, so stacked in the same column
 *  their time axes line up and a moment can be read straight down the page.
 *
 *  Two ways of mapping time to width:
 *    • live — a fixed-length window that scrolls with the recording
 *    • fit  — the whole clip scaled to the plot (after stopping, and previews)
 *
 *  This class owns layout, chrome, and hover plumbing only. Each graph keeps its
 *  own data and draws its own marks inside `clipped()`. */

import { ResponsiveCanvas } from './ResponsiveCanvas';
import { GraphPointer, HoverTooltip } from './interaction';
import type { Palette } from './palette';
import { formatClock } from '../../lib/time';

export interface PlotRect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** A labelled horizontal band (or single level, when from === to) for the rail. */
export interface RailItem {
  /** Top and bottom edge in canvas px. */
  from: number;
  to: number;
  color: string;
  label: string;
  /** Used instead of `label` when the graph is narrow. */
  short: string;
}

/** Seconds of history visible while recording. */
export const LIVE_WINDOW_S = 10;

export const FONT = '11px system-ui, -apple-system, "Segoe UI", sans-serif';

const GUTTER_LEFT = 40;
const GUTTER_RIGHT_WIDE = 92;
const GUTTER_RIGHT_NARROW = 56;
/** Below this canvas width the right gutter shrinks and rail labels abbreviate. */
const NARROW_BELOW = 520;
const PAD_TOP = 10;
const AXIS_BAND = 22;
const RAIL_WIDTH = 4;
const LABEL_HEIGHT = 13;
/** Clock ticks are placed on these steps (seconds) — whichever keeps them apart. */
const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const MIN_TICK_SPACING = 64;

export class TimePlot {
  readonly canvas: ResponsiveCanvas;
  readonly palette: Palette;
  private readonly pointer: GraphPointer;
  private readonly tooltip: HoverTooltip;
  private fit = false;
  /** Latest timestamp while live; clip length when fitted. */
  private endS = 0;

  constructor(canvasEl: HTMLCanvasElement, palette: Palette, redraw: () => void) {
    this.palette = palette;
    this.canvas = new ResponsiveCanvas(canvasEl, redraw);
    this.tooltip = new HoverTooltip(canvasEl.parentElement ?? canvasEl);
    this.pointer = new GraphPointer(canvasEl, redraw);
    palette.subscribe(redraw);
  }

  get ctx(): CanvasRenderingContext2D {
    return this.canvas.ctx;
  }

  get isLive(): boolean {
    return !this.fit;
  }

  /** Scroll mode: show the window ending at `nowS`. */
  live(nowS: number): void {
    this.fit = false;
    this.endS = nowS;
  }

  /** Fit mode: show 0…`durationS` across the whole plot. */
  fitTo(durationS: number): void {
    this.fit = true;
    this.endS = durationS;
  }

  /** The visible time span, in seconds. */
  get domain(): readonly [number, number] {
    if (this.fit) return [0, Math.max(this.endS, 1)];
    const end = Math.max(this.endS, LIVE_WINDOW_S);
    return [end - LIVE_WINDOW_S, end];
  }

  get narrow(): boolean {
    return this.canvas.width < NARROW_BELOW;
  }

  get rect(): PlotRect {
    const gutterRight = this.narrow ? GUTTER_RIGHT_NARROW : GUTTER_RIGHT_WIDE;
    return {
      x0: GUTTER_LEFT,
      x1: Math.max(GUTTER_LEFT + 1, this.canvas.width - gutterRight),
      y0: PAD_TOP,
      y1: Math.max(PAD_TOP + 1, this.canvas.height - AXIS_BAND),
    };
  }

  xFor(tS: number): number {
    const [t0, t1] = this.domain;
    const { x0, x1 } = this.rect;
    return x0 + ((tS - t0) / (t1 - t0)) * (x1 - x0);
  }

  /** Clear the canvas. False when it is too small to draw in (e.g. its card is
   *  still hidden) — the caller should skip the frame. */
  begin(): boolean {
    this.canvas.clear();
    const { x0, x1, y0, y1 } = this.rect;
    return x1 - x0 >= 40 && y1 - y0 >= 40;
  }

  /** Horizontal hairlines with right-aligned labels in the left gutter. */
  drawValueAxis(ticks: readonly { y: number; label: string }[]): void {
    const { ctx } = this;
    const { x0, x1 } = this.rect;
    const colors = this.palette.current;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = colors.grid;
    ctx.fillStyle = colors.label;
    ctx.font = FONT;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const tick of ticks) {
      const y = Math.round(tick.y) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
      ctx.fillText(tick.label, x0 - 7, y);
    }
    ctx.restore();
  }

  /** The baseline and its clock labels (m:ss) along the bottom. */
  drawTimeAxis(): void {
    const { ctx } = this;
    const { x0, x1, y1 } = this.rect;
    const [t0, t1] = this.domain;
    const colors = this.palette.current;

    const maxTicks = Math.max(2, Math.floor((x1 - x0) / MIN_TICK_SPACING));
    const step =
      TIME_STEPS.find((s) => (t1 - t0) / s <= maxTicks) ?? TIME_STEPS[TIME_STEPS.length - 1] ?? 1;

    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = colors.axis;
    ctx.fillStyle = colors.label;
    ctx.font = FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    const baseline = Math.round(y1) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x0, baseline);
    ctx.lineTo(x1, baseline);
    ctx.stroke();

    for (let t = Math.ceil(t0 / step) * step; t <= t1 + 1e-6; t += step) {
      const x = Math.round(this.xFor(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, baseline);
      ctx.lineTo(x, baseline + 4);
      ctx.stroke();
      ctx.fillText(formatClock(t), x, baseline + 7);
    }
    ctx.restore();
  }

  /** Run drawing code clipped to the plot area, so marks never spill into the
   *  gutters (a value above the axis simply leaves through the top edge). */
  clipped(draw: () => void): void {
    const { ctx } = this;
    const { x0, x1, y0, y1 } = this.rect;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0 - 4, x1 - x0, y1 - y0 + 4);
    ctx.clip();
    draw();
    ctx.restore();
  }

  /** A colored rail just right of the plot with a label beside each band: the
   *  band's name sits next to the band itself instead of in a separate legend. */
  drawRail(items: readonly RailItem[]): void {
    const { ctx } = this;
    const { x1, y0, y1 } = this.rect;
    const colors = this.palette.current;
    // Clear of the live end-marker, which sits on the plot's right edge.
    const railX = x1 + 8;

    ctx.save();
    for (const item of items) {
      const top = Math.max(y0, Math.min(item.from, item.to));
      const bottom = Math.min(y1, Math.max(item.from, item.to));
      // A 2px sliver of surface between segments does the separating.
      if (bottom - top > 3) {
        ctx.fillStyle = item.color;
        ctx.fillRect(railX, top + 1, RAIL_WIDTH, bottom - top - 2);
      }
    }

    // Place each label at its band's centre, then push apart any that collide.
    const placed = items
      .map((item) => ({
        item,
        y: Math.max(y0 + 6, Math.min(y1 - 6, (item.from + item.to) / 2)),
      }))
      .sort((a, b) => a.y - b.y);
    for (let i = 1; i < placed.length; i++) {
      const above = placed[i - 1];
      const current = placed[i];
      if (above && current && current.y - above.y < LABEL_HEIGHT) {
        current.y = above.y + LABEL_HEIGHT;
      }
    }

    ctx.fillStyle = colors.label;
    ctx.font = FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const { item, y } of placed) {
      ctx.fillText(this.narrow ? item.short : item.label, railX + RAIL_WIDTH + 6, y);
    }
    ctx.restore();
  }

  /** The time under the pointer, or null when it is outside the plot. */
  hoverTime(): number | null {
    const px = this.pointer.x;
    const { x0, x1 } = this.rect;
    if (px === null || px < x0 || px > x1) return null;
    const [t0, t1] = this.domain;
    return t0 + ((px - x0) / (x1 - x0)) * (t1 - t0);
  }

  /** Crosshair at `x`, a ringed dot on the hovered value, and its tooltip. */
  drawHover(x: number, y: number, text: string): void {
    const { ctx } = this;
    const { y0, y1 } = this.rect;
    const colors = this.palette.current;

    ctx.save();
    ctx.strokeStyle = colors.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, y0);
    ctx.lineTo(Math.round(x) + 0.5, y1);
    ctx.stroke();
    ctx.restore();
    this.drawDot(x, y);

    this.tooltip.show(text, x, y - 34, { width: this.canvas.width, height: this.canvas.height });
  }

  /** A marker in the series color, ringed with the surface so it stays legible
   *  where it sits on top of the line. */
  drawDot(x: number, y: number): void {
    const { ctx } = this;
    const colors = this.palette.current;
    ctx.save();
    ctx.fillStyle = colors.surface;
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = colors.primary;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  hideHover(): void {
    this.tooltip.hide();
  }

  /** Centred note for a plot that has nothing to show. */
  drawMessage(text: string): void {
    const { ctx } = this;
    const { x0, x1, y0, y1 } = this.rect;
    ctx.save();
    ctx.fillStyle = this.palette.current.label;
    ctx.font = FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, (x0 + x1) / 2, (y0 + y1) / 2);
    ctx.restore();
  }
}

/** Index of the first element ≥ `value` in an ascending array. */
export function lowerBound(sorted: readonly number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] ?? 0) < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index of the element nearest to `value` in an ascending array (-1 if empty). */
export function nearestIndex(sorted: readonly number[], value: number): number {
  if (sorted.length === 0) return -1;
  const i = lowerBound(sorted, value);
  if (i === 0) return 0;
  if (i >= sorted.length) return sorted.length - 1;
  return value - (sorted[i - 1] ?? 0) <= (sorted[i] ?? 0) - value ? i - 1 : i;
}

export interface Series {
  t: number[];
  v: (number | null)[];
}

/**
 * The slice [from, to) of a series, thinned to at most ~`maxPoints` by merging
 * runs of neighbouring samples — a long clip fitted to the plot has far more
 * samples than pixels, and drawing them all only costs time.
 *
 * @param merge how a run collapses: 'mean' of its values (a run that is mostly
 *              gaps stays a gap), or its 'max' (so peaks survive).
 */
export function condense(
  times: readonly number[],
  values: readonly (number | null)[],
  from: number,
  to: number,
  maxPoints: number,
  merge: 'mean' | 'max',
): Series {
  const stride = Math.max(1, Math.ceil((to - from) / Math.max(1, maxPoints)));
  if (stride === 1) return { t: times.slice(from, to), v: values.slice(from, to) };

  const t: number[] = [];
  const v: (number | null)[] = [];
  for (let start = from; start < to; start += stride) {
    const end = Math.min(to, start + stride);
    let sum = 0;
    let max = -Infinity;
    let count = 0;
    for (let i = start; i < end; i++) {
      const value = values[i];
      if (value == null) continue;
      sum += value;
      if (value > max) max = value;
      count++;
    }
    t.push(((times[start] ?? 0) + (times[end - 1] ?? 0)) / 2);
    if (count === 0 || (merge === 'mean' && count * 2 < end - start)) v.push(null);
    else v.push(merge === 'max' ? max : sum / count);
  }
  return { t, v };
}
