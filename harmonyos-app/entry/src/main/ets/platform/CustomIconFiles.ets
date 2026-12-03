import { fileIo, fileUri } from '@kit.CoreFileKit';
import { SubscriptionIconRef, isCustomIconFilename } from '../core/customIcon';

export function customIconDirectory(filesDir: string): string {
  return filesDir + '/custom-icons';
}

export function customIconPath(filesDir: string, filename: string): string {
  return filesDir && isCustomIconFilename(filename) ? customIconDirectory(filesDir) + '/' + filename : '';
}

export function customIconUri(filesDir: string, filename: string): string {
  const path = customIconPath(filesDir, filename);
  try {
    return path ? fileUri.getUriFromPath(path) : '';
  } catch (_) {
    return '';
  }
}

export function customIconExists(filesDir: string, filename: string): boolean {
  const path = customIconPath(filesDir, filename);
  try {
    return !!path && fileIo.statSync(path).isFile();
  } catch (_) {
    return false;
  }
}

export function deleteCustomIcon(filesDir: string, filename: string): void {
  const path = customIconPath(filesDir, filename);
  if (!path) return;
  try {
    fileIo.unlinkSync(path);
  } catch (_) {
    // Missing or temporarily inaccessible. Startup can retry orphan cleanup.
  }
}

export function cleanupOrphanIcons(filesDir: string, live: SubscriptionIconRef[]): void {
  if (!filesDir) return;
  try {
    const referenced = new Set(live.map((row) => row.filename));
    for (const filename of fileIo.listFileSync(customIconDirectory(filesDir))) {
      if (!referenced.has(filename)) deleteCustomIcon(filesDir, filename);
    }
  } catch (_) {
    // The directory is created lazily on the first upload.
  }
}
