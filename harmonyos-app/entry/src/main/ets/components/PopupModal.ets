import { Announcement, AnnouncementHighlight, AnnouncementIcon } from '../core/popups';
import { surfaceSystemMaterial } from '../platform/HarmonyFeatures';
import { LIGHT, Palette, Radius, Spacing, body, caption, micro } from '../theme/Tokens';
import { IconTile, ProgressTrack, StatusBadge, UiTone, cardShadow, fmtDateShort } from './Ui';

export interface ReminderPopupCardModel {
  icon: Resource;
  tone: UiTone;
  eyebrow: string;
  title: string;
  detail: string;
  hasBar: boolean;
  barRatio: number;
  barTone: 'neutral' | 'warning' | 'danger';
  primaryLabel: string;
  primaryExternal: boolean;
  secondaryLabel: string;
  canSnooze: boolean;
  position: string;
}

function announcementSymbol(icon: AnnouncementIcon): Resource {
  switch (icon) {
    case 'gauge': return $r('sys.symbol.waveform_path_ecg_square');
    case 'widgets': return $r('sys.symbol.square_grid_2x2');
    case 'bell': return $r('sys.symbol.bell');
    case 'calendar': return $r('sys.symbol.calendar');
    case 'shield': return $r('sys.symbol.checkmark_shield');
    default: return $r('sys.symbol.gearshape');
  }
}

@Component
export struct ReminderPopupOverlay {
  @Prop palette: Palette = LIGHT;
  @Prop card: ReminderPopupCardModel;
  @Prop immersiveMaterial: boolean = true;
  onPrimary: () => void = () => {};
  onSecondary: () => void = () => {};
  onSnooze: () => void = () => {};
  onClose: () => void = () => {};

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Row()
        .width('100%').height('100%')
        .backgroundColor(this.palette.overlay)
        .onClick(() => this.onClose())

      Column({ space: 0 }) {
        Row({ space: 10 }) {
          IconTile({ symbol: this.card.icon, tone: this.card.tone, tileSize: 32, palette: this.palette })
          Text(this.card.eyebrow)
            .fontSize(caption.size).fontColor(this.palette.textSecondary)
            .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          Stack({ alignContent: Alignment.Center }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(15).fontColor([this.palette.textMuted])
          }
          .width(32).height(32).borderRadius(16)
          .id('subpulse-reminder-dismiss')
          .accessibilityText('关闭提醒')
          .onClick(() => this.onClose())
        }.width('100%').alignItems(VerticalAlign.Center)

        Text(this.card.title)
          .fontSize(19).lineHeight(26).fontWeight(FontWeight.Medium).letterSpacing(-0.2)
          .fontColor(this.palette.textPrimary)
          .margin({ top: 12 })

        if (this.card.hasBar) {
          Column() {
            ProgressTrack({ ratio: this.card.barRatio, tone: this.card.barTone, palette: this.palette })
          }.width('100%').margin({ top: 10 })
        }

        Text(this.card.detail)
          .fontSize(body.size).lineHeight(20).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
          .margin({ top: 6 })

        Row({ space: 8 }) {
          Button(this.card.primaryExternal ? `${this.card.primaryLabel} ↗` : this.card.primaryLabel, { type: ButtonType.Normal })
            .layoutWeight(1).height(42).fontSize(body.size).fontWeight(FontWeight.Medium)
            .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
            .borderRadius(Radius.md)
            .onClick(() => this.onPrimary())

          Button(this.card.secondaryLabel, { type: ButtonType.Normal })
            .layoutWeight(1).height(42).fontSize(body.size).fontWeight(FontWeight.Medium)
            .fontColor(this.palette.textPrimary).backgroundColor(this.palette.bgSubtle)
            .borderRadius(Radius.md)
            .onClick(() => this.onSecondary())
        }.width('100%').margin({ top: 18 })

        if (this.card.canSnooze || this.card.position.length > 0) {
          Row() {
            if (this.card.canSnooze) {
              Text('明天再提醒')
                .fontSize(caption.size).fontColor(this.palette.textMuted)
                .padding({ top: 6, bottom: 2, right: 12 })
                .onClick(() => this.onSnooze())
            } else {
              Blank()
            }
            Blank()
            if (this.card.position.length > 0) {
              Text(this.card.position).fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
            }
          }.width('100%').margin({ top: 10 }).alignItems(VerticalAlign.Center)
        }
      }
      .width('90%')
      .constraintSize({ maxWidth: 360 })
      .padding(20)
      .alignItems(HorizontalAlign.Start)
      .backgroundColor(this.palette.bgElevated)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.xl })
      .shadow(cardShadow(this.palette))
      .systemMaterial(surfaceSystemMaterial(this.immersiveMaterial, this.palette.bgCanvas === '#0E0E10'))
    }
    .width('100%').height('100%')
    .id('subpulse-reminder-popup')
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}

