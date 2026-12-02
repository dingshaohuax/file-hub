import type { AuthBindings } from './auth';
import type { GuestOperationsStore } from './guest-operations-store';
import type { Pan123ShareStore } from './pan123-share-store';

interface Bindings extends AuthBindings {
  ASSETS: Fetcher;
  FILES?: R2Bucket;
  PAN123_WEBDAV_URL?: string;
  PAN123_WEBDAV_USERNAME?: string;
  PAN123_WEBDAV_PASSWORD?: string;
  PAN123_SHARES?: DurableObjectNamespace<Pan123ShareStore>;
  GUEST_OPERATIONS?: DurableObjectNamespace<GuestOperationsStore>;
}

export interface WorkerEnv {
  Bindings: Bindings;
  Variables: { sessionExpiresAt: number; guestOperation?: boolean };
}
