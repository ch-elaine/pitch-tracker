/** Transparency panel for the voice-character estimate: renders the actual data
 *  behind the score so the user can see how it was derived —
 *    1. F0 distribution histogram (every voiced frame), banded masc/andro/fem
 *    2. Resonance and vocal weight against the masculine→feminine scale, with
 *       the measured formants spelled out underneath
 *    3. Score breakdown: each cue's sub-score and weight, and the blended result
 *
 *  View-only. All scoring constants come from genderModel.ts (same source the
 *  analyzer uses) so the visuals always match the math. */

import { byId, setVisible } from '../../lib/dom';
import type { GenderResult, VoiceCue } from '../../lib/types';
import type { Palette } from './palette';
import { ResponsiveCanvas } from './ResponsiveCanvas';
import { GENDER_MODEL, VOICE_CUES, cueShares, f0BandThresholds } from '../../audio/genderModel';

const F0_MIN = 70;
const F0_MAX = 320;
const F0_BINS = 48;
const FONT = '10px system-ui, sans-serif';

const CUE_NAMES: Record<VoiceCue, string> = {
  pitch: 'Pitch',
  resonance: 'Resonance',
  weight: 'Weight',
};
/** How many spreads either side of a cue's centre its scale shows. */
const SCALE_SPREADS = 2.5;

export class GenderDetails {
  private readonly container = byId('gender-details');
  private readonly formantsLine = byId('gender-formants');
  private readonly hist: ResponsiveCanvas;
  private readonly cueCanvas: ResponsiveCanvas;
  private readonly scoreCanvas: ResponsiveCanvas;
  private result: GenderResult | null = null;

  constructor(private readonly palette: Palette) {
    this.hist = new ResponsiveCanvas(byId<HTMLCanvasElement>('f0-hist-canvas'), () =>
      this.drawHistogram(),
    );
    this.cueCanvas = new ResponsiveCanvas(byId<HTMLCanvasElement>('cue-canvas'), () =>
      this.drawCues(),
    );
    this.scoreCanvas = new ResponsiveCanvas(byId<HTMLCanvasElement>('score-canvas'), () =>
      this.drawScores(),
    );
    // The canvases hold painted colors, so a theme switch has to repaint them.
    palette.subscribe(() => this.draw());
  }

  show(result: GenderResult): void {
    this.result = result;
    setVisible(this.container, true);
    const formants = result.resonance?.formants;
    this.formantsLine.textContent = formants
      ? `Formants F1–F4: ${formants.map((f) => Math.round(f)).join(' / ')} Hz, ` +
        `${Math.round(result.resonance?.spacing ?? 0)} Hz apart on average`
      : '';
    this.draw();
  }

  hide(): void {
    this.result = null;
    setVisible(this.container, false);
  }

  private draw(): void {
    this.drawHistogram();
    this.drawCues();
    this.drawScores();
  }

  // ---- 1. Pitch distribution histogram -------------------------------------
  private drawHistogram(): void {
    if (!this.result?.breakdown) return;
    const { ctx, width, height } = this.hist;
    const c = this.palette.current;
    this.hist.clear();

    const samples = this.result.breakdown.f0Samples;
    const counts = new Array<number>(F0_BINS).fill(0);
    for (const hz of samples) {
      if (hz < F0_MIN || hz > F0_MAX) continue;
      const idx = Math.min(F0_BINS - 1, Math.floor(((hz - F0_MIN) / (F0_MAX - F0_MIN)) * F0_BINS));
      counts[idx] = (counts[idx] ?? 0) + 1;
    }
    const maxCount = Math.max(1, ...counts);
    const { maleMax, femaleMin } = f0BandThresholds();

    const axisH = 14;
    const topPad = 14;
    const bottom = height - axisH;
    const plotH = bottom - topPad;
    const xForHz = (hz: number): number => ((hz - F0_MIN) / (F0_MAX - F0_MIN)) * width;
    const binW = width / F0_BINS;

    // Bars colored by which band their center falls in.
    for (let i = 0; i < F0_BINS; i++) {
      const count = counts[i] ?? 0;
      if (count === 0) continue;
      const center = F0_MIN + ((i + 0.5) / F0_BINS) * (F0_MAX - F0_MIN);
      ctx.fillStyle =
        center < maleMax ? c.masculine : center < femaleMin ? c.neutral : c.feminine;
      const barH = (count / maxCount) * plotH;
      ctx.fillRect(i * binW + 0.5, bottom - barH, binW - 1, barH);
    }

    // Median line + label.
    const mx = xForHz(this.result.medianF0);
    ctx.strokeStyle = c.baseContent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(mx, topPad - 4);
    ctx.lineTo(mx, bottom);
    ctx.stroke();
    ctx.fillStyle = c.baseContent;
    ctx.font = FONT;
    ctx.textBaseline = 'top';
    ctx.textAlign = mx > width - 70 ? 'right' : 'left';
    ctx.fillText(`median ${this.result.medianF0} Hz`, mx + (mx > width - 70 ? -4 : 4), 0);

    // Hz axis labels.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.globalAlpha = 0.6;
    for (const hz of [100, 150, 200, 250, 300]) {
      ctx.fillText(`${hz}`, xForHz(hz), height);
    }
    ctx.globalAlpha = 1;
  }

  // ---- 2. Resonance and vocal weight on the masculine→feminine scale --------
  private drawCues(): void {
    if (!this.result) return;
    const { ctx, width, height } = this.cueCanvas;
    const c = this.palette.current;
    this.cueCanvas.clear();

    const { resonance, tilt } = this.result;
    ctx.font = FONT;
    if (!resonance) {
      ctx.fillStyle = c.baseContent;
      ctx.globalAlpha = 0.6;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        'Not measured — this needs a saved recording with enough clear speech.',
        width / 2,
        height / 2,
      );
      ctx.globalAlpha = 1;
      return;
    }

