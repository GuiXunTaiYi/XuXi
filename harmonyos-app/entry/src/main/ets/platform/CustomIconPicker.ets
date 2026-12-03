import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { customIconDirectory, customIconPath, deleteCustomIcon } from './CustomIconFiles';

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;
const MAX_EDGE = 8192;
const ICON_EDGE = 256;

export async function pickCustomIcon(filesDir: string): Promise<string> {
  const options = new photoAccessHelper.PhotoSelectOptions();
  options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE;
  options.maxSelectNumber = 1;
  let selection: photoAccessHelper.PhotoSelectResult;
  try {
    selection = await new photoAccessHelper.PhotoViewPicker().select(options);
  } catch (_) {
    throw new Error('无法打开系统图库，请重试');
  }
  if (!selection.photoUris.length) return '';
  // Open the selected file after returning from the system picker callback.
  await new Promise<void>((resolve) => { setTimeout(() => resolve(), 0); });
  return await copyCustomIcon(filesDir, selection.photoUris[0]);
}

async function copyCustomIcon(filesDir: string, uri: string): Promise<string> {
  const filename = util.generateRandomUUID().toLowerCase() + '.png';
  const target = customIconPath(filesDir, filename);
  if (!target) throw new Error('无法访问应用存储');
  let picked: fileIo.File | undefined;
  let source: image.ImageSource | undefined;
  let pixels: image.PixelMap | undefined;
  let packer: image.ImagePacker | undefined;
  let output: fileIo.File | undefined;
  let complete = false;
  try {
    picked = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
    const bytes = fileIo.statSync(picked.fd).size;
    if (bytes <= 0 || bytes > MAX_BYTES) throw new Error('请选择不超过 20 MB 的图片');
    source = image.createImageSource(picked.fd);
    const info = await source.getImageInfo();
    const width = info.size.width;
    const height = info.size.height;
    if (width <= 0 || height <= 0 || width > MAX_EDGE || height > MAX_EDGE || width * height > MAX_PIXELS) {
      throw new Error('图片分辨率太高，请缩小后重试');
    }
    const scale = Math.min(1, ICON_EDGE / Math.max(width, height));
    pixels = await source.createPixelMap({
      desiredSize: { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
    });
    const directory = customIconDirectory(filesDir);
    if (!fileIo.accessSync(directory)) fileIo.mkdirSync(directory, true);
    output = fileIo.openSync(target, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
    packer = image.createImagePacker();
    await packer.packToFile(pixels, output.fd, { format: 'image/png', quality: 100 });
    fileIo.closeSync(output);
    output = undefined;
    complete = true;
    return filename;
  } catch (error) {
    if (error instanceof Error) throw error;
    throw new Error('无法读取所选图片，请选择另一张');
  } finally {
    if (output) {
      try { fileIo.closeSync(output); } catch (_) {}
    }
    if (!complete) deleteCustomIcon(filesDir, filename);
    await packer?.release().catch(() => {});
    await pixels?.release().catch(() => {});
    await source?.release().catch(() => {});
    if (picked) {
      try { fileIo.closeSync(picked); } catch (_) {}
    }
  }
}
