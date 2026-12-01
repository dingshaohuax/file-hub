import { useCallback, useEffect, useRef, useState } from 'react';
import type { FilePage } from '../shared/storage';
import { listFiles } from './api';

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请重试。';
}

function mergeEntries<T extends { id: string }>(current: T[], next: T[]) {
  const entries = new Map(current.map((entry) => [entry.id, entry]));
  next.forEach((entry) => entries.set(entry.id, entry));
  return [...entries.values()];
}

interface FolderPageState {
  folder?: string;
  page?: FilePage;
  status: 'loading' | 'more' | 'ready';
  error?: string;
}

export function useFolderPage(provider: string, folder?: string) {
  const request = useRef<AbortController | null>(null);
  const [state, setState] = useState<FolderPageState>({ folder, status: 'loading' });

  const load = useCallback(async (cursor?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;

    setState((current) => ({
      folder,
      page: current.folder === folder ? current.page : undefined,
      status: cursor ? 'more' : 'loading',
    }));

    try {
      const next = await listFiles(provider, controller.signal, folder, cursor);
      if (controller.signal.aborted) return;
      setState((current) => ({
        folder,
        status: 'ready',
        page: cursor && current.page ? {
          ...next,
          folders: mergeEntries(current.page.folders ?? [], next.folders ?? []),
          files: mergeEntries(current.page.files, next.files),
        } : next,
      }));
    } catch (error) {
      if (!controller.signal.aborted) {
        setState((current) => ({ ...current, status: 'ready', error: errorMessage(error) }));
      }
    }
  }, [provider, folder]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  const visible: FolderPageState = state.folder === folder ? state : { status: 'loading' };
  return { ...visible, load };
}
