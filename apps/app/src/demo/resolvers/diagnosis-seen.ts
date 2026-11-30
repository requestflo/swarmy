import type { ServiceDetail } from '@swarmy/core';
import type { DemoStore } from '../types';

/**
 * What the demo agent "saw" for a failing part (the task error, when the
 * failures began, its last lines), and the memory limit above which the
 * demo counts it fixed. No imports beyond types, so `service-settings.ts`
 * (the `services.update` write) and `diagnosis.ts` (the read) share it
 * without an import cycle.
 */

const MB = 1024 ** 2;
const MIN = 60_000;

export interface SeenPart {
  lastError: string;
  recentFailures: number;
  agoMs: number;
  sinceMs: number;
  logTail: string[];
  healAboveBytes: number;
}

export const SEEN: Readonly<Record<string, SeenPart>> = {
  'svc-checkout': {
    lastError: 'task: non-zero exit (137)',
    recentFailures: 3,
    agoMs: 2 * MIN,
    // It began failing 12 minutes ago, 8 minutes after v1.9.0 went out.
    sinceMs: 12 * MIN,
    healAboveBytes: 256 * MB,
    logTail: [
      '> node dist/checkout.js',
      'checkout listening on :8090',
      'POST /api/checkout 201 142ms',
      'building invoice PDF for order 88213 (412 line items)',
      'POST /api/checkout 201 1312ms',
      'building invoice PDF for order 88214 (1,906 line items)',
    ],
  },
};

/** A part a demo deploy made that keeps failing (a deploy named `…crash…`, blueprint-deploys.ts); `healed` once fixed. */
type SeenLater = SeenPart & { healed?: boolean };
const later = (s: DemoStore): Record<string, SeenLater> => (s.extra.demoSeen ??= {}) as Record<string, SeenLater>;

/** Remember what the demo agent "saw" for a part a demo deploy made, so it is diagnosed like the seeded ones. */
export function seeDemoFailure(s: DemoStore, serviceId: string, seen: SeenPart): void {
  later(s)[serviceId] = { ...seen };
}

/** What the demo agent saw for this part, while it still fails (seeded, or made by a demo deploy). */
export function seenFor(s: DemoStore, serviceId: string): SeenPart | undefined {
  const l = later(s)[serviceId];
  return SEEN[serviceId] ?? (l && !l.healed ? l : undefined);
}

/** Is this demo-deployed part still meant to fail (its fix not applied yet)? */
export function stillFailing(s: DemoStore, serviceId: string): boolean {
  const l = later(s)[serviceId];
  return !!l && !l.healed;
}

/**
 * Called by the demo `services.update` (a write) once a part's memory limit
 * changed: a seeded part given more than its threshold runs all its copies
 * again, so the why-down card clears. Reads never change the store.
 */
export function healIfFixed(sv: ServiceDetail, memoryBytes: number | undefined, s?: DemoStore): void {
  const l = s ? later(s)[sv.id] : undefined;
  const seen = SEEN[sv.id] ?? l;
  if (!seen || sv.status === 'running' || memoryBytes === undefined || memoryBytes <= seen.healAboveBytes) return;
  if (l) l.healed = true;
  sv.status = 'running';
  sv.replicas = { ...sv.replicas, running: sv.replicas.desired };
}