@Component
export struct UsageGuideOverlay {
  @Prop palette: Palette = LIGHT;
  @Prop dismissLabel: string = '关闭';
  @Prop saving: boolean = false;
  @Prop error: string = '';
  onConfigure: () => void = () => {};
  onDemo: () => void = () => {};
  onClose: () => void = () => {};

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Row().width('100%').height('100%').backgroundColor(this.palette.overlay)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        .onClick(() => this.onClose())

      Scroll() {
        Column({ space: 12 }) {
          Text('开启「用量与额度」')
            .fontSize(19).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
          Text('自定义同步（推荐）')
            .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
          Text('搭配自建 Relay 服务与电脑采集端 cli-usage-sync，自动汇总多端 AI 套餐额度与实际用量。')
            .fontSize(body.size).lineHeight(21).fontColor(this.palette.textSecondary)
          Text('在「设置 → 用量同步（Relay）」填写服务地址与只读配对码。配对后，设备会保存读取令牌。')
            .fontSize(caption.size).lineHeight(19).fontColor(this.palette.textSecondary)
          Text('内置演示数据')
            .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
          Text('无需配置服务器，离线体验额度与用量视图。')
            .fontSize(body.size).lineHeight(21).fontColor(this.palette.textSecondary)
          if (this.error) {
            Text(this.error).fontSize(caption.size).fontColor(this.palette.statusDanger)
          }
          Button('去自定义配置', { type: ButtonType.Normal })
            .width('100%').height(42).borderRadius(Radius.md).fontSize(body.size)
            .backgroundColor(this.palette.accentPrimary).fontColor(this.palette.accentOnPrimary)
            .enabled(!this.saving).onClick(() => this.onConfigure())
          Button('先看演示数据', { type: ButtonType.Normal })
            .width('100%').height(42).borderRadius(Radius.md).fontSize(body.size)
            .backgroundColor(this.palette.bgSubtle).fontColor(this.palette.textPrimary)
            .enabled(!this.saving).onClick(() => this.onDemo())
          Button(this.dismissLabel, { type: ButtonType.Normal })
            .width('100%').height(36).fontSize(caption.size)
            .backgroundColor(this.palette.bgElevated).fontColor(this.palette.textSecondary)
            .enabled(!this.saving).onClick(() => this.onClose())
        }.width('100%').padding(20).alignItems(HorizontalAlign.Start)
      }
      .width('90%').constraintSize({ maxWidth: 380, maxHeight: '85%' })
      .backgroundColor(this.palette.bgElevated).scrollBar(BarState.Auto)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.xl })
      .borderRadius(Radius.xl).clip(true).shadow(cardShadow(this.palette))
    }.width('100%').height('100%')
  }
}

@Component
export struct AnnouncementPopupOverlay {
  @Prop palette: Palette = LIGHT;
  @Prop announcement: Announcement;
  @Prop today: string = '';
  @Prop immersiveMaterial: boolean = true;
  onPrimary: () => void = () => {};
  onSecondary: () => void = () => {};
  onClose: () => void = () => {};

  private isImportant(): boolean {
    return this.announcement.kind === 'important';
  }

