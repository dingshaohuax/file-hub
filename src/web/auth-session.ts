import type { LoginResponse } from '../shared/auth';

const storageKey = 'file-hub.session';
const listeners = new Set<() => void>();

function getStoredSession(): LoginResponse | null {
  try {
    const stored = localStorage.getItem(storageKey);
    if (!stored) return null;
    const value: LoginResponse | null = JSON.parse(stored);
    if (value && typeof value.token === 'string' && value.token &&
        typeof value.expiresAt === 'number' && Number.isFinite(value.expiresAt) && value.expiresAt > Date.now()) {
      return value;
    }
    localStorage.removeItem(storageKey);
  } catch {
    // Storage may be unavailable, or a saved session may be corrupt.
    try { localStorage.removeItem(storageKey); } catch { /* use the in-memory session */ }
  }
  return null;
}

let session = getStoredSession();
let requests = new AbortController();

function updateSession(value: LoginResponse | null) {
  requests.abort();
  requests = new AbortController();
  session = value;
  listeners.forEach((listener) => listener());
}

export function getSession() {
  return session;
}

export function getSessionSignal() {
  return requests.signal;
}

export function subscribeToSession(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function saveSession(value: LoginResponse) {
  try { localStorage.setItem(storageKey, JSON.stringify(value)); } catch { /* session stays in memory */ }
  updateSession(value);
}

export function clearSession(expectedToken?: string) {
  if (expectedToken !== undefined) {
    if (session?.token !== expectedToken) return;
    const stored = getStoredSession();
    if (stored && stored.token !== expectedToken) {
      updateSession(stored);
      return;
    }
  }
  try { localStorage.removeItem(storageKey); } catch { /* session is still cleared in memory */ }
  updateSession(null);
}

window.addEventListener('storage', (event) => {
  if (event.storageArea !== localStorage || (event.key !== storageKey && event.key !== null)) return;
  updateSession(getStoredSession());
});
