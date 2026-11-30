import { lastGoodRelease, type ReleaseView } from '@swarmy/core';
import type { Tone } from '@/components/calm';

/** "ghcr.io/northwind/web:1.9.0" → "v1.9.0" (one copy in core, shared with the controller's diagnosis words). */
export { releaseLabel } from '@swarmy/core';

/** "calum@gomacrae.com" → "calum"; null → "swarmy". */
export function actorName(actor: string | null): string {
  if (!actor) return 'swarmy';
  return actor.includes('@') ? actor.slice(0, actor.indexOf('@')) : actor;
}

export const RELEASE_TONE: Record<ReleaseView['status'], Tone> = {
  deploying: 'info',
  healthy: 'ok',
  failed: 'bad',
  'rolled-back': 'warn',
  superseded: 'idle',
};

export const RELEASE_WORD: Record<ReleaseView['status'], string> = {
  deploying: 'Deploying',
  healthy: 'Live',
  failed: 'Failed',
  'rolled-back': 'Put back',
  superseded: 'Replaced',
};

/** What the safety gate's error trip wrote on a release ("Stopped: 7% of requests failed, up from 0.4%"), if anything. */
export function tripNote(r: Pick<ReleaseView, 'notes'>): string | null {
  return r.notes && /^(Stopped|Failed): \d/.test(r.notes) ? r.notes : null;
}

/** The version to put back to: the newest earlier one that ran healthy. */
export function lastGood(rows: ReleaseView[]): ReleaseView | undefined {
  return lastGoodRelease(rows);
}

/** "2 hours ago" — the sentence form (lists keep the short "2h ago"). */
export function agoWords(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  const say = (n: number, u: string): string => `${n} ${u}${n === 1 ? '' : 's'} ago`;
  if (mins < 1) return 'just now';
  if (mins < 60) return say(mins, 'minute');
  const h = Math.round(mins / 60);
  return h < 24 ? say(h, 'hour') : say(Math.round(h / 24), 'day');
}
