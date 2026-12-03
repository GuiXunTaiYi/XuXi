import { normalizeQuotaLayout } from '../../core/layouts';
import { STORE_OFFLINE } from '../../core/edition';
import { WidgetFace, WidgetIcon, emptySnapshot } from '../../components/WidgetFace';
import { WidgetLayout, WidgetSnapshot, WidgetStyle } from '../../core/types';
import { DARK, LIGHT } from '../../theme/Tokens';

// Form service dimension values from formInfo.FormDimension (1=1*2 compact, 2=2*2 square, 3=2*4 wide).
// IMPORTANT: Never import @kit.ArkData / Store.ets / @kit.AbilityKit from WidgetCard.ets —
// card UI runs in com.ohos.formrenderservice where app data kits are unavailable.
const COMPACT = 1;
const SQUARE = 2;
const WIDE = 3;
const storage = new LocalStorage();

function isValidSnapshot(value: object | null): boolean {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as WidgetSnapshot;
  return typeof candidate.asOfUtc === 'string' &&
    typeof candidate.displayZone === 'string' &&
    Array.isArray(candidate.upcoming30dTotals) &&
    typeof candidate.pendingDecisionsCount === 'number';
}

@Entry(storage)
@Component
struct WidgetCard {
  @LocalStorageProp('widgetJson') widgetJson: string = '';
  @LocalStorageProp('dimension') dimension: number = SQUARE;
  @LocalStorageProp('widgetTheme') widgetTheme: string = 'light';
  @LocalStorageProp('quotaLayout') quotaLayout: string = 'bars';
  @LocalStorageProp('widgetStyle') widgetStyle: string = 'summary';
  @LocalStorageProp('staleAt') staleAt: number = 0;
  @LocalStorageProp('serviceMessage') serviceMessage: string = '';

  private snapshot(): WidgetSnapshot {
    if (!this.widgetJson) return emptySnapshot();
    try {
      const parsed = JSON.parse(this.widgetJson) as object | null;
      return isValidSnapshot(parsed) ? (parsed as WidgetSnapshot) : emptySnapshot();
    } catch (_) {
      return emptySnapshot();
    }
  }

  private layout(): WidgetLayout {
    const dim = Number(this.dimension);
    if (dim === COMPACT) return 'compact';
    return dim === WIDE ? 'medium' : 'small';
  }

  private style(): WidgetStyle {
    if (this.widgetStyle === 'countdown' || this.widgetStyle === 'timeline' ||
      this.widgetStyle === 'ledger' || this.widgetStyle === 'calendar' ||
      (!STORE_OFFLINE && this.widgetStyle === 'quota') || this.widgetStyle === 'summary') {
      return this.widgetStyle;
    }
    return 'summary';
  }

  private targetTab(): number {
    const st = this.style();
    if (st === 'quota') return 2;
    if (st === 'ledger') return 1;
    return 0;
  }

  private isStale(): boolean {
    return this.serviceMessage === '快照已过期' || (this.staleAt > 0 && Date.now() >= this.staleAt);
  }

  private openMainApp(): void {
    postCardAction(this, {
      action: 'router',
      abilityName: 'EntryAbility',
      params: {
        targetTab: this.targetTab(),
        widgetStyle: this.style()
      }
    });
  }

  private requestRefresh(): void {
    postCardAction(this, {
      action: 'message',
      params: {
        op: 'refresh',
        widgetStyle: this.style()
      }
    });
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      WidgetFace({
        snapshot: this.snapshot(),
        palette: this.widgetTheme === 'dark' ? DARK : LIGHT,
        layout: this.layout(),
        variant: this.style(),
        quotaLayout: normalizeQuotaLayout(this.quotaLayout),
        stale: this.isStale(),
        empty: this.widgetJson ? '' : this.serviceMessage,
        preview: false,
        reserveRefreshCorner: this.layout() !== 'compact' || this.isStale()
      })
        .width('100%')
        .height('100%')
        .onClick(() => this.openMainApp())

      // Subtle interactive refresh trigger on non-compact cards (or when stale)
      if (this.layout() !== 'compact' || this.isStale()) {
        Row() {
          WidgetIcon({ kind: 'refresh', iconSize: 11, tone: this.widgetTheme === 'dark' ? DARK.textMuted : LIGHT.textMuted })
        }
        .width(22)
        .height(22)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .borderRadius(11)
        .backgroundColor(this.widgetTheme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(20,20,19,0.05)')
        .stateStyles({
          normal: { .opacity(1) },
          pressed: { .opacity(0.55) }
        })
        .margin({ right: 8, bottom: 7 })
        .onClick(() => this.requestRefresh())
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.widgetTheme === 'dark' ? DARK.bgSurface : LIGHT.bgSurface)
  }
}
