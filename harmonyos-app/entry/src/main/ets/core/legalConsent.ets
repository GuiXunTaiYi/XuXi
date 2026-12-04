import { EDITION_NAME } from './edition';

export const OFFLINE_POLICY_VERSION = '2026-12-03';

export function needsOfflinePrivacyConsent(acceptedVersion: string, storeOffline: boolean): boolean {
  return storeOffline && acceptedVersion !== OFFLINE_POLICY_VERSION;
}

export function hasAcceptedOfflinePrivacy(acceptedVersion: string, storeOffline: boolean): boolean {
  return !needsOfflinePrivacyConsent(acceptedVersion, storeOffline);
}

export type LegalDocumentId = 'agreement' | 'privacy' | 'licenses';

export interface LegalSection {
  heading: string;
  body: string;
}

export interface LegalDocument {
  title: string;
  sections: LegalSection[];
}

export const OFFLINE_CONSENT_SUMMARY = `${EDITION_NAME} 是单机订阅账本。账本和设置保存在本机，应用不会联网、上传数据或进行使用追踪。系统日历、提醒和触感反馈按需使用。请阅读《用户协议》和《隐私声明》后选择是否同意。`;

const AGREEMENT: LegalDocument = {
  title: '用户协议',
  sections: [
    { heading: '软件用途', body: `${EDITION_NAME} 用于在本机记录订阅、价格和付款，查看续费日期并设置提醒。应用不会为您购买、续费、取消订阅或执行扣款。` },
    { heading: '预计扣款', body: '「预计扣款」依据您录入的价格、账期及可用参考汇率推算，仅供记账参考。实际扣款金额、时间和状态以服务商账单及支付凭证为准。' },
    { heading: '备份与恢复', body: '请自行定期导出、核对并妥善保存 JSON 备份，尤其在换机、清除数据或卸载前。日历 .ics 文件供导入日历使用。自定义图标的图片文件不随 JSON 备份导出，请另行保存原图。' },
    { heading: '开源许可', body: '项目原创源码按 MIT 许可证发布，随源码提供的 LICENSE 文件载有完整条款。第三方组件各自适用原许可，可在应用内查看《第三方开源许可说明》。' }
  ]
};

const PRIVACY: LegalDocument = {
  title: '隐私声明',
  sections: [
    { heading: '离线运行', body: `${EDITION_NAME} 不申请 ohos.permission.INTERNET，不连接任何服务器。应用不要求注册或登录，不包含广告、分析 SDK 或使用追踪，不上传账本和其他个人信息。` },
    { heading: '本机存储', body: '应用在设备沙箱内使用 SQLite、Preferences 和本地文件，保存订阅、价格版本、手动汇率、实付记录、自定义图标、卡片配置及快照、外观和同意的政策版本。桌面卡片由本机系统展示，可能在桌面上显示订阅名称、金额或日期。' },
    { heading: '可选系统功能', body: '当您启用系统日历提醒时，应用按需申请 READ_CALENDAR 和 WRITE_CALENDAR，用于查询和维护该应用创建的订阅提醒日历。PUBLISH_AGENT_REMINDER 用于检查并撤销旧版留下的本应用代理提醒，当前续费提醒由系统日历排程。VIBRATE 用于启用触感反馈后的振动。拒绝权限或系统功能不可用时，相关系统提醒或触感反馈可能不可用，仍可使用本机账本和应用内提醒。' },
    { heading: '主动导出与恢复', body: '您可以通过系统文件选择器自行保存 JSON 账本备份和 .ics 日历文件，也可选择 JSON 文件恢复。导出文件包含相应账本或日历内容，文件的位置及后续分享由您决定。' },
    { heading: '管理与删除', body: '您可以在应用内修改记录、关闭系统功能，或清空订阅、价格版本、汇率、实付及其附属记录和自定义图标。应用内清空会保留外观和同意状态。在系统设置中清除应用数据或卸载，可移除应用沙箱内的数据和同意状态。已导出的文件或手动导入其他日历的事件，请在对应位置自行删除。' },
    { heading: '声明更新', body: '政策版本更新后，应用会在下次启动时重新展示声明和协议，由您选择是否同意。' }
  ]
};

const LICENSES: LegalDocument = {
  title: '第三方开源许可说明',
  sections: [
    { heading: 'Inter 与 JetBrains Mono', body: '项目的 Web 版本使用 Inter 和 JetBrains Mono 字体，两者采用 SIL Open Font License 1.1。此 HarmonyOS 应用使用系统字体。' },
    { heading: 'Lobe Icons Static SVG', body: '部分订阅品牌图标来自 Lobe Icons Static SVG 1.107.0，采用 MIT 许可证。\n\n' +
      'Copyright (c) 2023 LobeHub\n\n' +
      'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated ' +
      'documentation files (the "Software"), to deal in the Software without restriction, including without limitation ' +
      'the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to ' +
      'permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\n' +
      'The above copyright notice and this permission notice shall be included in all copies or substantial portions ' +
      'of the Software.\n\n' +
      'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED ' +
      'TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL ' +
      'THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF ' +
      'CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER ' +
      'DEALINGS IN THE SOFTWARE.' },
    { heading: 'Simple Icons', body: '部分图标来自 Simple Icons 16.0.0。项目采用 CC0 1.0，具体品牌标识仍受权利人的使用条款约束。' },
    { heading: '商标与独立性', body: `${EDITION_NAME} 是独立工具。文中及模板中的品牌名称、商标和图标仅用于识别订阅服务，权利归各自所有者。应用与所列服务商无关联，也未获得其赞助或背书。项目随附的 THIRD_PARTY_NOTICES.md 载有第三方归属说明。` }
  ]
};

export function offlineLegalDocument(id: LegalDocumentId): LegalDocument {
  if (id === 'agreement') return AGREEMENT;
  if (id === 'licenses') return LICENSES;
  return PRIVACY;
}
