import { SubscriptionTemplate, SUBSCRIPTION_TEMPLATES } from './templates';
import { STORE_OFFLINE } from './edition';

export const CUSTOM_TEMPLATE = SUBSCRIPTION_TEMPLATES.find((template) => template.key === 'custom') as SubscriptionTemplate;

export const CUSTOM_RELAY_TEMPLATE = SUBSCRIPTION_TEMPLATES.find((template) => template.key === 'custom-relay') as SubscriptionTemplate;

const EXCLUDED_STORE_TEMPLATES = new Set<string>([
  'icloud-plus-50gb', 'netflix-standard', 'youtube-premium', 'spotify-premium'
]);

export function browseSubscriptionTemplates(query: string, storeOffline: boolean = STORE_OFFLINE): SubscriptionTemplate[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word.length > 0);
  return SUBSCRIPTION_TEMPLATES.filter((template) => {
    if (template.key === 'custom' || template.key === 'custom-relay') return false;
    if (storeOffline && EXCLUDED_STORE_TEMPLATES.has(template.key)) return false;
    const searchable = (template.name + ' ' + template.vendor + ' ' + template.key).toLowerCase();
    return words.every((word) => searchable.includes(word));
  });
}
