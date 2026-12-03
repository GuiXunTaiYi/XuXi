import { STORE_OFFLINE } from './edition';

export type TabKey = 'today' | 'subs' | 'usage' | 'settings';
export type UsageGuideSource = 'toggle' | 'usage' | 'settings';

export function visibleTabKeys(usageEnabled: boolean, storeOffline: boolean = STORE_OFFLINE): TabKey[] {
  return usageEnabled && !storeOffline ? ['today', 'subs', 'usage', 'settings'] : ['today', 'subs', 'settings'];
}

export function tabIndexOf(key: TabKey, usageEnabled: boolean): number {
  return visibleTabKeys(usageEnabled).indexOf(key);
}

export function tabKeyAt(index: number, usageEnabled: boolean): TabKey | undefined {
  const keys = visibleTabKeys(usageEnabled);
  return Number.isInteger(index) && index >= 0 && index < keys.length ? keys[index] : undefined;
}

export function visiblePage(key: TabKey, usageEnabled: boolean, storeOffline: boolean = STORE_OFFLINE): TabKey {
  return key === 'usage' && (!usageEnabled || storeOffline) ? 'today' : key;
}

export function resolveUsageTabEnabled(saved: boolean | undefined, hasRelay: boolean): boolean {
  if (STORE_OFFLINE) return false;
  return typeof saved === 'boolean' ? saved : hasRelay;
}

export function shouldShowUsageGuide(
  source: UsageGuideSource, enabled: boolean, seen: boolean | undefined, hasRelay: boolean,
  storeOffline: boolean = STORE_OFFLINE
): boolean {
  if (storeOffline) return false;
  if (source === 'settings') return enabled;
  if (seen === true || hasRelay) return false;
  return source === 'toggle' ? !enabled : enabled;
}
