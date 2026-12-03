import { vibrator } from '@kit.SensorServiceKit';

/**
 * Restrained HarmonyOS native haptic feedback adapter (API 26).
 * Uses discrete preset effects on the 'touch' channel only — never 'alarm'
 * or continuous drag spam — and silently degrades if unavailable.
 */

let hapticsEnabled: boolean = false;
let hapticsForeground: boolean = true;
const supportCache: Map<string, boolean> = new Map<string, boolean>();

export function setHapticsEnabled(enabled: boolean): void {
  hapticsEnabled = enabled;
}

export function setHapticsForeground(visible: boolean): void {
  hapticsForeground = visible;
}

export function isHapticsEnabled(): boolean {
  return hapticsEnabled;
}

function isSupported(effectId: string): boolean {
  const cached = supportCache.get(effectId);
  if (cached !== undefined) return cached;
  try {
    const info = vibrator.getEffectInfoSync(effectId);
    const ok = info.isEffectSupported === true;
    supportCache.set(effectId, ok);
    return ok;
  } catch (_) {
    return false;
  }
}

function firePreset(effectId: string): void {
  if (!hapticsEnabled || !hapticsForeground) return;
  try {
    let target = '';
    if (isSupported(effectId)) {
      target = effectId;
    } else if (isSupported(vibrator.EffectId.EFFECT_CLOCK_TIMER)) {
      target = vibrator.EffectId.EFFECT_CLOCK_TIMER;
    }
    if (!target) return;
    vibrator.startVibration(
      { type: 'preset', effectId: target, count: 1 },
      { usage: 'touch' }
    ).catch(() => {});
  } catch (_) {
    // Device may have haptics disabled or unsupported; ignore safely.
  }
}

export function hapticTap(): void {
  firePreset(vibrator.HapticFeedback.EFFECT_SOFT);
}

export function hapticSuccess(): void {
  firePreset(vibrator.HapticFeedback.EFFECT_NOTICE_SUCCESS);
}

export function hapticWarn(): void {
  firePreset(vibrator.HapticFeedback.EFFECT_NOTICE_WARNING);
}
