import { DurableObject } from 'cloudflare:workers';
import type { Pan123SyncMode, Pan123SyncPoll, Pan123SyncSettings } from '../shared/pan123-sync';
import type { WorkerEnv } from './env';
import { RequestError } from './errors/request-error';
import { pan123RedirectExpiresAt } from './pan123-redirect';
import { createPan123Storage, type Pan123ListedResource, type Pan123WebDav } from './pan123-webdav';
import { sha256 } from './utils/sha256';

export interface Pan123ResourceVersion {
  id: string;
  revision: string;
  size: number;
}

export interface Pan123CachedRedirect {
  url: string;
  expiresAt: number;
  revision?: string;
}

export interface Pan123ResourceSnapshot {
  epoch: number;
  shareRevision?: string;
  file?: Pan123ResourceVersion;
  redirect?: Pan123CachedRedirect;
}

type ResourceRow = {
  id: string;
  revision: string | null;
  size: number | null;
  redirect_url: string | null;
  redirect_expires_at: number | null;
  redirect_revision: string | null;
  updated_epoch: number;
};

type StateRow = {
  epoch: number;
  sync_enabled: number;
  scan_id: number;
  scan_start_epoch: number | null;
  scan_mode: Pan123SyncMode;
  last_sync: string | null;
};

type SyncResult = NonNullable<Pan123SyncSettings['lastSync']>;
type ScanLink = { id: string; revision: string; etag: string | null };
const foldersPerAlarm = 10;
const linksPerAlarm = 4;

function parentPath(id: string) {
  return id.slice(0, id.lastIndexOf('/') + 1);
}

function canUpdateResource(row: ResourceRow | undefined, expected: number, current: number) {
  // A missing row may have been deleted since the fetch began.
  return row ? row.updated_epoch <= expected && expected <= current : expected === current;
}

function cachedRedirect(row?: ResourceRow): Pan123CachedRedirect | undefined {
  if (!row?.redirect_url || row.redirect_expires_at === null || row.redirect_expires_at <= Date.now()) return;
  return {
    url: row.redirect_url,
    expiresAt: row.redirect_expires_at,
    ...(row.redirect_revision !== null && { revision: row.redirect_revision }),
  };
}

