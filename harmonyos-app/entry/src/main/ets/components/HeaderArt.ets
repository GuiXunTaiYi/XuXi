import { Season } from '../core/season';
import { DARK, LIGHT, Palette } from '../theme/Tokens';
import { drawSeasonSketch } from './SketchArt';

export type HeaderPage = 'today' | 'subs' | 'usage' | 'settings';

interface SeasonColors {
  washA: string;
  washB: string;
  washC: string;
  accent: string;
}

interface WashCenter {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  cx: number;
  cy: number;
  mx: number;
  my: number;
}

function seasonColors(palette: Palette, season: Season): SeasonColors {
  switch (season) {
    case 'spring':
      return { washA: palette.springWashA, washB: palette.springWashB, washC: palette.springWashC, accent: palette.springAccent };
    case 'summer':
      return { washA: palette.summerWashA, washB: palette.summerWashB, washC: palette.summerWashC, accent: palette.summerAccent };
    case 'autumn':
      return { washA: palette.autumnWashA, washB: palette.autumnWashB, washC: palette.autumnWashC, accent: palette.autumnAccent };
    default:
      return { washA: palette.winterWashA, washB: palette.winterWashB, washC: palette.winterWashC, accent: palette.winterAccent };
  }
}

function pageWash(page: HeaderPage): WashCenter {
  switch (page) {
    case 'subs':
      return { ax: 0.72, ay: 0.50, bx: 0.54, by: 0.30, cx: 0.90, cy: 0.78, mx: 108, my: 46 };
    case 'usage':
      return { ax: 0.80, ay: 0.58, bx: 0.60, by: 0.36, cx: 0.94, cy: 0.30, mx: 112, my: 50 };
    case 'settings':
      return { ax: 0.74, ay: 0.40, bx: 0.56, by: 0.70, cx: 0.90, cy: 0.76, mx: 112, my: 44 };
    default:
      return { ax: 0.76, ay: 0.42, bx: 0.58, by: 0.72, cx: 0.92, cy: 0.22, mx: 112, my: 44 };
  }
}

function parseRgbaChannels(color: string): [number, number, number, number] {
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(color.trim());
  if (rgba) {
    const a = rgba[4] !== undefined ? Number(rgba[4]) : 1;
    return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number.isFinite(a) ? a : 1];
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (hex) {
    const val = parseInt(hex[1], 16);
    return [(val >> 16) & 0xff, (val >> 8) & 0xff, val & 0xff, 1];
  }
  return [180, 180, 180, 0.35];
}

function rgbaWithAlpha(color: string, alphaFactor: number): string {
  const ch = parseRgbaChannels(color);
  const a = Math.max(0, Math.min(1, ch[3] * alphaFactor));
  return `rgba(${ch[0]}, ${ch[1]}, ${ch[2]}, ${a.toFixed(4)})`;
}

function drawEllipticalWash(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: string
): void {
  if (rx <= 0 || ry <= 0) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(rx, ry);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, color);
  grad.addColorStop(0.70, rgbaWithAlpha(color, 0));
  grad.addColorStop(1, 'transparent');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawDot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

const GRAIN_TILE_SIZE = 96;
let lightGrain: ImageBitmap | undefined;
let darkGrain: ImageBitmap | undefined;

function paperGrainTile(opacity: number): ImageBitmap {
  // Rasterize the deterministic 1.5vp texture once per theme, then repeat it at native resolution.
  const tile = new OffscreenCanvasRenderingContext2D(GRAIN_TILE_SIZE, GRAIN_TILE_SIZE);
  const step = 1.5;
  const paths = [new Path2D(), new Path2D(), new Path2D()];
  let noise = 15731;
  for (let y = 0; y < GRAIN_TILE_SIZE; y += step) {
    for (let x = 0; x < GRAIN_TILE_SIZE; x += step) {
      noise = (Math.imul(noise, 1664525) + 1013904223) >>> 0;
      const band = noise >>> 30;
      if (band > 0) paths[band - 1].rect(x, y, step, step);
    }
  }
  tile.fillStyle = '#808080';
  for (let i = 0; i < paths.length; i++) {
    tile.globalAlpha = opacity * 0.55 * (i + 1) / paths.length;
    tile.fill(paths[i]);
  }
  return tile.transferToImageBitmap();
}

