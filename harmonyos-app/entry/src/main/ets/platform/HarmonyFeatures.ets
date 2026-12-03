import { uiMaterial } from '@kit.ArkUI';
import { uiEffect } from '@kit.ArkGraphics2D';
import { hdsEffect } from '@kit.UIDesignKit';
import { HarmonyFeatureFlags } from '../core/types';

export interface ImmersiveProbeInfo {
  supported: boolean;
  levelLabel: string;
  stateLabel: string;
}

function levelLabelOf(level: uiMaterial.MaterialLevel): string {
  if (level === uiMaterial.MaterialLevel.EXQUISITE) return '精致档';
  if (level === uiMaterial.MaterialLevel.GENTLE) return '柔和档';
  return '流畅档';
}

function stateLabelOf(state: uiMaterial.MaterialState): string {
  if (state === uiMaterial.MaterialState.ENABLE) return '已启用';
  if (state === uiMaterial.MaterialState.DISABLE) return '已停用';
  return '系统默认';
}

let cachedProbeInfo: ImmersiveProbeInfo | null = null;
let cachedCapsuleLight: uiMaterial.Material | null = null;
let cachedCapsuleDark: uiMaterial.Material | null = null;
let cachedSurfaceLight: uiMaterial.Material | null = null;
let cachedSurfaceDark: uiMaterial.Material | null = null;
let cachedPointLightOn: uiEffect.VisualEffect | null = null;
let cachedPointLightOff: uiEffect.VisualEffect | null = null;

export function probeImmersiveMaterial(): ImmersiveProbeInfo {
  if (cachedProbeInfo !== null) return cachedProbeInfo;
  try {
    const supported = uiMaterial.isImmersiveMaterialSupported();
    const level = uiMaterial.getGlobalMaterialLevel();
    const info = uiMaterial.getMaterialInfo();
    cachedProbeInfo = {
      supported: supported,
      levelLabel: levelLabelOf(level),
      stateLabel: stateLabelOf(info.state)
    };
  } catch (_) {
    cachedProbeInfo = {
      supported: false,
      levelLabel: '标准降级',
      stateLabel: '未知'
    };
  }
  return cachedProbeInfo;
}

export function capsuleSystemMaterial(enabled: boolean, isDark: boolean): uiMaterial.Material {
  if (!enabled) return uiMaterial.Material.empty;
  if (isDark && cachedCapsuleDark !== null) return cachedCapsuleDark;
  if (!isDark && cachedCapsuleLight !== null) return cachedCapsuleLight;
  try {
    if (!probeImmersiveMaterial().supported) return uiMaterial.Material.empty;
    const mat = new uiMaterial.ImmersiveMaterial({
      style: uiMaterial.ImmersiveStyle.REGULAR,
      materialColor: isDark ? 'rgba(28, 28, 32, 0.24)' : 'rgba(255, 255, 255, 0.28)',
      applyShadow: true,
      interactive: true,
      lightEffect: {}
    });
    if (isDark) cachedCapsuleDark = mat;
    else cachedCapsuleLight = mat;
    return mat;
  } catch (_) {
    return uiMaterial.Material.empty;
  }
}

export function surfaceSystemMaterial(enabled: boolean, isDark: boolean): uiMaterial.Material {
  if (!enabled) return uiMaterial.Material.empty;
  if (isDark && cachedSurfaceDark !== null) return cachedSurfaceDark;
  if (!isDark && cachedSurfaceLight !== null) return cachedSurfaceLight;
  try {
    if (!probeImmersiveMaterial().supported) return uiMaterial.Material.empty;
    const mat = new uiMaterial.ImmersiveMaterial({
      style: uiMaterial.ImmersiveStyle.THICK,
      materialColor: isDark ? 'rgba(28, 28, 32, 0.42)' : 'rgba(255, 255, 255, 0.48)',
      applyShadow: true,
      interactive: false,
      lightEffect: {}
    });
    if (isDark) cachedSurfaceDark = mat;
    else cachedSurfaceLight = mat;
    return mat;
  } catch (_) {
    return uiMaterial.Material.empty;
  }
}

export function pointLightVisualEffect(enabled: boolean): uiEffect.VisualEffect {
  if (!enabled) {
    if (cachedPointLightOff === null) cachedPointLightOff = uiEffect.createEffect();
    return cachedPointLightOff;
  }
  if (cachedPointLightOn !== null) return cachedPointLightOn;
  try {
    cachedPointLightOn = new hdsEffect.HdsEffectBuilder()
      .pointLight({
        sourceType: hdsEffect.PointLightSourceType.SOFT,
        illuminatedType: hdsEffect.PointLightIlluminatedType.DEFAULT_FEATHERING_BORDER
      })
      .buildEffect();
    return cachedPointLightOn;
  } catch (_) {
    if (cachedPointLightOff === null) cachedPointLightOff = uiEffect.createEffect();
    return cachedPointLightOff;
  }
}

export function countActiveHarmonyFeatures(flags: HarmonyFeatureFlags, hapticsEnabled: boolean): number {
  let count = 0;
  if (flags.immersiveMaterial) count += 1;
  if (flags.pointLight) count += 1;
  if (flags.immersiveScroll) count += 1;
  if (flags.springOverscroll) count += 1;
  if (hapticsEnabled) count += 1;
  return count;
}