export class Pan123ShareStore extends DurableObject {
  constructor(ctx: DurableObjectState, private readonly bindings: WorkerEnv['Bindings']) {
    super(ctx, bindings);
    const { sql } = ctx.storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS pan123_resources (
      id TEXT PRIMARY KEY, parent TEXT NOT NULL, revision TEXT, size INTEGER,
      redirect_url TEXT, redirect_expires_at INTEGER, redirect_revision TEXT,
      updated_epoch INTEGER NOT NULL, seen_scan INTEGER NOT NULL DEFAULT 0
    )`);
    sql.exec('CREATE INDEX IF NOT EXISTS pan123_resources_parent ON pan123_resources (parent)');
    sql.exec(`CREATE TABLE IF NOT EXISTS pan123_resource_state (
      id INTEGER PRIMARY KEY CHECK (id = 1), epoch INTEGER NOT NULL DEFAULT 0,
      sync_enabled INTEGER NOT NULL DEFAULT 1, scan_id INTEGER NOT NULL DEFAULT 0,
      scan_start_epoch INTEGER, scan_mode TEXT NOT NULL DEFAULT 'full', last_sync TEXT
    )`);
    const stateColumns = sql.exec<{ name: string }>('PRAGMA table_info(pan123_resource_state)').toArray();
    if (!stateColumns.some(({ name }) => name === 'scan_mode')) {
      sql.exec("ALTER TABLE pan123_resource_state ADD COLUMN scan_mode TEXT NOT NULL DEFAULT 'full'");
    }
    sql.exec('INSERT OR IGNORE INTO pan123_resource_state (id) VALUES (1)');
    sql.exec(`CREATE TABLE IF NOT EXISTS pan123_scan_folders (
      id TEXT PRIMARY KEY, done INTEGER NOT NULL DEFAULT 0
    )`);
    sql.exec('CREATE INDEX IF NOT EXISTS pan123_scan_folders_pending ON pan123_scan_folders (done, id)');
    sql.exec(`CREATE TABLE IF NOT EXISTS pan123_scan_links (
      id TEXT PRIMARY KEY, revision TEXT NOT NULL, etag TEXT, failed INTEGER NOT NULL DEFAULT 0
    )`);
    sql.exec('CREATE INDEX IF NOT EXISTS pan123_scan_links_pending ON pan123_scan_links (failed, id)');
  }

  async publish(id: string, revision: string): Promise<void> {
    await this.ctx.storage.put(await sha256(id), revision);
  }

  async getRevision(id: string): Promise<string | undefined> {
    return this.ctx.storage.get<string>(await sha256(id));
  }

  async revoke(id: string, revision: string): Promise<void> {
    const key = await sha256(id);
    await this.ctx.storage.transaction(async (transaction) => {
      if (await transaction.get<string>(key) === revision) await transaction.delete(key);
    });
  }

  async getResource(id: string): Promise<Pan123ResourceSnapshot> {
    const shareRevision = await this.getRevision(id);
    const epoch = this.state().epoch;
    const row = this.resource(id);
    const file = row?.revision != null && row.size !== null
      ? { id, revision: row.revision, size: row.size }
      : undefined;
    const redirect = cachedRedirect(row);
    return { epoch, ...(shareRevision && { shareRevision }), ...(file && { file }), ...(redirect && { redirect }) };
  }

  async getResourceEpoch(): Promise<number> {
    return this.state().epoch;
  }

  async putRedirect(id: string, expectedEpoch: number, redirect: Pan123CachedRedirect, file?: Pan123ResourceVersion): Promise<boolean> {
    if (!Number.isSafeInteger(redirect.expiresAt) || redirect.expiresAt <= Date.now() ||
        (file && (file.id !== id || (redirect.revision !== undefined && redirect.revision !== file.revision)))) return false;
    return this.ctx.storage.transactionSync(() => {
      const current = this.state().epoch;
      const previous = this.resource(id);
      if (!canUpdateResource(previous, expectedEpoch, current)) return false;
      const epoch = file && this.setFile(file, previous, current + 1) ? this.bumpEpoch() : current;
      const savedRedirect = cachedRedirect(previous);
      // Background warmups only fill missing links for an already confirmed revision.
      if (!file && redirect.revision !== undefined) {
        if (previous?.revision !== redirect.revision) return false;
        if (savedRedirect?.revision === redirect.revision) return true;
      }
      if (savedRedirect?.revision !== undefined && redirect.revision === undefined &&
          (!file || savedRedirect.revision === file.revision)) return true;

      this.ctx.storage.sql.exec(`INSERT INTO pan123_resources
        (id, parent, redirect_url, redirect_expires_at, redirect_revision, updated_epoch)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
        redirect_url=excluded.redirect_url, redirect_expires_at=excluded.redirect_expires_at,
        redirect_revision=excluded.redirect_revision, updated_epoch=excluded.updated_epoch`,
      id, parentPath(id), redirect.url, redirect.expiresAt, redirect.revision ?? null, epoch);
      return true;
    });
  }

  async deleteRedirect(id: string, expectedEpoch: number): Promise<boolean> {
    return this.ctx.storage.transactionSync(() => {
      const row = this.resource(id);
      if (!canUpdateResource(row, expectedEpoch, this.state().epoch)) return false;
      if (row?.redirect_url != null) {
        const epoch = this.bumpEpoch();
        if (row.revision === null) this.removeResource(id);
        else this.ctx.storage.sql.exec(`UPDATE pan123_resources SET redirect_url=NULL,
          redirect_expires_at=NULL, redirect_revision=NULL, updated_epoch=? WHERE id=?`, epoch, id);
      }
      return true;
    });
  }

  async applyFile(id: string, file: Pan123ResourceVersion | undefined, expectedEpoch: number): Promise<number | undefined> {
    if (file && file.id !== id) return;
    return this.ctx.storage.transactionSync(() => {
      const current = this.state().epoch;
      const previous = this.resource(id);
      if (!canUpdateResource(previous, expectedEpoch, current)) return;
      if (file) return this.setFile(file, previous, current + 1) ? this.bumpEpoch() : current;
      this.removeResource(id);
      // An older fetch might still be filling a redirect for this path.
      return this.bumpEpoch();
    });
  }

  async reconcileDirectory(id: string, versions: Pan123ResourceVersion[], expectedEpoch: number): Promise<boolean> {
    return this.ctx.storage.transactionSync(() => {
      if (this.state().epoch !== expectedEpoch) return false;
      const rows = this.ctx.storage.sql.exec<ResourceRow>('SELECT * FROM pan123_resources WHERE parent=?', id);
      const remaining = new Map(rows.toArray().map((row) => [row.id, row]));
      let changed = false;
      for (const file of versions) {
        if (parentPath(file.id) !== id || file.id === id) continue;
        if (this.setFile(file, remaining.get(file.id), expectedEpoch + 1)) changed = true;
        remaining.delete(file.id);
      }
      for (const [fileId] of remaining) this.removeResource(fileId);
      if (changed || remaining.size) this.bumpEpoch();
      return true;
    });
  }

  async updateResources(remove: string[], files: Array<Pan123ResourceVersion | { id: string }>): Promise<number> {
    if (!remove.length && !files.length) return this.state().epoch;
    return this.ctx.storage.transactionSync(() => {
      const epoch = this.bumpEpoch();
      for (const id of remove) this.removeResource(id);
      for (const file of files) {
        // Keep the path's epoch while WebDAV confirms the newly written file.
        const version = 'revision' in file ? file : undefined;
        this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO pan123_resources
          (id, parent, revision, size, updated_epoch) VALUES (?, ?, ?, ?, ?)`,
        file.id, parentPath(file.id), version?.revision ?? null, version?.size ?? null, epoch);
      }
      return epoch;
    });
  }

  async getSyncSettings(): Promise<Pan123SyncSettings>;
  async getSyncSettings(poll: boolean): Promise<Pan123SyncPoll>;
  async getSyncSettings(poll = false): Promise<Pan123SyncPoll> {
    const state = this.state();
    if (poll && state.scan_start_epoch !== null) {
      return { enabled: state.sync_enabled === 1, running: true, runningMode: state.scan_mode };
    }
    const { file_count, cached_count } = this.ctx.storage.sql.exec<{ file_count: number; cached_count: number }>(`
      SELECT COUNT(revision) AS file_count, COUNT(CASE WHEN redirect_expires_at > ? THEN 1 END) AS cached_count
      FROM pan123_resources`, Date.now()).one();
    return {
      enabled: state.sync_enabled === 1,
      running: state.scan_start_epoch !== null,
      ...(state.scan_start_epoch !== null && { runningMode: state.scan_mode }),
      fileCount: file_count,
      cachedCount: cached_count,
      ...(state.last_sync && { lastSync: JSON.parse(state.last_sync) as SyncResult }),
    };
  }

  async setScheduledSync(enabled: boolean): Promise<Pan123SyncSettings> {
    this.ctx.storage.sql.exec('UPDATE pan123_resource_state SET sync_enabled=? WHERE id=1', Number(enabled));
    return this.getSyncSettings();
  }

  async startSync(scheduled = false, mode: Pan123SyncMode = 'full'): Promise<Pan123SyncSettings> {
    const queueActive = this.ctx.storage.transactionSync(() => {
      const state = this.state();
      if (scheduled && !state.sync_enabled) return false;
      if (state.scan_start_epoch === null) {
        this.ctx.storage.sql.exec('DELETE FROM pan123_scan_folders');
        this.ctx.storage.sql.exec('DELETE FROM pan123_scan_links');
        this.ctx.storage.sql.exec("INSERT INTO pan123_scan_folders (id) VALUES ('')");
        this.ctx.storage.sql.exec(`UPDATE pan123_resource_state SET scan_id=scan_id+1,
          scan_start_epoch=?, epoch=?, scan_mode=? WHERE id=1`, state.epoch + 1, state.epoch + 1, mode);
      }
      return true;
    });
    if (queueActive && await this.ctx.storage.getAlarm() == null) await this.ctx.storage.setAlarm(Date.now() + 1);
    return this.getSyncSettings();
  }

  async alarm(): Promise<void> {
    const scan = this.state();
    if (scan.scan_start_epoch === null) return;
    const adapter = createPan123Storage(this.bindings);
    if (!adapter) {
      this.finishScan(scan.scan_id, 'failed', '123 网盘尚未接入。');
      return;
    }
    for (let index = 0; index < foldersPerAlarm; index++) {
      const state = this.state();
      if (state.scan_id !== scan.scan_id || state.scan_start_epoch === null) return;
      const folder = this.nextFolder();
      if (folder === undefined) break;
      let listing: Awaited<ReturnType<typeof adapter.listWithResources>>;
      try {
        listing = await adapter.listWithResources(folder);
      } catch (error) {
        this.finishScan(scan.scan_id, 'failed', error instanceof RequestError ? error.message : '123 网盘目录同步失败。');
        return;
      }
      if (!listing.complete) {
        this.finishScan(scan.scan_id, 'failed', '123 网盘返回的目录列表不完整。');
        return;
      }
      if (!this.recordScanFolder(state, folder, listing.resources, (listing.page.folders ?? []).map(({ id }) => id))) break;
    }
    const current = this.state();
    if (current.scan_id !== scan.scan_id || current.scan_start_epoch === null) return;
    if (this.nextFolder() === undefined) {
      const links = this.nextScanLinks();
      await Promise.all(links.map((link) => this.warmScanLink(adapter, scan.scan_id, link)));
      if (!this.nextScanLinks().length) {
        this.finishScan(scan.scan_id, 'success');
        return;
      }
    }
    await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  private state() {
    return this.ctx.storage.sql.exec<StateRow>('SELECT * FROM pan123_resource_state WHERE id=1').one();
  }

  private resource(id: string) {
    return this.ctx.storage.sql.exec<ResourceRow>('SELECT * FROM pan123_resources WHERE id=?', id).toArray()[0];
  }

  private bumpEpoch() {
    return this.ctx.storage.sql.exec<{ epoch: number }>(
      'UPDATE pan123_resource_state SET epoch=epoch+1 WHERE id=1 RETURNING epoch',
    ).one().epoch;
  }

  private removeResource(id: string) {
    this.ctx.storage.sql.exec('DELETE FROM pan123_resources WHERE id=?', id);
  }

  private setFile(file: Pan123ResourceVersion, previous: ResourceRow | undefined, epoch: number) {
    if (previous?.revision === file.revision && previous.size === file.size) return false;
    const redirect = cachedRedirect(previous);
    const keep = redirect?.revision === file.revision ? redirect : undefined;
    this.ctx.storage.sql.exec(`INSERT INTO pan123_resources
      (id, parent, revision, size, redirect_url, redirect_expires_at, redirect_revision, updated_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET revision=excluded.revision, size=excluded.size,
      redirect_url=excluded.redirect_url, redirect_expires_at=excluded.redirect_expires_at,
      redirect_revision=excluded.redirect_revision, updated_epoch=excluded.updated_epoch`,
    file.id, parentPath(file.id), file.revision, file.size, keep?.url ?? null, keep?.expiresAt ?? null, keep?.revision ?? null, epoch);
    return true;
  }

  private nextFolder() {
    return this.ctx.storage.sql.exec<{ id: string }>(
      'SELECT id FROM pan123_scan_folders WHERE done=0 ORDER BY id LIMIT 1',
    ).toArray()[0]?.id;
  }

  private recordScanFolder(state: StateRow, folder: string, versions: Pan123ListedResource[], folders: string[]) {
    return this.ctx.storage.transactionSync(() => {
      const current = this.state();
      if (current.scan_id !== state.scan_id || current.scan_start_epoch === null || current.epoch !== state.epoch) return false;
      const { sql } = this.ctx.storage;
      let changed = false;
      for (const file of versions) {
        const previous = this.resource(file.id);
        if (this.setFile(file, previous, state.epoch + 1)) changed = true;
        if (cachedRedirect(previous)?.revision !== file.revision) {
          sql.exec('INSERT OR IGNORE INTO pan123_scan_links (id, revision, etag) VALUES (?, ?, ?)', file.id, file.revision, file.etag ?? null);
        }
        if (state.scan_mode === 'full') {
          sql.exec('UPDATE pan123_resources SET seen_scan=? WHERE id=?', state.scan_id, file.id);
        }
      }
      for (const id of folders) sql.exec('INSERT OR IGNORE INTO pan123_scan_folders (id) VALUES (?)', id);
      sql.exec('UPDATE pan123_scan_folders SET done=1 WHERE id=?', folder);
      if (changed) this.bumpEpoch();
      return true;
    });
  }

  private nextScanLinks() {
    return this.ctx.storage.sql.exec<ScanLink>(
      'SELECT id, revision, etag FROM pan123_scan_links WHERE failed=0 ORDER BY id LIMIT ?', linksPerAlarm,
    ).toArray();
  }

  private async warmScanLink(adapter: Pan123WebDav, scanId: number, link: ScanLink) {
    const previous = this.resource(link.id);
    let url: string | undefined;
    if (previous?.revision === link.revision && cachedRedirect(previous)?.revision !== link.revision) {
      try {
        url = await adapter.getListedRedirect({ id: link.id, revision: link.revision, etag: link.etag ?? undefined });
      } catch {
        // Report failed links separately from the directory scan and keep warming the rest.
      }
    }

    this.ctx.storage.transactionSync(() => {
      const state = this.state();
      if (state.scan_id !== scanId || state.scan_start_epoch === null) return;
      const { sql } = this.ctx.storage;
      const current = this.resource(link.id);
      if (current?.revision !== link.revision || cachedRedirect(current)?.revision === link.revision) {
        sql.exec('DELETE FROM pan123_scan_links WHERE id=?', link.id);
        return;
      }
      if (current.updated_epoch !== previous?.updated_epoch) return;

      const now = Date.now();
      const expiresAt = url ? pan123RedirectExpiresAt(url, now) : now;
      if (!url || expiresAt <= now) {
        sql.exec('UPDATE pan123_scan_links SET failed=1 WHERE id=?', link.id);
        return;
      }
      sql.exec(`UPDATE pan123_resources SET redirect_url=?, redirect_expires_at=?, redirect_revision=? WHERE id=?`,
        url, expiresAt, link.revision, link.id);
      sql.exec('DELETE FROM pan123_scan_links WHERE id=?', link.id);
    });
  }

  private finishScan(scanId: number, status: 'success' | 'failed', message?: string) {
    this.ctx.storage.transactionSync(() => {
      const state = this.state();
      if (state.scan_id !== scanId || state.scan_start_epoch === null) return;
      const { sql } = this.ctx.storage;
      if (status === 'success' && state.scan_mode === 'full') {
        const removed = sql.exec('DELETE FROM pan123_resources WHERE seen_scan<>? AND updated_epoch<?', scanId, state.scan_start_epoch);
        if (removed.rowsWritten) this.bumpEpoch();
      }
      const { total: failedLinks } = sql.exec<{ total: number }>('SELECT COUNT(*) AS total FROM pan123_scan_links WHERE failed=1').one();
      sql.exec('DELETE FROM pan123_scan_folders');
      sql.exec('DELETE FROM pan123_scan_links');
      sql.exec('UPDATE pan123_resource_state SET scan_start_epoch=NULL WHERE id=1');
      const result: SyncResult = { finishedAt: new Date().toISOString(), status, mode: state.scan_mode };
      if (status === 'success' && failedLinks) {
        result.status = 'partial';
        result.message = `${failedLinks} 个文件未能缓存直链，访问时会重新获取。`;
      } else if (message) {
        result.message = message;
      }
      this.writeSyncResult(result);
    });
  }

  private writeSyncResult(lastSync: SyncResult) {
    this.ctx.storage.sql.exec('UPDATE pan123_resource_state SET last_sync=? WHERE id=1', JSON.stringify(lastSync));
  }
}

export function findPan123ShareStore(env: WorkerEnv['Bindings']): DurableObjectStub<Pan123ShareStore> | undefined {
  const username = env.PAN123_WEBDAV_USERNAME?.trim();
  return username ? env.PAN123_SHARES?.getByName(username) : undefined;
}

export function getPan123ShareStore(env: WorkerEnv['Bindings']): DurableObjectStub<Pan123ShareStore> {
  const store = findPan123ShareStore(env);
  if (!store) {
    throw new RequestError(503, 'pan123_shares_unavailable', '123 网盘的分享记录暂不可用。');
  }
  return store;
}
