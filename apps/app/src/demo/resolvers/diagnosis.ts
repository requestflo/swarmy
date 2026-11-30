import { diagnoseApp, type AppDiagnosis, type DiagnosisPart, type Inventory, type ReleaseView } from '@swarmy/core';
import type { DemoStore, DomainResolvers } from '../types';
import { inventory } from './inventory';
import { releases } from './releases';
import { knobs } from './service-settings';

/**
 * Demo `diagnosis.app` (BR-016: the public demo runs with no backend). The
 * real rules from `@swarmy/core` run over seeded facts: storefront's checkout
 * keeps being killed for memory, so the app shows its cause and "Give it
 * 512 MB". Once `services.update` raises the limit (the demo service-settings
 * knobs), checkout is put back to all its copies and the card clears.
 */

const MB = 1024 ** 2;
const MIN = 60_000;

/** What the demo agent "saw" for a part: the task error and its last lines. */
const SEEN: Record<string, { lastError: string; recentFailures: number; agoMs: number; sinceMs: number; logTail: string[]; healAboveBytes: number }> = {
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

function partsOf(s: DemoStore, stack: string): DiagnosisPart[] {
  const inv = inventory.handlers!['inventory.get']!(undefined, s) as Inventory;
  return inv.services
    .filter((v) => v.stack === stack)
    .map((v) => {
      const sv = s.services.find((x) => x.id === v.id);
      const seen = SEEN[v.id];
      const limit = sv ? knobs(s, sv).limits : undefined;
      return {
        id: v.id,
        name: v.name,
        short: v.name,
        status: v.status,
        replicas: v.replicas,
        image: v.image,
        memoryLimitBytes: limit?.mem ?? null,
        cpuLimit: limit?.cpus ?? null,
        envKeys: Object.keys(sv?.env ?? {}),
        health: null,
        ...(seen ? { lastError: seen.lastError, lastErrorAt: Date.now() - seen.agoMs, failingSince: Date.now() - seen.sinceMs, recentFailures: seen.recentFailures, logTail: seen.logTail } : {}),
      };
    });
}

/** A seeded part whose limit was raised is running all its copies again. */
function heal(s: DemoStore): void {
  for (const [id, seen] of Object.entries(SEEN)) {
    const sv = s.services.find((x) => x.id === id);
    if (!sv || sv.status === 'running') continue;
    const mem = knobs(s, sv).limits?.mem;
    if (mem !== undefined && mem > seen.healAboveBytes) {
      sv.status = 'running';
      sv.replicas = { ...sv.replicas, running: sv.replicas.desired };
    }
  }
}

export const diagnosis: DomainResolvers = {
  handlers: {
    'diagnosis.app': (i, s): AppDiagnosis | null => {
      const { stack } = i as { stack: string };
      heal(s);
      const rel = releases.handlers!['releases.list']!({ stackName: stack, limit: 10 }, s) as ReleaseView[];
      // storefront's v1.9.0 went out 20 minutes ago, so Put back v1.8.2 shows beside the memory fix.
      return diagnoseApp({ stack, parts: partsOf(s, stack), releases: rel, now: Date.now() });
    },
  },
};
