import { STORE_OFFLINE } from '../core/edition';
import { DecisionState, ReminderSchedule, Subscription, SubscriptionStatus, SubscriptionTerm } from '../core/types';
import { isRestrictedDirectOpenUrl } from '../core/backup';
import { diffDays } from '../core/localDate';
import { formatMinor } from '../core/money';
import { termsFor } from '../core/terms';
import { formatUtcOffset } from '../core/timezone';
import { Palette, LIGHT, Radius, Spacing, body, caption, cardTitle, micro } from '../theme/Tokens';
import {
  AmountText, DecisionControl, StatusBadge, SubscriptionIcon, cardShadow, categoryLabel, fmtCycle, fmtDateShort,
  fmtInstantShort, fmtRelativeDays, line, reminderLabel, reminderTone, statusLabel
} from '../components/Ui';

@Component
export struct SubscriptionDetail {
  @Prop palette: Palette = LIGHT;
  @Prop subscription: Subscription;
  @Prop iconUri: string = '';
  @Prop terms: SubscriptionTerm[] = [];
  @Prop reminders: ReminderSchedule[] = [];
  @Prop today: string = '';
  @Prop displayZone: string = 'Asia/Shanghai';
  back: () => void = () => {};
  edit: () => void = () => {};
  setStatus: (status: SubscriptionStatus) => void = () => {};
  remove: () => void = () => {};
  link: (uri: string) => void = () => {};
  decide: (id: string, state: DecisionState) => void = () => {};

  private subTerms(): SubscriptionTerm[] {
    return termsFor(this.subscription.id, this.terms);
  }

