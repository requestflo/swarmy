import type { ReleaseView } from './views';

/**
 * "ghcr.io/northwind/web:1.9.0" → "v1.9.0"; digests and odd tags stay as they
 * are. PURE and browser-safe: the dashboard's release rows and the controller's
 * "why is my app down" words (`diagnosis.ts`) name a version the same way.
 */
export function releaseLabel(r: Pick<ReleaseView, 'images'> | undefined): string {
  const image = r?.images[0]?.image;
  if (!image) return 'this version';
  const at = image.lastIndexOf('@');
  if (at > 0) return image.slice(at + 1, at + 20);
  const tag = image.slice(image.lastIndexOf(':') + 1);
  if (!tag || tag.includes('/')) return 'latest';
  return /^\d/.test(tag) ? `v${tag}` : tag;
}

/** The version to put back to: the newest earlier one that ran healthy (rows newest first). */
export function lastGoodRelease<R extends Pick<ReleaseView, 'status'>>(rows: R[]): R | undefined {
  return rows.slice(1).find((r) => r.status === 'healthy' || r.status === 'superseded');
}
