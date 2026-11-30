import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AppDiagnosis } from '@swarmy/core';
import { DEMO_NODES, DEMO_ORG, DEMO_SERVICES, DEMO_STACKS, DEMO_USER } from '../data';
import { HANDLERS, SEEDS } from '../registry';
import type { DemoStore } from '../types';

const g = globalThis as { window?: unknown };
const hadWindow = 'window' in g;
const MB = 1024 ** 2;

/** A store of its own for each test (built like `getStore`), so no test sees another's changes. */
function freshStore(): DemoStore {
  const s: DemoStore = {
    org: { ...DEMO_ORG },
    user: { ...DEMO_USER },
    nodes: DEMO_NODES.map((n) => ({ ...n })),
    services: DEMO_SERVICES.map((sv) => ({ ...sv, replicas: { ...sv.replicas } })),
    stacks: DEMO_STACKS.map((st) => ({ ...st })),
    extra: {},
  };
  for (const seed of SEEDS) seed(s);
  return s;
}

const diagnose = (s: DemoStore, stack: string) => HANDLERS['diagnosis.app']!({ stack }, s) as AppDiagnosis | null;

describe('demo diagnosis.app — the public demo shows a down part and its cause (BR-016, BR-106)', () => {
  beforeAll(() => {
    if (!hadWindow) g.window = { location: { origin: 'https://demo.test', search: '' } };
  });
  afterAll(() => {
    if (!hadWindow) delete g.window;
  });

  test('storefront’s checkout runs out of memory', () => {
    const d = diagnose(freshStore(), 'storefront')!;
    expect(d.rule).toBe('memory');
    expect(d.headline).toBe('checkout keeps running out of memory.');
    expect(d.fix).toMatchObject({ kind: 'memory', serviceId: 'svc-checkout', toBytes: 512 * MB, cpus: 0.5 });
    expect(d.scope).toBe('checkout is running 1 of 2 copies. The other 3 parts are running.');
    expect(d.also.map((f) => f.kind)).toEqual(['rollback', 'retry']);
  });

  test('reading never changes the store', () => {
    const s = freshStore();
    const before = JSON.stringify(s.services);
    diagnose(s, 'storefront');
    diagnose(s, 'storefront');
    expect(JSON.stringify(s.services)).toBe(before);
  });

  test('raising the limit through services.update (a write) clears the card', () => {
    const s = freshStore();
    HANDLERS['services.update']!({ id: 'svc-checkout', resources: { limits: { memoryBytes: 512 * MB, cpus: 0.5 } } }, s);
    expect(diagnose(s, 'storefront')).toBeNull();
  });

  test('an app with nothing down has nothing to say', () => {
    expect(diagnose(freshStore(), 'data')).toBeNull();
  });
});
