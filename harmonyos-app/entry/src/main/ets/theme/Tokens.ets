// Mirrors web-verify/design/tokens.json v1.3.0. ArkUI lengths use vp and fp.
export type ThemeMode = 'system' | 'light' | 'dark';

export interface Palette {
  bgCanvas: string;
  bgSurface: string;
  bgSubtle: string;
  bgElevated: string;
  borderDefault: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accentPrimary: string;
  accentOnPrimary: string;
  statusPositive: string;
  statusPositiveBg: string;
  statusWarning: string;
  statusWarningBg: string;
  statusDanger: string;
  statusDangerBg: string;
  statusInfo: string;
  statusInfoBg: string;
  seasonLine: string;
  springWashA: string;
  springWashB: string;
  springWashC: string;
  springAccent: string;
  summerWashA: string;
  summerWashB: string;
  summerWashC: string;
  summerAccent: string;
  autumnWashA: string;
  autumnWashB: string;
  autumnWashC: string;
  autumnAccent: string;
  winterWashA: string;
  winterWashB: string;
  winterWashC: string;
  winterAccent: string;
  overlay: string;
  focusRing: string;
  deviceFrame: string;
  desktopBackdrop: string;
}
export const LIGHT: Palette = {
  bgCanvas: '#F7F7F5',
  bgSurface: '#FFFFFF',
  bgSubtle: '#EFEFED',
  bgElevated: '#FFFFFF',
  borderDefault: '#E5E5E0',
  borderStrong: '#D0D0C8',
  textPrimary: '#141413',
  textSecondary: '#5C5C57',
  textMuted: '#8C8C85',
  accentPrimary: '#18181B',
  accentOnPrimary: '#FFFFFF',
  statusPositive: '#15803D',
  statusPositiveBg: '#ECFDF3',
  statusWarning: '#B45309',
  statusWarningBg: '#FEF3C7',
  statusDanger: '#B91C1C',
  statusDangerBg: '#FEE2E2',
  statusInfo: '#1D4ED8',
  statusInfoBg: '#EFF6FF',
  seasonLine: 'rgba(90, 84, 78, 0.55)',
  springWashA: 'rgba(238, 186, 168, 0.55)',
  springWashB: 'rgba(182, 206, 176, 0.50)',
  springWashC: 'rgba(244, 226, 176, 0.45)',
  springAccent: '#C9826E',
  summerWashA: 'rgba(160, 204, 214, 0.55)',
  summerWashB: 'rgba(186, 210, 234, 0.50)',
  summerWashC: 'rgba(246, 214, 160, 0.50)',
  summerAccent: '#5E97A6',
  autumnWashA: 'rgba(232, 196, 138, 0.55)',
  autumnWashB: 'rgba(224, 170, 140, 0.42)',
  autumnWashC: 'rgba(196, 196, 150, 0.40)',
  autumnAccent: '#B8923F',
  winterWashA: 'rgba(184, 204, 226, 0.55)',
  winterWashB: 'rgba(206, 212, 222, 0.50)',
  winterWashC: 'rgba(226, 232, 238, 0.60)',
  winterAccent: '#6C86A6',
  overlay: 'rgba(20, 20, 19, 0.32)',
  focusRing: '#2563EB',
  deviceFrame: '#D9D9D4',
  desktopBackdrop: '#E9E9E6'
};

export const DARK: Palette = {
  bgCanvas: '#0E0E10',
  bgSurface: '#17171A',
  bgSubtle: '#222226',
  bgElevated: '#1C1C20',
  borderDefault: '#2A2A30',
  borderStrong: '#3A3A42',
  textPrimary: '#F4F4F2',
  textSecondary: '#A6A6AE',
  textMuted: '#72727A',
  accentPrimary: '#F4F4F2',
  accentOnPrimary: '#0E0E10',
  statusPositive: '#4ADE80',
  statusPositiveBg: '#052E16',
  statusWarning: '#FBBF24',
  statusWarningBg: '#451A03',
  statusDanger: '#F87171',
  statusDangerBg: '#450A0A',
  statusInfo: '#60A5FA',
  statusInfoBg: '#172554',
  seasonLine: 'rgba(235, 232, 226, 0.42)',
  springWashA: 'rgba(200, 130, 110, 0.28)',
  springWashB: 'rgba(120, 150, 115, 0.26)',
  springWashC: 'rgba(190, 165, 105, 0.20)',
  springAccent: '#E3A894',
  summerWashA: 'rgba(90, 140, 155, 0.30)',
  summerWashB: 'rgba(100, 130, 170, 0.26)',
  summerWashC: 'rgba(190, 160, 100, 0.22)',
  summerAccent: '#8CC0CC',
  autumnWashA: 'rgba(180, 140, 80, 0.30)',
  autumnWashB: 'rgba(170, 110, 85, 0.24)',
  autumnWashC: 'rgba(130, 130, 90, 0.22)',
  autumnAccent: '#D9B565',
  winterWashA: 'rgba(100, 125, 160, 0.30)',
  winterWashB: 'rgba(120, 128, 145, 0.24)',
  winterWashC: 'rgba(170, 185, 205, 0.18)',
  winterAccent: '#A9BEDA',
  overlay: 'rgba(0, 0, 0, 0.6)',
  focusRing: '#60A5FA',
  deviceFrame: '#2E2E34',
  desktopBackdrop: '#08080A'
};

export interface TypeStyle { size: number; lineHeight: number; weight: number; letterSpacing: number; }
export const display: TypeStyle = { size: 32, lineHeight: 38, weight: 700, letterSpacing: -0.8 };
export const title: TypeStyle = { size: 20, lineHeight: 28, weight: 600, letterSpacing: -0.3 };
export const cardTitle: TypeStyle = { size: 15, lineHeight: 22, weight: 600, letterSpacing: -0.075 };
export const body: TypeStyle = { size: 14, lineHeight: 20, weight: 400, letterSpacing: 0 };
export const caption: TypeStyle = { size: 12, lineHeight: 16, weight: 500, letterSpacing: 0 };
export const micro: TypeStyle = { size: 11, lineHeight: 14, weight: 500, letterSpacing: 0.11 };
export const fontSans = 'HarmonyOS Sans';
export const fontMono = 'monospace';
export const fontVariant = 'tnum';

export class Radius {
  static readonly sm: number = 8;
  static readonly md: number = 12;
  static readonly lg: number = 16;
  static readonly xl: number = 22;
  static readonly device: number = 48;
  static readonly full: number = 9999;
}

export class Spacing {
  static readonly pageX: number = 16;
  static readonly cardPad: number = 16;
  static readonly sectionGap: number = 16;
  static readonly itemGap: number = 10;
}

export class Layout {
  static readonly viewportWidth: number = 390;
  static readonly viewportHeight: number = 844;
  static readonly tabBarHeight: number = 64;
  static readonly headerHeight: number = 52;
  static readonly fullWidthMax: number = 640;
}

export interface WidgetSize { width: number; height: number; radius: number; padX: number; padY: number; }
export const compact2x1: WidgetSize = { width: 160, height: 60, radius: 18, padX: 10, padY: 6 };
export const small2x2: WidgetSize = { width: 160, height: 160, radius: 22, padX: 14, padY: 14 };
export const medium2x4: WidgetSize = { width: 336, height: 160, radius: 22, padX: 16, padY: 16 };

export function paletteFor(mode: ThemeMode, systemDark: boolean): Palette {
  return mode === 'dark' || (mode === 'system' && systemDark) ? DARK : LIGHT;
}