  private currentTerm(): SubscriptionTerm | null {
    const list = this.subTerms();
    if (list.length === 0) return null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].effectiveFromLocalDate <= this.subscription.nextRenewalLocalDate) return list[i];
    }
    return list[0];
  }

  @Builder
  kvRow(k: string, v: string, muted: boolean = false) {
    Row({ space: 12 }) {
      Text(k).fontSize(caption.size).fontColor(this.palette.textMuted)
      Text(v)
        .fontSize(body.size).fontColor(muted ? this.palette.textMuted : this.palette.textPrimary)
        .fontFeature('tnum 1').textAlign(TextAlign.End).layoutWeight(1)
    }
    .width('100%')
    .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 11, bottom: 11 })
  }

  build() {
    Column({ space: Spacing.sectionGap }) {
      // Back bar
      Row({ space: 8 }) {
        Row({ space: 4 }) {
          SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(16).fontColor([this.palette.textPrimary])
          Text('订阅').fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
        }
        .padding({ left: 8, right: 12, top: 6, bottom: 6 })
        .backgroundColor(this.palette.bgSubtle)
        .borderRadius(Radius.full)
        .onClick(() => this.back())

        Blank()

        Button('编辑', { type: ButtonType.Normal })
          .height(34).fontSize(caption.size).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.textPrimary).backgroundColor(this.palette.bgSubtle)
          .borderRadius(Radius.full).padding({ left: 14, right: 14 })
          .onClick(() => this.edit())
      }.width('100%')

      // Hero header (matching Claude SubscriptionDetail)
      Column({ space: 6 }) {
        SubscriptionIcon({ name: this.subscription.name, category: this.subscription.category, imageUri: this.iconUri,
          dim: this.subscription.status !== 'active', tileSize: 48, markSize: 24, palette: this.palette })
        Text(this.subscription.name)
          .fontSize(26).lineHeight(32).fontWeight(FontWeight.Bold).letterSpacing(-0.5)
          .fontColor(this.palette.textPrimary)

        Row({ space: 6 }) {
          StatusBadge({
            label: statusLabel(this.subscription.status),
            tone: this.subscription.status === 'active' ? 'positive' : 'neutral',
            palette: this.palette
          })
          StatusBadge({ label: categoryLabel(this.subscription.category), tone: 'outline', palette: this.palette })
          if (!this.subscription.autoRenew) {
            StatusBadge({ label: '手动续费', tone: 'outline', palette: this.palette })
          }
        }

        if (this.currentTerm()) {
          Row({ space: 8 }) {
            AmountText({
              minor: (this.currentTerm() as SubscriptionTerm).amountMinor,
              currency: (this.currentTerm() as SubscriptionTerm).currency,
              amountSize: 'display',
              palette: this.palette
            })
            Text(fmtCycle((this.currentTerm() as SubscriptionTerm).cycleUnit,
              (this.currentTerm() as SubscriptionTerm).cycleInterval))
              .fontSize(body.size).fontColor(this.palette.textMuted).margin({ bottom: 4 })
          }.alignItems(VerticalAlign.Bottom).margin({ top: 4 })
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 4, right: 4 })

      // 1. Decision Card
      Column({ space: 8 }) {
        Text('取消决策').fontSize(caption.size).fontColor(this.palette.textSecondary).padding({ left: 4 })
        Column({ space: 12 }) {
          DecisionControl({
            value: this.subscription.decisionState,
            compact: false,
            palette: this.palette,
            onChange: (next: DecisionState) => this.decide(this.subscription.id, next)
          })

          Row() {
            Text('最后可取消日').fontSize(caption.size).fontColor(this.palette.textMuted).layoutWeight(1)
            if (this.subscription.cancelByLocalDate) {
              Text(`${fmtDateShort(this.subscription.cancelByLocalDate, this.today)} · ${fmtRelativeDays(diffDays(this.today, this.subscription.cancelByLocalDate))}`)
                .fontSize(caption.size).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
            } else {
              StatusBadge({ label: '截止日未知', tone: 'neutral', palette: this.palette })
            }
          }.width('100%')

          if (STORE_OFFLINE && this.subscription.cancelActionUrl) {
            Text(this.subscription.cancelActionUrl)
              .fontSize(caption.size).fontColor(this.palette.textMuted).copyOption(CopyOptions.LocalDevice)
          } else if (this.subscription.cancelActionUrl && isRestrictedDirectOpenUrl(this.subscription.cancelActionUrl)) {
            Text('为保护账号安全，已禁止从手机直接跳转 Claude 官网，请在隔离环境手动处理。')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          } else if (this.subscription.cancelActionUrl) {
            Row({ space: 6 }) {
              Text('前往退订页面').fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
              SymbolGlyph($r('sys.symbol.link')).fontSize(13).fontColor([this.palette.textSecondary])
            }
            .width('100%').height(40).justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
            .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
            .onClick(() => this.link(this.subscription.cancelActionUrl ?? ''))
          } else {
            Text(this.subscription.name.toLowerCase().includes('claude')
              ? '已关闭直接官网跳转以保护账号安全'
              : '未填写退订入口链接')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }
        }
        .width('100%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .shadow(cardShadow(this.palette))
      }.width('100%').alignItems(HorizontalAlign.Start)

      // 2. Billing Cycle KV Card
      Column({ space: 8 }) {
        Text('账期').fontSize(caption.size).fontColor(this.palette.textSecondary).padding({ left: 4 })
        Column({ space: 0 }) {
          this.kvRow('下次续费',
            `${fmtDateShort(this.subscription.nextRenewalLocalDate, this.today)} · ${fmtRelativeDays(diffDays(this.today, this.subscription.nextRenewalLocalDate))}`)
          line(this.palette)
          this.kvRow('锚定日', `${this.subscription.anchorDay} 日（短月截断至月末）`)
          line(this.palette)
          this.kvRow('账单时区', `${this.subscription.billingZone} ${formatUtcOffset(this.subscription.billingZone)}`)
          line(this.palette)
          this.kvRow('精确扣款时刻',
            this.subscription.renewalAtUtc ? fmtInstantShort(this.subscription.renewalAtUtc, this.displayZone) : '未知',
            !this.subscription.renewalAtUtc)
        }
        .width('100%')
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))
      }.width('100%').alignItems(HorizontalAlign.Start)

      // 3. Price Terms Card
      Column({ space: 8 }) {
        Text('价格版本').fontSize(caption.size).fontColor(this.palette.textSecondary).padding({ left: 4 })
        Column({ space: 0 }) {
          ForEach(this.subTerms().slice().reverse(), (term: SubscriptionTerm, idx: number) => {
            if (idx > 0) line(this.palette)
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(`${formatMinor(term.amountMinor, term.currency)} ${fmtCycle(term.cycleUnit, term.cycleInterval)}`)
                  .fontSize(body.size).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
                Text(`自 ${fmtDateShort(term.effectiveFromLocalDate, this.today)} 起`)
                  .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              if (this.currentTerm()?.id === term.id) {
                StatusBadge({ label: '当前', tone: 'info', palette: this.palette })
              }
            }
            .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 11, bottom: 11 })
          }, (term: SubscriptionTerm) => term.id)
        }
        .width('100%')
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))
      }.width('100%').alignItems(HorizontalAlign.Start)

      // 5. Reminders Card
      Column({ space: 8 }) {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.bell')).fontSize(13).fontColor([this.palette.textSecondary])
          Text('提醒排程').fontSize(caption.size).fontColor(this.palette.textSecondary)
        }.padding({ left: 4 })

        Column({ space: 0 }) {
          if (this.reminders.length === 0) {
            Text(this.subscription.status !== 'active' || this.subscription.decisionState === 'cancel_confirmed'
              ? '已停止生成新的提醒'
              : this.subscription.remindOffsetsDays.length === 0 ? '未设置提醒' : '暂无未来提醒')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
              .padding(Spacing.cardPad).width('100%')
          } else {
            ForEach(this.reminders, (row: ReminderSchedule, idx: number) => {
              if (idx > 0) line(this.palette)
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(row.presentation === 'same_day_all_day' ? '今日日程（无定时提醒）' :
                    fmtInstantShort(row.fireAtUtc, this.displayZone))
                    .fontSize(body.size).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
                  Text(`${row.targetKind === 'cancel_by' ? '取消截止' : '续费'} ${fmtDateShort(row.billingOccurrence, this.today)} · ${row.offsetDays === 0 ? '当天' : `提前 ${row.offsetDays} 天`}`)
                    .fontSize(caption.size).fontColor(this.palette.textMuted)
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                StatusBadge({ label: reminderLabel(row.status), tone: reminderTone(row.status), palette: this.palette })
              }
              .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 11, bottom: 11 })
            }, (row: ReminderSchedule) => `${row.id}:${row.status}:${row.fireAtUtc}:${row.presentation}`)
          }
        }
        .width('100%')
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))
      }.width('100%').alignItems(HorizontalAlign.Start)

      // 6. Notes
      if (this.subscription.notes) {
        Column({ space: 8 }) {
          Text('备注').fontSize(caption.size).fontColor(this.palette.textSecondary).padding({ left: 4 })
          Text(this.subscription.notes)
            .fontSize(body.size).lineHeight(21).fontColor(this.palette.textSecondary)
            .width('100%').padding(Spacing.cardPad)
            .backgroundColor(this.palette.bgSurface)
            .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
            .shadow(cardShadow(this.palette))
        }.width('100%').alignItems(HorizontalAlign.Start)
      }

      // Bottom action bar (Claude Detail footer: Edit | Pause/Resume | Delete)
      Row({ space: 8 }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.square_and_pencil')).fontSize(15).fontColor([this.palette.textPrimary])
          Text('编辑').fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
        }
        .layoutWeight(1).height(44).justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
        .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
        .onClick(() => this.edit())

        Row({ space: 6 }) {
          SymbolGlyph(this.subscription.status === 'active' ? $r('sys.symbol.pause_circle') : $r('sys.symbol.play_circle'))
            .fontSize(15).fontColor([this.palette.textPrimary])
          Text(this.subscription.status === 'active' ? '暂停' : '恢复')
            .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
        }
        .height(44).padding({ left: 16, right: 16 }).justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
        .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
        .onClick(() => this.setStatus(this.subscription.status === 'active' ? 'paused' : 'active'))

        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.trash')).fontSize(16).fontColor([this.palette.statusDanger])
        }
        .width(44).height(44).borderRadius(Radius.md)
        .backgroundColor(this.palette.statusDangerBg)
        .accessibilityText('删除订阅')
        .onClick(() => this.remove())
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
