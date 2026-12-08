/** Voice character over the length of the recording: where the voice sounds
 *  more feminine the line rises above the neutral midline, where it sounds more
 *  masculine it dips below — and the space between line and midline is filled
 *  in that side's color, stronger the further it strays. So the answer to "which
 *  part sounded how" is visible at a glance, and the line carries the detail.
 *
 *  The vertical scale is the model's −1…+1 score. It is deliberately not shown
 *  as numbers: the three named zones on the right are what the score means. The
 *  dashed line marks the whole-recording result for comparison.
 *
 *  Shares the TimePlot frame with the pitch and volume graphs, so its time axis
 *  lines up with theirs. Render-only. */

import { TimePlot, nearestIndex, type RailItem } from './TimePlot';
import type { Palette } from './palette';
import type { VoiceTimelinePoint } from '../../lib/types';
import { GENDER_MODEL, scoreToLabel, type GenderLabel } from '../../audio/genderModel';
import { formatClock } from '../../lib/time';

const ZONE_NAMES: Record<GenderLabel, string> = {
  Male: 'Masculine',
  Androgynous: 'Androgynous',
  Female: 'Feminine',
};

/** Opacity of the fill at the extremes of the scale (it fades to 0 at neutral). */
const FILL_ALPHA = 0.5;

export class VoiceTimeline {
  private readonly plot: TimePlot;
  private points: readonly VoiceTimelinePoint[] = [];
  private overall: number | null = null;

  constructor(canvasEl: HTMLCanvasElement, private readonly palette: Palette) {
    this.plot = new TimePlot(canvasEl, palette, () => this.render());
  }

  /**
   * @param points    the windowed scores, in time order.
   * @param overall   the whole-recording score, drawn as a reference line.
   * @param durationS clip length — the right-hand end of the time axis.
   */
  show(points: readonly VoiceTimelinePoint[], overall: number, durationS: number): void {
    this.points = points;
    this.overall = overall;
    this.plot.fitTo(durationS);
    this.render();
  }

  clear(): void {
    this.points = [];
    this.overall = null;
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
    const yFor = (score: number): number =>
      y0 + ((1 - Math.max(-1, Math.min(1, score))) / 2) * (y1 - y0);
    const band = GENDER_MODEL.androgynousBand;

    // Zone boundaries as hairlines, the neutral midline a step stronger.
    plot.drawValueAxis([
      { y: yFor(band), label: '' },
      { y: yFor(-band), label: '' },
    ]);
    ctx.save();
    ctx.strokeStyle = colors.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, Math.round(yFor(0)) + 0.5);
    ctx.lineTo(x1, Math.round(yFor(0)) + 0.5);
    ctx.stroke();
    ctx.restore();
    plot.drawTimeAxis();

    const zones: RailItem[] = [
      { from: yFor(1), to: yFor(band), color: colors.feminine, label: 'Feminine', short: 'Fem' },
      {
        from: yFor(band),
        to: yFor(-band),
        color: colors.neutral,
        label: 'Androgynous',
        short: 'Andro',
      },
      { from: yFor(-band), to: yFor(-1), color: colors.masculine, label: 'Masculine', short: 'Masc' },
    ];
    plot.drawRail(zones);

    const runs = voicedRuns(this.points);
    if (runs.length === 0) {
      plot.drawMessage('Not enough voiced speech to chart.');
      plot.hideHover();
      return;
    }

    plot.clipped(() => {
      // One gradient across the whole scale: each side's color, fading out
      // toward the midline so that "near neutral" looks neutral.
      const fill = ctx.createLinearGradient(0, y0, 0, y1);
      fill.addColorStop(0, this.palette.tint('feminine', FILL_ALPHA));
      fill.addColorStop(0.5, this.palette.tint('feminine', 0));
      fill.addColorStop(0.5, this.palette.tint('masculine', 0));
      fill.addColorStop(1, this.palette.tint('masculine', FILL_ALPHA));
      ctx.fillStyle = fill;
      const mid = yFor(0);
      for (const run of runs) {
        const first = run[0];
        const last = run[run.length - 1];
        if (!first || !last) continue;
        ctx.beginPath();
        ctx.moveTo(plot.xFor(first.t), mid);
        for (const point of run) ctx.lineTo(plot.xFor(point.t), yFor(point.score));
        ctx.lineTo(plot.xFor(last.t), mid);
        ctx.closePath();
        ctx.fill();
      }

      ctx.strokeStyle = colors.primary;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const run of runs) {
        run.forEach((point, i) => {
          const x = plot.xFor(point.t);
          const y = yFor(point.score);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
          // A lone point has no segment to stroke; give it one so it shows.
          if (run.length === 1) ctx.lineTo(x + 0.1, y);
        });
      }
      ctx.stroke();

      // The whole-recording result — dashed: a reference, not a measurement.
      if (this.overall !== null) {
        const y = Math.round(yFor(this.overall)) + 0.5;
        ctx.strokeStyle = colors.label;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(x1, y);
        ctx.stroke();
      }
    });

    this.drawHover(yFor);
  }

  private drawHover(yFor: (score: number) => number): void {
    const hovered = this.plot.hoverTime();
    const scored = this.points.filter(isScored);
    const index =
      hovered === null
        ? -1
        : nearestIndex(
            scored.map((p) => p.t),
            hovered,
          );
    const point = scored[index];
    // Don't describe a silent stretch using a neighbour from seconds away.
    if (!point || hovered === null || Math.abs(point.t - hovered) > 0.5) {
      this.plot.hideHover();
      return;
    }
    const pitch = point.f0 === null ? '' : ` · ${Math.round(point.f0)} Hz`;
    this.plot.drawHover(
      this.plot.xFor(point.t),
      yFor(point.score),
      `${ZONE_NAMES[scoreToLabel(point.score)]}${pitch} · ${formatClock(point.t, true)}`,
    );
  }
}

type ScoredPoint = VoiceTimelinePoint & { score: number };

const isScored = (point: VoiceTimelinePoint): point is ScoredPoint => point.score !== null;

/** Split the timeline into stretches of consecutive scored points; the gaps
 *  between them (pauses, unvoiced audio) are left undrawn. */
function voicedRuns(points: readonly VoiceTimelinePoint[]): ScoredPoint[][] {
  const runs: ScoredPoint[][] = [];
  let current: ScoredPoint[] = [];
  for (const point of points) {
    if (isScored(point)) {
      current.push(point);
    } else if (current.length > 0) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length > 0) runs.push(current);
  return runs;
}
