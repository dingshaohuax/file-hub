import { pan123Path, storageGuideSegment } from '../../shared/paths';

export const storageRoutes = [
  { providerId: 'r2', name: 'Cloudflare R2', path: '/r2', guidePath: `/r2/${storageGuideSegment}` },
  { providerId: '123pan', name: '123 网盘', path: pan123Path, guidePath: `${pan123Path}/${storageGuideSegment}` },
] as const;

export type StorageRoute = (typeof storageRoutes)[number];

export function storagePath(providerId: unknown) {
  return storageRoutes.find((route) => route.providerId === providerId)?.path;
}

export function storageGuidePath(providerId: unknown) {
  return storageRoutes.find((route) => route.providerId === providerId)?.guidePath;
}
