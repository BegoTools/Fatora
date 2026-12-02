import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isTauri } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import { writeFile } from '@tauri-apps/plugin-fs';
import { toast } from 'sonner';
import { saveFile } from './saveFile';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => true) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }));
vi.mock('@tauri-apps/plugin-fs', () => ({ writeFile: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/i18n', () => ({ default: { language: 'ar' } }));

describe('desktop exports', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.mocked(isTauri).mockReturnValue(true); });
  it('writes bytes to the selected native path', async () => {
    vi.mocked(save).mockResolvedValue('C:/chosen/report.xlsx');
    vi.mocked(writeFile).mockResolvedValue();
    expect(await saveFile(new Blob(['test']), 'report.xlsx')).toBe(true);
    expect(writeFile).toHaveBeenCalledWith('C:/chosen/report.xlsx', new TextEncoder().encode('test'));
  });
  it('cancels without writing or reporting a false failure', async () => {
    vi.mocked(save).mockResolvedValue(null);
    expect(await saveFile(new Blob(['test']), 'report.xlsx')).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
  it('reports a denied write and does not claim success', async () => {
    vi.mocked(save).mockResolvedValue('C:/chosen/report.xlsx');
    vi.mocked(writeFile).mockRejectedValueOnce(new Error('permission denied'));
    expect(await saveFile(new Blob(['test']), 'report.xlsx')).toBe(false);
    expect(toast.error).toHaveBeenCalledOnce();
  });
});
