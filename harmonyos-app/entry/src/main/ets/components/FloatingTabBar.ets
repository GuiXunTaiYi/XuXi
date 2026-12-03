import { curves } from '@kit.ArkUI';
import { STORE_OFFLINE } from '../core/edition';
import { pointLightVisualEffect } from '../platform/HarmonyFeatures';
import { Palette, LIGHT, Radius } from '../theme/Tokens';
import { TabKey, tabIndexOf } from '../core/usageNavigation';

interface TabItem {
  key: TabKey;
  label: string;
  icon: Resource;
  activeIcon: Resource;
}

const TABS: TabItem[] = [
  { key: 'today', label: '概览', icon: $r('sys.symbol.square_grid_2x2'), activeIcon: $r('sys.symbol.square_fill_grid_2x2') },
  { key: 'subs', label: '订阅', icon: $r('sys.symbol.square_stack_3d'), activeIcon: $r('sys.symbol.square_stack_3d_fill') },
  { key: 'usage', label: '用量', icon: $r('sys.symbol.waveform_path_ecg_square'), activeIcon: $r('sys.symbol.waveform_path_ecg_heart_fill') },
  { key: 'settings', label: '设置', icon: $r('sys.symbol.gearshape'), activeIcon: $r('sys.symbol.gearshape_fill') }
];
const TABS_WITHOUT_USAGE = TABS.filter((tab) => tab.key !== 'usage');
const TAB_BOUNCE = new BounceSymbolEffect(EffectScope.LAYER, EffectDirection.UP);

/**
 * HarmonyOS 7.0 native floating frosted-glass capsule tab bar
 * with continuous spring-sliding active pill indicator.
 */
@Component
export struct FloatingTabBar {
  @Prop @Watch('onTabChanged') currentTab: TabKey = 'today';
  @Prop usageEnabled: boolean = false;
  @Prop pendingCount: number = 0;
  @Prop bottomInset: number = 0;
  @Prop immersiveMaterial: boolean = true;
  @Prop pointLight: boolean = true;
  @Prop palette: Palette = LIGHT;
  @State trackWidth: number = 0;
  @State bounceTab: TabKey | '' = '';
  onSelect: (key: TabKey) => void = () => {};

  private isDark(): boolean {
    return this.palette.bgCanvas === '#0E0E10';
  }

  private slotWidth(): number {
    return this.trackWidth / this.tabs().length;
  }

  private tabs(): TabItem[] {
    return this.usageEnabled && !STORE_OFFLINE ? TABS : TABS_WITHOUT_USAGE;
  }

  private onTabChanged(): void {
    this.bounceTab = this.currentTab;
  }

  build() {
    Row() {
      Stack({ alignContent: Alignment.Start }) {
        // Sliding spring active pill indicator
        if (this.trackWidth > 0) {
          Row()
            .width(this.slotWidth())
            .height(50)
            .borderRadius(25)
            .backgroundColor(this.isDark() ? 'rgba(255, 255, 255, 0.12)' : 'rgba(20, 20, 19, 0.07)')
            .translate({ x: Math.max(0, tabIndexOf(this.currentTab, this.usageEnabled)) * this.slotWidth() })
            .animation({ curve: curves.springMotion(0.30, 0.86) })
        }

        Row({ space: 0 }) {
          ForEach(this.tabs(), (item: TabItem) => {
            Stack({ alignContent: Alignment.TopEnd }) {
              Column({ space: 2 }) {
                SymbolGlyph(this.currentTab === item.key ? item.activeIcon : item.icon)
                  .fontSize(21)
                  .fontColor([this.currentTab === item.key ? this.palette.textPrimary : this.palette.textMuted])
                  .renderingStrategy(SymbolRenderingStrategy.SINGLE)
                  .symbolEffect(TAB_BOUNCE, this.bounceTab === item.key)
                Text(item.label)
                  .fontSize(10)
                  .lineHeight(12)
                  .fontWeight(this.currentTab === item.key ? FontWeight.Medium : FontWeight.Regular)
                  .fontColor(this.currentTab === item.key ? this.palette.textPrimary : this.palette.textMuted)
              }
              .width('100%')
              .height('100%')
              .justifyContent(FlexAlign.Center)
              .alignItems(HorizontalAlign.Center)

              if (item.key === 'today' && this.pendingCount > 0) {
                Text(this.pendingCount > 99 ? '99+' : String(this.pendingCount))
                  .fontSize(9)
                  .lineHeight(12)
                  .fontWeight(FontWeight.Bold)
                  .fontColor('#FFFFFF')
                  .fontFeature('tnum 1')
                  .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                  .constraintSize({ minWidth: 16 })
                  .textAlign(TextAlign.Center)
                  .backgroundColor(this.palette.statusWarning)
                  .borderRadius(Radius.full)
                  .margin({ top: 5, right: 14 })
              }
            }
            .layoutWeight(1)
            .height(50)
            .borderRadius(25)
            .id('floating-tab-' + item.key + (this.currentTab === item.key ? '-active' : ''))
            .accessibilityText(item.label)
            .accessibilitySelected(this.currentTab === item.key)
            .onClick(() => {
              this.onSelect(item.key);
            })
          }, (item: TabItem) => item.key)
        }
        .width('100%')
        .height(50)
        .onAreaChange((_oldArea: Area, newArea: Area) => {
          const w = Number(newArea.width);
          if (Number.isFinite(w) && w > 0 && Math.abs(w - this.trackWidth) > 0.5) {
            this.trackWidth = w;
          }
        })
      }
      .width('100%')
      .constraintSize({ maxWidth: 420 })
      .padding({ left: 6, right: 6, top: 5, bottom: 5 })
      .height(60)
      .borderRadius(30)
      .backgroundBlurStyle(this.immersiveMaterial ? BlurStyle.COMPONENT_THICK : BlurStyle.NONE)
      .backgroundColor(this.immersiveMaterial
        ? (this.isDark() ? 'rgba(28, 28, 32, 0.78)' : 'rgba(255, 255, 255, 0.84)')
        : this.palette.bgElevated)
      .border(this.immersiveMaterial && this.pointLight ? { width: 0 } : { width: 0.8, color: this.palette.borderDefault })
      .shadow({
        radius: 22,
        color: this.isDark() ? 'rgba(0, 0, 0, 0.48)' : 'rgba(20, 20, 19, 0.10)',
        offsetX: 0,
        offsetY: 6
      })
      .visualEffect(pointLightVisualEffect(this.pointLight))
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .padding({ left: 18, right: 18, bottom: this.bottomInset + 10 })
  }
}