  private headerMeta(): string {
    const d = fmtDateShort(this.announcement.date, this.today);
    if (this.isImportant()) return d;
    return this.announcement.version ? `新功能 · v${this.announcement.version} · ${d}` : `新功能 · ${d}`;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Row()
        .width('100%').height('100%')
        .backgroundColor(this.palette.overlay)
        .onClick(() => {
          if (!this.isImportant()) this.onClose();
        })

      Column({ space: 0 }) {
        Row({ space: 8 }) {
          if (this.isImportant()) {
            StatusBadge({ label: '重要', tone: 'warning', palette: this.palette })
          }
          Text(this.headerMeta())
            .fontSize(caption.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          if (!this.isImportant()) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph($r('sys.symbol.xmark')).fontSize(15).fontColor([this.palette.textMuted])
            }
            .width(32).height(32).borderRadius(16)
            .onClick(() => this.onClose())
          }
        }.width('100%').alignItems(VerticalAlign.Center)

        Text(this.announcement.title)
          .fontSize(21).lineHeight(28).fontWeight(FontWeight.Bold).letterSpacing(-0.3)
          .fontColor(this.palette.textPrimary)
          .margin({ top: 10 })

        if (this.announcement.summary) {
          Text(this.announcement.summary)
            .fontSize(body.size).lineHeight(20).fontColor(this.palette.textSecondary)
            .margin({ top: 4 })
        }

        if (this.announcement.body) {
          Text(this.announcement.body)
            .fontSize(body.size).lineHeight(22).fontColor(this.palette.textSecondary)
            .margin({ top: 8 })
        }

        if (this.announcement.items && this.announcement.items.length > 0) {
          Column({ space: 12 }) {
            ForEach(this.announcement.items.slice(0, 3), (it: AnnouncementHighlight) => {
              Row({ space: 12 }) {
                IconTile({ symbol: announcementSymbol(it.icon), tone: 'neutral', tileSize: 32, palette: this.palette })
                Column({ space: 2 }) {
                  Text(it.title).fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                  Text(it.detail).fontSize(caption.size).lineHeight(17).fontColor(this.palette.textSecondary)
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              }.width('100%').alignItems(VerticalAlign.Top)
            }, (it: AnnouncementHighlight) => it.title)
          }.width('100%').margin({ top: 16 })
        }

        if (this.isImportant()) {
          Text('此公告只显示一次，之后可在「设置 → 公告」里再看。')
            .fontSize(caption.size).fontColor(this.palette.textMuted)
            .margin({ top: 12 })
          Column({ space: 8 }) {
            Button(this.announcement.primaryLabel, { type: ButtonType.Normal })
              .width('100%').height(42).fontSize(body.size).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
              .borderRadius(Radius.md)
              .onClick(() => this.onPrimary())
            Button(this.announcement.secondaryLabel, { type: ButtonType.Normal })
              .width('100%').height(42).fontSize(body.size).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.textPrimary).backgroundColor(this.palette.bgSubtle)
              .borderRadius(Radius.md)
              .onClick(() => this.onSecondary())
          }.width('100%').margin({ top: 18 })
        } else {
          Row({ space: 8 }) {
            Button(this.announcement.primaryLabel, { type: ButtonType.Normal })
              .layoutWeight(1).height(42).fontSize(body.size).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
              .borderRadius(Radius.md)
              .onClick(() => this.onPrimary())
            Button(this.announcement.secondaryLabel, { type: ButtonType.Normal })
              .layoutWeight(1).height(42).fontSize(body.size).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.textPrimary).backgroundColor(this.palette.bgSubtle)
              .borderRadius(Radius.md)
              .onClick(() => this.onSecondary())
          }.width('100%').margin({ top: 18 })
        }
      }
      .width('90%')
      .constraintSize({ maxWidth: 360 })
      .padding(20)
      .alignItems(HorizontalAlign.Start)
      .backgroundColor(this.palette.bgElevated)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.xl })
      .shadow(cardShadow(this.palette))
      .systemMaterial(surfaceSystemMaterial(this.immersiveMaterial, this.palette.bgCanvas === '#0E0E10'))
    }
    .width('100%').height('100%')
    .id('subpulse-announcement-popup')
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}
