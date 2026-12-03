import { LIGHT, Palette } from '../theme/Tokens';

@Component
export struct RingMeter {
  @Prop @Watch('redraw') value: number | null = null;
  @Prop diameter: number = 44;
  @Prop @Watch('redraw') stroke: number = 4;
  @Prop @Watch('redraw') arc: string = LIGHT.textSecondary;
  @Prop @Watch('redraw') palette: Palette = LIGHT;
  @Prop label: string = '';
  @Prop centerText: string = '';
  @Prop centerSub: string = '';
  @Prop centerColor: string = LIGHT.textPrimary;
  @Prop centerSubColor: string = LIGHT.textMuted;
  @Prop centerSize: number = 14;
  @Prop centerWeight: FontWeight = FontWeight.Bold;

  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;
  private painted: string = '';

  private redraw(): void {
    if (!this.ready) return;
    const ctx = this.ctx;
    const size = Math.min(ctx.width, ctx.height);
    const mid = size / 2;
    const radius = (size - this.stroke) / 2;
    if (radius <= 0) return;
    const value = this.value !== null && Number.isFinite(this.value) ? Math.max(0, Math.min(1, this.value)) : null;
    const trackColor = value === null ? this.palette.borderStrong :
      value === 0 ? this.palette.statusDangerBg : this.palette.bgSubtle;
    const key = `${ctx.width}:${ctx.height}:${this.stroke}:${value}:${trackColor}:${this.arc}`;
    if (key === this.painted) return;
    this.painted = key;
    const top = -Math.PI / 2;
    ctx.clearRect(0, 0, size, size);
    ctx.lineCap = 'butt';
    ctx.setLineDash(value === null ? [2, 3] : []);
    ctx.lineWidth = value === null ? Math.max(1, this.stroke - 2) : this.stroke;
    ctx.strokeStyle = trackColor;
    ctx.beginPath();
    ctx.arc(mid, mid, radius, top, top + Math.PI * 2);
    ctx.stroke();
    if (value !== null && value > 0) {
      ctx.lineCap = 'round';
      ctx.strokeStyle = this.arc;
      ctx.beginPath();
      ctx.arc(mid, mid, radius, top, top + Math.PI * 2 * value);
      ctx.stroke();
    }
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Canvas(this.ctx).width('100%').height('100%').accessibilityLevel('no')
        .onReady(() => {
          this.ready = true;
          this.painted = '';
          this.redraw();
        })
        .onAreaChange(() => this.redraw())
      if (this.centerText.length > 0) {
        Column({ space: 0 }) {
          Text(this.centerText)
            .fontSize(this.centerSize)
            .fontWeight(this.centerWeight)
            .fontFeature('tnum 1')
            .fontColor(this.centerColor)
          if (this.centerSub.length > 0) {
            Text(this.centerSub)
              .fontSize(9)
              .fontColor(this.centerSubColor)
          }
        }.alignItems(HorizontalAlign.Center)
      }
    }
    .width(this.diameter).height(this.diameter)
    .accessibilityText(this.label)
  }
}
