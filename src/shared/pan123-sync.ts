export const pan123SyncCron = '0 18 * * *';
export const pan123CacheMinutes = 15;

export type Pan123SyncMode = 'full' | 'incremental';

export interface Pan123SyncSettings {
  enabled: boolean;
  running: boolean;
  runningMode?: Pan123SyncMode;
  fileCount: number;
  cachedCount: number;
  lastSync?: { finishedAt: string; status: 'success' | 'partial' | 'failed'; mode?: Pan123SyncMode; message?: string };
}
