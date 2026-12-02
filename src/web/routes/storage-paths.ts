export const storageRoutes = [
  { providerId: 'r2', name: 'Cloudflare R2', path: '/r2', guidePath: '/r2/api-access-guide' },
  { providerId: '123pan', name: '123 网盘', path: '/123pan', guidePath: '/123pan/api-access-guide' },
] as const;

export type StorageRoute = (typeof storageRoutes)[number];

export function storagePath(providerId: unknown) {
  return storageRoutes.find((route) => route.providerId === providerId)?.path;
}

export function storageGuidePath(providerId: unknown) {
  return storageRoutes.find((route) => route.providerId === providerId)?.guidePath;
}
