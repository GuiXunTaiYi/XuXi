import { Subscription } from './types';

export interface SubscriptionIconRef {
  subscriptionId: string;
  filename: string;
}

export function isCustomIconFilename(filename: string): boolean {
  return typeof filename === 'string' && filename.length === 40 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/.test(filename);
}

export function sanitizeSubscriptionIcons(files: SubscriptionIconRef[] | undefined,
  subscriptions: Subscription[]): SubscriptionIconRef[] {
  if (!Array.isArray(files)) return [];
  const activeIds = new Set(subscriptions.filter((sub) => !sub.deletedAtUtc).map((sub) => sub.id));
  const kept = new Map<string, SubscriptionIconRef>();
  for (const row of files) {
    if (row && activeIds.has(row.subscriptionId) && isCustomIconFilename(row.filename)) {
      kept.set(row.subscriptionId, { subscriptionId: row.subscriptionId, filename: row.filename });
    }
  }
  return Array.from(kept.values());
}

export function subscriptionIconFile(files: SubscriptionIconRef[] | undefined, id: string): string {
  return files?.find((row) => row.subscriptionId === id)?.filename ?? '';
}
