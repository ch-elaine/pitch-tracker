/** Renders the post-recording voice-character card: the timeline of how the
 *  voice sounded moment to moment, how the voiced time divides between the three
 *  zones, and the whole-recording summary stats. View-only. */

import { byId, setVisible } from '../../lib/dom';
import type { GenderResult } from '../../lib/types';
import { voiceShares } from '../../audio/voiceTimeline';
import type { Palette } from './palette';
import { VoiceTimeline } from './VoiceTimeline';

/** Narrower than this (share of the bar) and a block is left unlabelled — its
 *  percentage moves to the legend instead of being squeezed or clipped. */
const MIN_LABELLED_SHARE = 0.14;

const PARTS = [
  { key: 'masculine', name: 'Masculine', fill: 'voice-fill-masculine' },
  { key: 'androgynous', name: 'Androgynous', fill: 'voice-fill-neutral' },
  { key: 'feminine', name: 'Feminine', fill: 'voice-fill-feminine' },
] as const;

export class GenderGauge {
  private readonly card = byId('gender-card');
  private readonly timelineBlock = byId('voice-timeline');
  private readonly shareBlock = byId('voice-share');
  private readonly shareBar = byId('voice-share-bar');
  private readonly shareLegend = byId('voice-share-legend');
  private readonly label = byId('gender-label');
  private readonly f0 = byId('gender-f0');
  private readonly confidence = byId('gender-confidence');
  private readonly basis = byId('gender-basis');
  private readonly timeline: VoiceTimeline;

  constructor(palette: Palette) {
    this.timeline = new VoiceTimeline(byId<HTMLCanvasElement>('voice-timeline-canvas'), palette);
  }

  /**
   * @param durationS clip length, so the timeline's axis matches the graphs above.
   * @param source    where the result came from — a live session has no audio
   *                  file to measure resonance on, which the card should say.
   */
  show(result: GenderResult, durationS: number, source: 'recording' | 'live' = 'recording'): void {
    this.label.textContent = result.label;
    this.f0.textContent = String(result.medianF0);
    this.confidence.textContent = `${Math.round(result.confidence * 100)}%`;
    this.basis.textContent = describeBasis(result, source);

    const points = result.breakdown?.timeline ?? [];
    setVisible(this.timelineBlock, true);
    setVisible(this.card, true);
    this.timeline.show(points, result.score, durationS);
    this.renderShares(points);
  }

  showInsufficient(): void {
    this.label.textContent = 'Not enough voice';
    this.f0.textContent = '—';
    this.confidence.textContent = '—';
    this.basis.textContent = '';
    this.timeline.clear();
    setVisible(this.timelineBlock, false);
    setVisible(this.shareBlock, false);
    setVisible(this.card, true);
  }

  hide(): void {
    setVisible(this.card, false);
  }

  /** One bar split three ways: how much of the voiced time fell in each zone. */
  private renderShares(points: NonNullable<GenderResult['breakdown']>['timeline']): void {
    const shares = voiceShares(points);
    setVisible(this.shareBlock, shares !== null);
    if (!shares) return;

    const percents = PARTS.map((part) => Math.round(shares[part.key] * 100));
    this.shareBar.replaceChildren();
    this.shareLegend.replaceChildren();

    PARTS.forEach((part, i) => {
      const share = shares[part.key];
      const percent = `${percents[i] ?? 0}%`;
      const labelled = share >= MIN_LABELLED_SHARE;

      if (share > 0) {
        const block = document.createElement('div');
        block.className = `${part.fill} flex min-w-0 items-center rounded px-2 text-xs font-semibold`;
        block.style.flex = `${share} 1 0%`;
        block.title = `${part.name} ${percent}`;
        if (labelled) block.textContent = percent;
        this.shareBar.appendChild(block);
      }

      const entry = document.createElement('span');
      entry.className = 'inline-flex items-center gap-1.5';
      const swatch = document.createElement('span');
      swatch.className = `${part.fill} inline-block h-2.5 w-2.5 rounded-sm`;
      swatch.setAttribute('aria-hidden', 'true');
      entry.append(swatch, labelled ? part.name : `${part.name} ${percent}`);
      this.shareLegend.appendChild(entry);
    });

    this.shareBar.setAttribute(
      'aria-label',
      'Share of voiced time: ' +
        PARTS.map((part, i) => `${part.name} ${percents[i] ?? 0}%`).join(', '),
    );
  }
}

/** One line saying which cues the result rests on. */
function describeBasis(result: GenderResult, source: 'recording' | 'live'): string {
  if (!result.resonance) {
    return source === 'live'
      ? 'Based on pitch only — resonance and vocal weight are measured from a saved recording, not live'
      : 'Based on pitch only (too little clear speech to measure resonance)';
  }
  const resonance = `resonance (vocal tract ≈ ${result.resonance.tractCm.toFixed(1)} cm)`;
  return result.tilt === undefined
    ? `Based on pitch and ${resonance}`
    : `Based on pitch, ${resonance} and vocal weight`;
}