    // Each cue is placed by the measurement the model scores (formant spacing,
    // H1*–H2*), on a scale centred where the model reads it as neutral.
    const scale = (cue: VoiceCue): { center: number; min: number; max: number } => {
      const { center, spread } = GENDER_MODEL.cues[cue];
      return { center, min: center - SCALE_SPREADS * spread, max: center + SCALE_SPREADS * spread };
    };
    const tracks = [
      {
        name: CUE_NAMES.resonance,
        value: resonance.spacing,
        text: `vocal tract ≈ ${resonance.tractCm.toFixed(1)} cm`,
        ...scale('resonance'),
      },
      ...(tilt === undefined
        ? []
        : [
            {
              name: CUE_NAMES.weight,
              value: tilt,
              text: `${tilt >= 0 ? '+' : '−'}${Math.abs(tilt).toFixed(1)} dB`,
              ...scale('weight'),
            },
          ]),
    ];
    const x0 = 62;
    const x1 = width - 8;
    const hintH = 12;
    const trackH = (height - hintH) / tracks.length;

    tracks.forEach((t, i) => {
      const cy = i * trackH + trackH / 2;
      const xFor = (v: number): number =>
        x0 + ((Math.max(t.min, Math.min(t.max, v)) - t.min) / (t.max - t.min)) * (x1 - x0);

      // Masculine→feminine gradient band.
      const grad = ctx.createLinearGradient(x0, 0, x1, 0);
      grad.addColorStop(0, c.masculine);
      grad.addColorStop(0.5, c.neutral);
      grad.addColorStop(1, c.feminine);
      ctx.fillStyle = grad;
      ctx.globalAlpha = 0.4;
      ctx.fillRect(x0, cy - 5, x1 - x0, 10);
      ctx.globalAlpha = 1;

      // "Typical split" tick at the model center.
      const cxCenter = xFor(t.center);
      ctx.strokeStyle = c.baseContent;
      ctx.globalAlpha = 0.35;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cxCenter, cy - 8);
      ctx.lineTo(cxCenter, cy + 8);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      // Measured marker + label. The label sits above the band, to the right of
      // the marker unless that would run off the edge.
      const mxv = xFor(t.value);
      ctx.fillStyle = c.primary;
      ctx.beginPath();
      ctx.arc(mxv, cy, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = c.baseContent;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(t.name, 2, cy);
      const leftward = mxv + 6 + ctx.measureText(t.text).width > x1;
      ctx.textAlign = leftward ? 'right' : 'left';
      ctx.fillText(t.text, mxv + (leftward ? -6 : 6), cy - 12);
    });

    // Endpoint hints.
    ctx.globalAlpha = 0.5;
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillText('masculine', x0, height);
    ctx.textAlign = 'right';
    ctx.fillText('feminine', x1, height);
    ctx.globalAlpha = 1;
  }

  // ---- 3. Score breakdown --------------------------------------------------
  private drawScores(): void {
    if (!this.result?.breakdown) return;
    const { ctx, width, height } = this.scoreCanvas;
    const c = this.palette.current;
    this.scoreCanvas.clear();

    // One row per cue that was measured, with its share of the blend (a cue
    // that is missing hands its share to the others), then the blend itself.
    const { cueScores } = this.result.breakdown;
    const shares = cueShares(cueScores);
    const measured = VOICE_CUES.filter((cue) => cueScores[cue] !== undefined);
    const rows = [
      ...measured.map((cue) => ({
        label:
          measured.length > 1
            ? `${CUE_NAMES[cue]} ×${(shares[cue] ?? 0).toFixed(2)}`
            : CUE_NAMES[cue],
        score: cueScores[cue] ?? 0,
        bold: false,
      })),
      { label: 'Combined', score: this.result.score, bold: true },
    ];

    const labelW = 96;
    const x0 = labelW;
    const x1 = width - 10;
    const centerX = (x0 + x1) / 2;
    const half = (x1 - x0) / 2;
    const xForScore = (s: number): number => centerX + Math.max(-1, Math.min(1, s)) * half;

    // Header: poles.
    ctx.font = FONT;
    ctx.fillStyle = c.baseContent;
    ctx.globalAlpha = 0.6;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText('Male', x0, 0);
    ctx.textAlign = 'center';
    ctx.fillText('Androgynous', centerX, 0);
    ctx.textAlign = 'right';
    ctx.fillText('Female', x1, 0);
    ctx.globalAlpha = 1;

    // Zero axis.
    const topPad = 14;
    ctx.strokeStyle = c.grid;
    ctx.beginPath();
    ctx.moveTo(centerX, topPad);
    ctx.lineTo(centerX, height);
    ctx.stroke();

    const rowH = (height - topPad) / rows.length;
    rows.forEach((row, i) => {
      const cy = topPad + i * rowH + rowH / 2;
      const sx = xForScore(row.score);
      const color = row.bold ? c.primary : c.baseContent;

      // lollipop from center to score.
      ctx.strokeStyle = color;
      ctx.globalAlpha = row.bold ? 1 : 0.7;
      ctx.lineWidth = row.bold ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.moveTo(centerX, cy);
      ctx.lineTo(sx, cy);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(sx, cy, row.bold ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Row label + value.
      ctx.fillStyle = c.baseContent;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = row.bold ? `600 ${FONT}` : FONT;
      ctx.fillText(row.label, 2, cy);
      ctx.textAlign = sx > centerX ? 'left' : 'right';
      ctx.fillText(row.score.toFixed(2), sx + (sx > centerX ? 7 : -7), cy);
    });
  }
}
