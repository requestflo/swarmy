import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AppDiagnosis } from '@swarmy/core';
import { HANDLERS } from '../registry';
import { getStore } from '../store';

const g = globalThis as { window?: unknown };
const hadWindow = 'window' in g;

describe('demo diagnosis.app — the public demo shows a down part and its cause (BR-016, BR-106)', () => {
  beforeAll(() => {
    if (!hadWindow) g.window = { location: { origin: 'https://demo.test', search: '' } };
  });
  afterAll(() => {
    if (!hadWindow) delete g.window;
  });

  test('storefront’s checkout runs out of memory; raising it clears the card', () => {
    const store = getStore();
    const d = HANDLERS['diagnosis.app']!({ stack: 'storefront' }, store) as AppDiagnosis;
    expect(d.rule).toBe('memory');
    expect(d.headline).toBe('checkout keeps running out of memory.');
    expect(d.fix).toMatchObject({ kind: 'memory', serviceId: 'svc-checkout', toBytes: 512 * 1024 ** 2, cpus: 0.5 });
    expect(d.scope).toBe('checkout is running 1 of 2 copies. The other 3 parts are running.');
    expect(d.also.map((f) => f.kind)).toEqual(['rollback', 'retry']);

    HANDLERS['services.update']!({ id: 'svc-checkout', resources: { limits: { memoryBytes: 512 * 1024 ** 2, cpus: 0.5 } } }, store);
    expect(HANDLERS['diagnosis.app']!({ stack: 'storefront' }, store)).toBeNull();
  });

  test('an app with nothing down has nothing to say', () => {
    expect(HANDLERS['diagnosis.app']!({ stack: 'data' }, getStore())).toBeNull();
  });
});
