export const storageRoutes = [
  { providerId: 'r2', path: '/r2' },
  { providerId: '123pan', path: '/123pan' },
] as const;

export function storagePath(providerId: unknown) {
  return storageRoutes.find((route) => route.providerId === providerId)?.path;
}
