/** Reads theme colors from CSS custom properties so canvas graphs match the
 *  active theme. Each color is resolved to concrete sRGB once per theme change
 *  (not per frame) by letting the browser paint it into a 1×1 canvas — that
 *  works for whatever syntax the theme uses (oklch, color-mix, …) and makes
 *  translucent variants trivial to derive. */

type Rgb = readonly [number, number, number];

/** Where each role's color comes from, and what to use if the theme lacks it. */
const ROLES = {
  primary: ['--color-primary', [66, 42, 213]],
  baseContent: ['--color-base-content', [24, 24, 27]],
  /** The plot background, for "gaps" and rings that separate overlapping marks. */
  surface: ['--color-base-200', [248, 248, 248]],
  masculine: ['--voice-masculine', [0, 186, 254]],
  neutral: ['--voice-neutral', [154, 154, 156]],
  feminine: ['--voice-feminine', [244, 48, 152]],
} as const satisfies Record<string, readonly [string, Rgb]>;

export type ColorRole = keyof typeof ROLES;

type Colors = Record<ColorRole, string> & {
  /** Hairline gridlines — recessive, one step off the surface. */
  grid: string;
  /** Baselines and axis rules — a step stronger than the grid. */
  axis: string;
  /** Tick labels and other secondary text. */
  label: string;
};

export class Palette {
  private rgb = {} as Record<ColorRole, Rgb>;
  private colors = {} as Colors;
  private readonly tints = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly probe: HTMLSpanElement;
  private readonly pixel: CanvasRenderingContext2D | null;

  constructor() {
    this.probe = document.createElement('span');
    this.probe.hidden = true;
    document.body.appendChild(this.probe);
    this.pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });

    this.refresh();
    window.addEventListener('themechange', () => {
      this.refresh();
      for (const listener of this.listeners) listener();
    });
  }

  get current(): Readonly<Colors> {
    return this.colors;
  }

  /** A translucent version of a role's color (for washes, crosshairs, …). */
  tint(role: ColorRole, alpha: number): string {
    const key = `${role}/${alpha}`;
    let value = this.tints.get(key);
    if (value === undefined) {
      const [r, g, b] = this.rgb[role];
      value = `rgba(${r}, ${g}, ${b}, ${alpha})`;
      this.tints.set(key, value);
    }
    return value;
  }

  /** Be told when the theme changes, so an idle graph can repaint itself. */
  subscribe(listener: () => void): void {
    this.listeners.add(listener);
  }

  private refresh(): void {
    this.tints.clear();
    const rgb = {} as Record<ColorRole, Rgb>;
    const colors = {} as Colors;
    for (const role of Object.keys(ROLES) as ColorRole[]) {
      const [cssVar, fallback] = ROLES[role];
      const value = this.resolve(cssVar) ?? fallback;
      rgb[role] = value;
      colors[role] = `rgb(${value[0]}, ${value[1]}, ${value[2]})`;
    }
    this.rgb = rgb;
    this.colors = colors;
    this.colors.grid = this.tint('baseContent', 0.1);
    this.colors.axis = this.tint('baseContent', 0.28);
    this.colors.label = this.tint('baseContent', 0.68);
  }

  /** Resolve a color custom property to sRGB bytes; null if unset/unparseable. */
  private resolve(cssVar: string): Rgb | null {
    const root = getComputedStyle(document.documentElement);
    if (!this.pixel || root.getPropertyValue(cssVar).trim() === '') return null;

    // The probe lets the CSS engine substitute nested var()s; the canvas then
    // converts whatever color function came out into plain sRGB.
    this.probe.style.color = `var(${cssVar})`;
    const computed = getComputedStyle(this.probe).color;

    const SENTINEL = '#010203';
    this.pixel.fillStyle = SENTINEL;
    this.pixel.fillStyle = computed; // an unparseable value leaves the sentinel
    if (this.pixel.fillStyle === SENTINEL) return null;

    this.pixel.clearRect(0, 0, 1, 1);
    this.pixel.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = this.pixel.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
  }
}
