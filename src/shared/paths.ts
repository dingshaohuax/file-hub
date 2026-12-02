export const pan123Path = '/123pan';
export const storageGuideSegment = 'guide';

export function pan123SharePath(id: string) {
  return `${pan123Path}/${id.split('/').map(encodeURIComponent).join('/')}`;
}

export function isPan123PagePath(pathname: string) {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  return path === pan123Path || path === `${pan123Path}/${storageGuideSegment}`;
}
