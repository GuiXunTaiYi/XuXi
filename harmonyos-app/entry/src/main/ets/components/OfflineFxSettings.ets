import { FxRate } from '../core/types';
import { isValidLocalDate } from '../core/localDate';
import { isSafeManualFxRate, isValidCurrencyCode } from '../core/money';
import { fxRateKey } from '../core/fxBackfill';
import { LIGHT, Palette, Radius, Spacing, body, caption } from '../theme/Tokens';
import { line } from './Ui';

@Component
export struct OfflineFxSettings {
  @Prop palette: Palette = LIGHT;
  @Prop rates: FxRate[] = [];
  @Prop today: string = '';
  @Prop displayCurrency: string = 'CNY';
  @State base: string = '';
  @State quote: string = '';
  @State date: string = '';
  @State value: string = '';
  @State editing: FxRate | null = null;
  @State busy: boolean = false;
  @State message: string = '';
  @State invalid: boolean = false;
  changeRate: (previous: FxRate | null, next: FxRate | null) => Promise<void> = async () => {};
  resetRates: () => Promise<void> = async () => {};

  aboutToAppear(): void {
    this.edit(null);
  }

  private edit(rate: FxRate | null): void {
    this.editing = rate;
    this.base = rate?.baseCurrency ?? '';
    this.quote = rate?.quoteCurrency ?? this.displayCurrency;
    this.date = rate?.effectiveDate ?? this.today;
    this.value = rate?.rateDecimalStr ?? '';
    this.message = '';
    this.invalid = false;
  }

  private save(remove: boolean): void {
    const previous = this.editing;
    let next: FxRate | null = null;
    if (!remove) {
      const base = this.base.trim().toUpperCase();
      const quote = this.quote.trim().toUpperCase();
      const date = this.date.trim();
      const value = this.value.trim();
      if (!isValidCurrencyCode(base) || !isValidCurrencyCode(quote) || base === quote || !isValidLocalDate(date)) {
        this.invalid = true;
        this.message = '请输入不同的三字母币种和有效的生效日期。';
        return;
      }
      if (!isSafeManualFxRate(value, base, quote)) {
        this.invalid = true;
        this.message = '汇率须大于 0 且不超过 100 万，最多 6 位小数，并须在该币种对的安全折算范围内。';
        return;
      }
      next = { baseCurrency: base, quoteCurrency: quote, effectiveDate: date, rateDecimalStr: value, source: 'manual' };
    } else if (!previous) {
      return;
    }
    this.persist(() => this.changeRate(previous, next), remove ? '汇率已删除' : '汇率已保存', '汇率保存失败，请重试。');
  }

  private confirmReset(): void {
    this.getUIContext().showAlertDialog({
      title: '恢复默认参考汇率？',
      message: '将清除所有手动汇率，其余账本数据会保留。',
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: {
        value: '恢复',
        action: () => { this.persist(() => this.resetRates(), '已恢复默认参考汇率', '恢复默认参考汇率失败，请重试。'); }
      }
    });
  }

  private async persist(action: () => Promise<void>, success: string, failure: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.message = '';
    try {
      await action();
      this.edit(null);
      this.message = success;
    } catch (_) {
      this.invalid = true;
      this.message = failure;
    } finally {
      this.busy = false;
    }
  }

  build() {
    Column({ space: 12 }) {
      Text('使用内置参考汇率，可手动覆盖。同一方向按折算日选择最近生效的手动汇率。')
        .fontSize(caption.size).lineHeight(18).fontColor(this.palette.textSecondary)

      Column({ space: 10 }) {
        Text(this.editing ? '编辑手动汇率' : '添加手动汇率')
          .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
        Row({ space: 8 }) {
          TextInput({ text: this.base, placeholder: '原币，例如 USD' })
            .maxLength(3).layoutWeight(1).accessibilityText('原币').onChange((v: string) => { this.base = v; })
          Text('→').fontColor(this.palette.textMuted)
          TextInput({ text: this.quote, placeholder: '目标币种' })
            .maxLength(3).layoutWeight(1).accessibilityText('目标币种').onChange((v: string) => { this.quote = v; })
        }.width('100%')
        TextInput({ text: this.value, placeholder: '1 原币可兑换的目标币金额' })
          .maxLength(64).type(InputType.NUMBER_DECIMAL).accessibilityText('汇率')
          .onChange((v: string) => { this.value = v; })
        Text('生效日期').fontSize(caption.size).fontColor(this.palette.textSecondary)
        TextInput({ text: this.date, placeholder: 'YYYY-MM-DD' })
          .maxLength(10).accessibilityText('生效日期').onChange((v: string) => { this.date = v; })

        Row({ space: 8 }) {
          Button('保存汇率').layoutWeight(1).backgroundColor(this.palette.accentPrimary)
            .fontColor(this.palette.accentOnPrimary).onClick(() => { this.save(false); })
          if (this.editing) {
            Button('取消编辑').backgroundColor(this.palette.bgSubtle).fontColor(this.palette.textPrimary)
              .onClick(() => this.edit(null))
            Button('删除').backgroundColor(this.palette.bgSubtle).fontColor(this.palette.textPrimary)
              .onClick(() => { this.save(true); })
          }
        }.width('100%')
        if (this.message) {
          Text(this.message).fontSize(caption.size)
            .fontColor(this.invalid ? this.palette.statusDanger : this.palette.textSecondary)
        }
      }
      .width('100%').alignItems(HorizontalAlign.Start).padding(Spacing.cardPad)
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .enabled(!this.busy)

      if (this.rates.length > 0) {
        Button('恢复默认参考汇率').fontSize(caption.size).backgroundColor(this.palette.bgSubtle)
          .fontColor(this.palette.textPrimary).enabled(!this.busy).onClick(() => this.confirmReset())
        Column() {
          ForEach(this.rates, (rate: FxRate, index: number) => {
            if (index > 0) line(this.palette)
            Row({ space: 8 }) {
              Column({ space: 3 }) {
                Text(`1 ${rate.baseCurrency} = ${rate.rateDecimalStr} ${rate.quoteCurrency}`)
                  .fontSize(body.size).fontColor(this.palette.textPrimary)
                Text(`${rate.effectiveDate} 生效`).fontSize(caption.size).fontColor(this.palette.textMuted)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              Button('编辑').fontSize(caption.size).backgroundColor(this.palette.bgSubtle)
                .fontColor(this.palette.textPrimary).onClick(() => this.edit(rate))
            }.width('100%').padding(Spacing.cardPad)
          }, (rate: FxRate) => fxRateKey(rate.baseCurrency, rate.quoteCurrency, rate.effectiveDate))
        }
        .width('100%').backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg }).enabled(!this.busy)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
