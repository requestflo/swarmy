import type { ServiceDetail } from '@swarmy/core';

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

/**
 * Called by the demo `services.update` (a write) once a part's memory limit
 * changed: a seeded part given more than its threshold runs all its copies
 * again, so the why-down card clears. Reads never change the store.
 */
export function healIfFixed(sv: ServiceDetail, memoryBytes: number | undefined): void {
  const seen = SEEN[sv.id];
  if (!seen || sv.status === 'running' || memoryBytes === undefined || memoryBytes <= seen.healAboveBytes) return;
  sv.status = 'running';
  sv.replicas = { ...sv.replicas, running: sv.replicas.desired };
}
