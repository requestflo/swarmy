import { diagnoseApp, type AppDiagnosis, type DiagnosisPart, type Inventory, type ReleaseView } from '@swarmy/core';
import type { DemoStore, DomainResolvers } from '../types';
import { inventory } from './inventory';
import { releases } from './releases';
import { seenFor } from './diagnosis-seen';
import { knobs } from './service-settings';

/**
 * Demo `diagnosis.app` (BR-016: the public demo runs with no backend). The
 * real rules from `@swarmy/core` run over seeded facts (`diagnosis-seen.ts`):
 * storefront's checkout keeps being killed for memory, so the app shows its
 * cause and "Give it 512 MB". This read never changes the store; the demo
 * `services.update` puts checkout back to all its copies once its limit is
 * raised (`healIfFixed`), and the card clears.
 */

function partsOf(s: DemoStore, stack: string): DiagnosisPart[] {
  const inv = inventory.handlers!['inventory.get']!(undefined, s) as Inventory;
  return inv.services
    .filter((v) => v.stack === stack)
    .map((v) => {
      const sv = s.services.find((x) => x.id === v.id);
      const seen = seenFor(s, v.id);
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

export const diagnosis: DomainResolvers = {
  handlers: {
    'diagnosis.app': (i, s): AppDiagnosis | null => {
      const { stack } = i as { stack: string };
      const rel = releases.handlers!['releases.list']!({ stackName: stack, limit: 10 }, s) as ReleaseView[];
      // storefront's v1.9.0 went out 20 minutes ago, so Put back v1.8.2 shows beside the memory fix.
      return diagnoseApp({ stack, parts: partsOf(s, stack), releases: rel, now: Date.now() });
    },
  },
};
