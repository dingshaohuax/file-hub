import type { AuthBindings } from './auth';
import type { GuestOperationsStore } from './guest-operations-store';

interface Bindings extends AuthBindings {
  ASSETS: Fetcher;
  FILES?: R2Bucket;
  PAN123_WEBDAV_URL?: string;
  PAN123_WEBDAV_USERNAME?: string;
  PAN123_WEBDAV_PASSWORD?: string;
  GUEST_OPERATIONS?: DurableObjectNamespace<GuestOperationsStore>;
}

export interface WorkerEnv {
  Bindings: Bindings;
  Variables: { sessionExpiresAt: number; guestOperation?: boolean };
}
