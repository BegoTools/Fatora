import { isTauri } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import i18n from '@/i18n';

/** Save only to a path explicitly selected by the user on desktop. */
export async function saveFile(blob: Blob, fileName: string): Promise<boolean> {
  try {
    if (isTauri()) {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const extension = fileName.split('.').pop() || '';
      const path = await save({ defaultPath: fileName, filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
      if (!path) return false;
      const { writeFile } = await import('@tauri-apps/plugin-fs');
      await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
    } else {
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      anchor.hidden = true;
      document.body.appendChild(anchor);
      anchor.click();
      setTimeout(() => { anchor.remove(); URL.revokeObjectURL(url); }, 1000);
    }
    return true;
  } catch {
    toast.error(i18n.language.startsWith('ar')
      ? 'تعذر حفظ الملف. اختر مجلدًا قابلًا للكتابة ثم أعد المحاولة.'
      : 'Could not save the file. Choose a writable folder and try again.');
    return false;
  }
}
