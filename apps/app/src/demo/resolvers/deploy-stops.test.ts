import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AppDiagnosis, BlueprintDeployResultView } from '@swarmy/core';
import { DEMO_NODES, DEMO_ORG, DEMO_SERVICES, DEMO_STACKS, DEMO_USER } from '../data';
import { HANDLERS, SEEDS } from '../registry';
import type { DemoStore } from '../types';
import { advanceDemoDeploys } from './blueprint-deploys';

const g = globalThis as { window?: unknown };
const hadWindow = 'window' in g;
const MB = 1024 ** 2;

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

const deploy = (s: DemoStore, name: string, resume?: boolean) =>
  HANDLERS['blueprints.deploy']!({ id: 'ghost', params: { name, size: 'm', options: {} }, ...(resume ? { resume } : {}) }, s) as BlueprintDeployResultView;
const diagnose = (s: DemoStore, stack: string) => HANDLERS['diagnosis.app']!({ stack }, s) as AppDiagnosis | null;
/** Move every demo deploy on by `ms`. */
function later(s: DemoStore, ms: number): void {
  for (const d of (s.extra.demoDeploys ?? []) as Array<{ at: number }>) d.at -= ms;
  advanceDemoDeploys(s);
}

describe('the demo shows a failed deploy and its way forward (BR-016, BR-106, DR-060)', () => {
  beforeAll(() => {
    if (!hadWindow) g.window = { location: { origin: 'https://demo.test', search: '' } };
  });
  afterAll(() => {
    if (!hadWindow) delete g.window;
  });

  test('a name with “broken” in it stops at its app step; Retry from the failed step goes out', () => {
    const s = freshStore();
    const first = deploy(s, 'notes-broken');
    expect(first.ok).toBe(false);
    expect(first.steps.find((x) => x.status === 'failed')).toMatchObject({ kind: 'stack.deploy', error: 'agent did not respond in time' });
    expect(s.stacks.some((x) => x.name === 'notes-broken')).toBe(false);
    expect(deploy(s, 'notes-broken', true).ok).toBe(true);
  });

  test('a changed redeploy of the same template goes over its own app; never over another', () => {
    const s = freshStore();
    deploy(s, 'blog');
    expect(() => deploy(s, 'blog')).toThrow('already exists');
    expect(deploy(s, 'blog', true).ok).toBe(true);
    expect(s.stacks.filter((x) => x.name === 'blog')).toHaveLength(1);
    expect(() => deploy(s, 'storefront', true)).toThrow('Something else already uses the name storefront');
  });

  test('a pasted compose with build: and no image: is named before Deploy, with its repo', () => {
    const r = HANDLERS['stacks.parseCompose']!({ source: 'services:\n  web:\n    build: https://github.com/acme/shop.git\n  db:\n    image: postgres:17\n' }, freshStore()) as {
      models: Array<{ name: string }>;
      needsBuild?: unknown[];
    };
    expect(r.needsBuild).toEqual([{ service: 'web', context: 'https://github.com/acme/shop.git', repo: 'https://github.com/acme/shop' }]);
    expect(r.models.map((m) => m.name)).toEqual(['db']);
  });

  test('a name with “crash” in it goes out, keeps running out of memory, and the fix brings it back', () => {
    const s = freshStore();
    deploy(s, 'shop-crash');
    later(s, 8_000);
    const d = diagnose(s, 'shop-crash')!;
    expect(d.rule).toBe('memory');
    expect(d.fix).toMatchObject({ kind: 'memory', fromBytes: 128 * MB, toBytes: 256 * MB });
    // No older release to put back: a first deploy is never blamed.
    expect(d.also.map((f) => f.kind)).toEqual(['retry']);
    if (d.fix.kind !== 'memory') throw new Error('expected a memory fix');
    HANDLERS['services.update']!({ id: d.fix.serviceId, resources: { limits: { memoryBytes: d.fix.toBytes } } }, s);
    later(s, 1_000);
    expect(diagnose(s, 'shop-crash')).toBeNull();
  });
});