function drawPaperGrain(ctx: CanvasRenderingContext2D, w: number, h: number, dark: boolean): void {
  const bitmap = dark ? (darkGrain ?? (darkGrain = paperGrainTile(0.08)))
    : (lightGrain ?? (lightGrain = paperGrainTile(0.18)));
  const pattern = ctx.createPattern(bitmap, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.globalCompositeOperation = dark ? 'screen' : 'multiply';
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

function drawPageGeometry(ctx: CanvasRenderingContext2D, page: HeaderPage, lineColor: string): void {
  ctx.save();
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 0.75;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (page === 'today') {
    ctx.beginPath();
    ctx.arc(112, 44, 18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(112, 44, 28, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([1, 4]);
    ctx.beginPath();
    ctx.arc(112, 44, 38, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    drawDot(ctx, 76, 18, 0.9, lineColor);
    drawDot(ctx, 156, 70, 0.9, lineColor);
    drawDot(ctx, 150, 12, 0.9, lineColor);
  } else if (page === 'subs') {
    ctx.save();
    ctx.translate(108, 46);
    ctx.rotate(-14 * Math.PI / 180);
    ctx.beginPath();
    ctx.ellipse(0, 0, 46, 18, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([1, 4]);
    ctx.beginPath();
    ctx.ellipse(0, 0, 34, 30, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    drawDot(ctx, 151, 35, 2.2, lineColor);
    drawDot(ctx, 70, 70, 0.9, lineColor);
    drawDot(ctx, 156, 74, 0.9, lineColor);
  } else if (page === 'usage') {
    const dy1 = Math.sqrt(132);
    const dy2 = Math.sqrt(1088);
    ctx.beginPath();
    ctx.arc(112, 70 - dy1, 34, Math.atan2(dy1, -32), Math.atan2(dy1, 32));
    ctx.stroke();
    ctx.setLineDash([1, 4]);
    ctx.beginPath();
    ctx.arc(112, 76 - dy2, 42, Math.atan2(dy2, -26), Math.atan2(dy2, 26));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(84, 52); ctx.lineTo(80, 51);
    ctx.moveTo(90, 32); ctx.lineTo(87, 29);
    ctx.moveTo(112, 22); ctx.lineTo(112, 18);
    ctx.moveTo(134, 32); ctx.lineTo(137, 29);
    ctx.moveTo(140, 52); ctx.lineTo(144, 51);
    ctx.stroke();
    drawDot(ctx, 158, 20, 0.9, lineColor);
  } else {
    ctx.setLineDash([1, 4]);
    ctx.beginPath();
    ctx.moveTo(70, 26); ctx.lineTo(166, 26);
    ctx.moveTo(70, 44); ctx.lineTo(166, 44);
    ctx.moveTo(70, 62); ctx.lineTo(166, 62);
    ctx.moveTo(92, 6); ctx.lineTo(92, 82);
    ctx.moveTo(112, 6); ctx.lineTo(112, 82);
    ctx.moveTo(132, 6); ctx.lineTo(132, 82);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.save();
    ctx.translate(112, 44);
    ctx.rotate(Math.PI / 4);
    ctx.strokeRect(-12, -12, 24, 24);
    ctx.restore();
    drawDot(ctx, 152, 26, 0.9, lineColor);
    drawDot(ctx, 78, 72, 0.9, lineColor);
  }
  ctx.restore();
}

function drawSeasonMotif(ctx: CanvasRenderingContext2D, season: Season, cx: number, cy: number, accent: string): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.0;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (season === 'spring') {
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.bezierCurveTo(8, -7, 8, 3, 0, 9);
    ctx.bezierCurveTo(-8, 3, -8, -7, 0, -12);
    ctx.closePath();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(10, 6);
    ctx.bezierCurveTo(17, 11, 15, 19, 6, 19);
    ctx.bezierCurveTo(5, 13, 6, 9, 10, 6);
    ctx.closePath();
    ctx.stroke();
  } else if (season === 'summer') {
    ctx.beginPath();
    ctx.arc(0, 0, 9, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-16, 17);
    ctx.bezierCurveTo(-10.7, 14, -5.3, 14, 0, 17);
    ctx.bezierCurveTo(5.3, 20, 10.7, 20, 16, 17);
    ctx.stroke();
  } else if (season === 'autumn') {
    ctx.beginPath();
    ctx.moveTo(0, 12);
    ctx.lineTo(0, 3);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, 3);
    ctx.bezierCurveTo(-9, 2, -14, -5, -13, -12);
    ctx.bezierCurveTo(-7, -9, -3, -10, 0, -13);
    ctx.bezierCurveTo(3, -10, 7, -9, 13, -12);
    ctx.bezierCurveTo(14, -5, 9, 2, 0, 3);
    ctx.closePath();
    ctx.stroke();

    // Crescent moon using native Canvas arcs (avoids Path2D(svg) px scaling mismatch)
    ctx.beginPath();
    ctx.arc(23.5, -13, 6, 2.25, 0.92, true);
    ctx.arc(25.2, -13.6, 4.6, 1.12, 2.38, false);
    ctx.closePath();
    ctx.stroke();
  } else {
    // 4-point winter diamond star + companion star
    ctx.beginPath();
    ctx.moveTo(0, -12); ctx.lineTo(3, -3); ctx.lineTo(12, 0); ctx.lineTo(3, 3);
    ctx.lineTo(0, 12); ctx.lineTo(-3, 3); ctx.lineTo(-12, 0); ctx.lineTo(-3, -3);
    ctx.closePath();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(20, -16); ctx.lineTo(21.2, -13); ctx.lineTo(24.2, -11.8); ctx.lineTo(21.2, -10.6);
    ctx.lineTo(20, -7.6); ctx.lineTo(18.8, -10.6); ctx.lineTo(15.8, -11.8); ctx.lineTo(18.8, -13);
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Page-header seasonal watercolor wash + hairline geometry + motif.
 * Mirrors Claude web-verify HeaderArt.tsx using native ArkUI Canvas.
 */
@Component
export struct HeaderArt {
  @Prop @Watch('redraw') page: HeaderPage = 'today';
  @Prop @Watch('redraw') season: Season = 'winter';
  @Prop @Watch('redraw') palette: Palette = LIGHT;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings);
  private canvasReady: boolean = false;
  private painted: string = '';

  private redraw(): void {
    if (!this.canvasReady) return;
    const w = this.ctx.width;
    const h = this.ctx.height;
    if (w <= 0 || h <= 0) return;

    const colors = seasonColors(this.palette, this.season);
    const dark = this.palette.bgCanvas === DARK.bgCanvas;
    const key = `${w}:${h}:${this.page}:${this.season}:${colors.washA}:${colors.washB}:${colors.washC}:${colors.accent}:${this.palette.seasonLine}:${dark}`;
    if (key === this.painted) return;
    this.painted = key;
    this.ctx.globalCompositeOperation = 'source-over';
    this.ctx.clearRect(0, 0, w, h);
    const wash = pageWash(this.page);

    // The first CSS background is the topmost wash.
    this.ctx.save();
    drawEllipticalWash(this.ctx, w * wash.cx, h * wash.cy, w * 0.26, h * 0.42, colors.washC);
    drawEllipticalWash(this.ctx, w * wash.bx, h * wash.by, w * 0.32, h * 0.52, colors.washB);
    drawEllipticalWash(this.ctx, w * wash.ax, h * wash.ay, w * 0.40, h * 0.62, colors.washA);
    drawPaperGrain(this.ctx, w, h, dark);

    // 2. Hairline page geometry + seasonal accent motif (170x88, right 12vp, vertically centered)
    this.ctx.save();
    this.ctx.translate(w - 182, (h - 88) / 2);
    drawPageGeometry(this.ctx, this.page, this.palette.seasonLine);
    drawSeasonMotif(this.ctx, this.season, wash.mx, wash.my, colors.accent);
    this.ctx.restore();

    // 3. Intersected directional + elliptical radial + vertical feather masks (zero hard canvas edge)
    this.ctx.globalCompositeOperation = 'destination-in';
    const maskH = this.ctx.createLinearGradient(0, 0, w, 0);
    maskH.addColorStop(0, 'rgba(0, 0, 0, 0)');
    maskH.addColorStop(0.62, 'rgba(0, 0, 0, 1)');
    maskH.addColorStop(1, 'rgba(0, 0, 0, 1)');
    this.ctx.fillStyle = maskH;
    this.ctx.fillRect(0, 0, w, h);

    const maskV = this.ctx.createLinearGradient(0, 0, 0, h);
    maskV.addColorStop(0, 'rgba(0, 0, 0, 1)');
    maskV.addColorStop(0.68, 'rgba(0, 0, 0, 1)');
    maskV.addColorStop(1, 'rgba(0, 0, 0, 0)');
    this.ctx.fillStyle = maskV;
    this.ctx.fillRect(0, 0, w, h);

    this.ctx.save();
    this.ctx.translate(w * 0.85, h * 0.45);
    this.ctx.scale(w * 1.15, h * 0.88);
    const maskR = this.ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    maskR.addColorStop(0, 'rgba(0, 0, 0, 1)');
    maskR.addColorStop(0.45, 'rgba(0, 0, 0, 1)');
    maskR.addColorStop(0.82, 'rgba(0, 0, 0, 0)');
    maskR.addColorStop(1, 'rgba(0, 0, 0, 0)');
    this.ctx.fillStyle = maskR;
    this.ctx.fillRect(-2, -2, 4, 4);
    this.ctx.restore();
    this.ctx.restore();
  }

  build() {
    Canvas(this.ctx)
      .id(`header-art-${this.page}-${this.season}`)
      .width('66%')
      .height(92)
      .hitTestBehavior(HitTestMode.None)
      .onAreaChange(() => {
        this.redraw();
      })
      .onReady(() => {
        this.canvasReady = true;
        this.painted = '';
        this.redraw();
      })
  }
}

/**
 * Single-line season sketch reused as a faint backdrop behind the Settings About block.
 * Mirrors Claude web-verify SeasonSketch.tsx (150x62 viewBox).
 */
@Component
export struct SeasonSketch {
  @Prop @Watch('redraw') season: Season = 'winter';
  @Prop @Watch('redraw') palette: Palette = LIGHT;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings);
  private canvasReady: boolean = false;
  private painted: string = '';

  private redraw(): void {
    if (!this.canvasReady) return;
    const w = this.ctx.width;
    const h = this.ctx.height;
    if (w <= 0 || h <= 0) return;

    const accent = seasonColors(this.palette, this.season).accent;
    const key = `${w}:${h}:${this.season}:${this.palette.textMuted}:${accent}`;
    if (key === this.painted) return;
    this.painted = key;
    this.ctx.globalCompositeOperation = 'source-over';
    this.ctx.clearRect(0, 0, w, h);
    const width = Math.min(w, h * 150 / 62);
    const height = width * 62 / 150;
    this.ctx.save();
    this.ctx.translate((w - width) / 2, (h - height) / 2);
    drawSeasonSketch(this.ctx, this.season, width, this.palette.textMuted, accent);
    this.ctx.restore();
  }

  build() {
    Canvas(this.ctx)
      .width(260)
      .height(108)
      .opacity(0.4)
      .hitTestBehavior(HitTestMode.None)
      .onAreaChange(() => this.redraw())
      .onReady(() => {
        this.canvasReady = true;
        this.painted = '';
        this.redraw();
      })
  }
}
