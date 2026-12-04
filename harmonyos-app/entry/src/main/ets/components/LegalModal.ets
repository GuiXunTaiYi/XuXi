import { EDITION_NAME } from '../core/edition';
import {
  LegalDocumentId, LegalSection, OFFLINE_CONSENT_SUMMARY, OFFLINE_POLICY_VERSION, offlineLegalDocument
} from '../core/legalConsent';
import { LIGHT, Palette, Radius, Spacing, body, caption, cardTitle, title } from '../theme/Tokens';
import { TypographyModifier, cardShadow } from './Ui';

@Component
export struct LegalModal {
  @Prop palette: Palette = LIGHT;
  @Prop document: LegalDocumentId | '' = '';
  @Prop firstLaunch: boolean = false;
  @Prop error: string = '';
  @Prop exiting: boolean = false;
  onRead: (document: LegalDocumentId) => void = () => {};
  onAgree: () => void = () => {};
  onDecline: () => void = () => {};
  onBack: () => void = () => {};

  @Builder
  documentLink(document: LegalDocumentId) {
    Button(`《${offlineLegalDocument(document).title}》`, { type: ButtonType.Normal })
      .width('100%').constraintSize({ minHeight: 44 }).fontSize(body.size)
      .fontColor(this.palette.accentPrimary).backgroundColor(this.palette.bgSubtle)
      .borderRadius(Radius.md).enabled(!this.exiting)
      .onClick(() => this.onRead(document))
  }

  @Builder
  consentSummary() {
    Scroll() {
      Column({ space: Spacing.itemGap }) {
        Text(`${EDITION_NAME} 用户协议与隐私声明`)
          .attributeModifier(new TypographyModifier(title, this.palette.textPrimary))
        Text(OFFLINE_CONSENT_SUMMARY)
          .attributeModifier(new TypographyModifier(body, this.palette.textSecondary))
        this.documentLink('agreement')
        this.documentLink('privacy')
        if (this.error.length > 0) {
          Text(this.error).attributeModifier(new TypographyModifier(body, this.palette.statusDanger))
        }
        Button('同意并继续', { type: ButtonType.Normal })
          .width('100%').constraintSize({ minHeight: 48 }).fontSize(body.size)
          .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
          .borderRadius(Radius.md).enabled(!this.exiting)
          .onClick(() => this.onAgree())
        Button('暂不同意（退出）', { type: ButtonType.Normal })
          .width('100%').constraintSize({ minHeight: 44 }).fontSize(body.size)
          .fontColor(this.palette.textPrimary).backgroundColor(this.palette.bgSubtle)
          .borderRadius(Radius.md).enabled(!this.exiting)
          .onClick(() => this.onDecline())
      }.width('100%').alignItems(HorizontalAlign.Start).padding(Spacing.cardPad)
    }.width('100%').constraintSize({ maxHeight: '88%' }).scrollBar(BarState.Auto)
  }

  @Builder
  reader(document: LegalDocumentId) {
    Column({ space: Spacing.itemGap }) {
      Text(`《${offlineLegalDocument(document).title}》`)
        .attributeModifier(new TypographyModifier(title, this.palette.textPrimary))
      Text(`政策版本 ${OFFLINE_POLICY_VERSION}`)
        .attributeModifier(new TypographyModifier(caption, this.palette.textMuted))
      Scroll() {
        Column({ space: Spacing.itemGap }) {
          ForEach(offlineLegalDocument(document).sections, (section: LegalSection) => {
            Column({ space: 4 }) {
              Text(section.heading).attributeModifier(new TypographyModifier(cardTitle, this.palette.textPrimary))
              Text(section.body).attributeModifier(new TypographyModifier(body, this.palette.textSecondary))
            }.width('100%').alignItems(HorizontalAlign.Start)
          }, (section: LegalSection) => section.heading)
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto).align(Alignment.TopStart)
      Button(this.firstLaunch ? '返回同意页' : '关闭', { type: ButtonType.Normal })
        .width('100%').constraintSize({ minHeight: 44 }).fontSize(body.size)
        .fontColor(this.palette.textPrimary).backgroundColor(this.palette.bgSubtle)
        .borderRadius(Radius.md).onClick(() => this.onBack())
    }.width('100%').height('88%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Row()
        .width('100%').height('100%').backgroundColor(this.palette.overlay)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        .hitTestBehavior(HitTestMode.Block)
      Column() {
        if (this.document !== '') {
          this.reader(this.document)
        } else {
          this.consentSummary()
        }
      }
      .width('92%').constraintSize({ maxWidth: 500 })
      .backgroundColor(this.palette.bgElevated)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.xl })
      .clip(true).shadow(cardShadow(this.palette))
    }
    .width('100%').height('100%').id(this.firstLaunch ? 'offline-consent-gate' : 'offline-legal-reader')
  }
}
