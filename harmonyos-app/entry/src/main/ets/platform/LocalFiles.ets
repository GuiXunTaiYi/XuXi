import { common } from '@kit.AbilityKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { MAX_BACKUP_CHARS } from '../core/backup';

export async function pickBackup(context: common.UIAbilityContext): Promise<string | null> {
  const document = new picker.DocumentViewPicker(context);
  const options = new picker.DocumentSelectOptions();
  options.maxSelectNumber = 1;
  options.fileSuffixFilters = ['JSON|.json'];
  const selected = await document.select(options);
  if (selected.length === 0) return null;
  const file = await fileIo.open(selected[0], fileIo.OpenMode.READ_ONLY);
  try {
    const size = (await fileIo.stat(file.fd)).size;
    if (size <= 0 || size > 3 * MAX_BACKUP_CHARS + 3) throw new Error('请选择有效的 JSON 备份');
    const data = new Uint8Array(size);
    const block = new ArrayBuffer(Math.min(64 * 1024, size));
    let offset = 0;
    while (offset < size) {
      const read = await fileIo.read(file.fd, block, { length: Math.min(block.byteLength, size - offset) });
      if (read <= 0) throw new Error('备份读取中断，请重新选择文件');
      data.set(new Uint8Array(block, 0, read), offset);
      offset += read;
    }
    return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(data);
  } finally {
    await fileIo.close(file);
  }
}

export async function saveDocument(context: common.UIAbilityContext, name: string, contents: string): Promise<boolean> {
  const document = new picker.DocumentViewPicker(context);
  const options = new picker.DocumentSaveOptions();
  options.newFileNames = [name];
  const selected = await document.save(options);
  if (selected.length === 0) return false;
  const file = await fileIo.open(selected[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try {
    const data = new util.TextEncoder().encodeInto(contents);
    // Keep the document descriptor open until every UTF-8 byte is written and flushed.
    let offset = 0;
    while (offset < data.byteLength) {
      const remaining = data.buffer.slice(offset);
      const written = await fileIo.write(file.fd, remaining);
      if (written <= 0) throw new Error('文件写入中断');
      offset += written;
    }
    await fileIo.fsync(file.fd);
    return true;
  } finally {
    await fileIo.close(file);
  }
}
