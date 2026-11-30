import { describe, expect, it } from 'bun:test';
import type { ReleaseView } from '@swarmy/core';
import {
  fixTech,
  memoryUpdate,
  putBackWords,
  tailAtSummary,
  valueFieldType,
  variableKind,
  whyDownEyebrow,
  whyDownFallback,
  whyDownTone,
} from './why-down-model';

describe('the “Set X” field and Put back (BR-010, BR-106)', () => {
  it('masks the value from the start; only the eye button shows it', () => {
    expect(valueFieldType(false)).toBe('password');
    expect(valueFieldType(true)).toBe('text');
  });

  it('says what Put back started, like the other fixes', () => {
    expect(putBackWords('v1.9.0')).toBe('Putting v1.9.0 back, one copy at a time.');
  });
});

describe('why-down card with no diagnosis (BR-106, never stuck)', () => {
  it('falls back to the resilience gap, else to “Needs you”, never to nothing', () => {
    expect(whyDownFallback([{ title: 'one server' }])).toBe('resilience');
    expect(whyDownFallback([])).toBe('needs-you');
    expect(whyDownFallback(undefined)).toBe('needs-you');
  });
});

const MB = 1024 ** 2;
const REL: ReleaseView = {
  id: 'r1',
  stackName: 'shop',
  status: 'healthy',
  images: [{ name: 'web', image: 'ghcr.io/acme/web:1.9.0' }],
  actor: null,
  strategy: null,
  healthGate: null,
  notes: null,
  createdAt: '2026-11-30T10:00:00Z',
};

describe('why-down card model (BR-106, BR-110)', () => {
  it('reads down as crimson and partly down as amber', () => {
    expect(whyDownTone({ state: 'down' })).toBe('bad');
    expect(whyDownTone({ state: 'partly' })).toBe('warn');
  });

  it('leads with the last lines only when they are all swarmy has', () => {
    expect(tailAtSummary({ rule: 'unknown', quote: null, logTail: ['a'] })).toBe(true);
    expect(tailAtSummary({ rule: 'crash', quote: null, logTail: ['a'] })).toBe(true);
    expect(tailAtSummary({ rule: 'crash', quote: 'Error: x', logTail: ['Error: x'] })).toBe(false);
    expect(tailAtSummary({ rule: 'memory', quote: null, logTail: ['a'] })).toBe(false);
    expect(tailAtSummary({ rule: 'unknown', quote: null, logTail: [] })).toBe(false);
  });

  it('keeps the CPU limit when raising memory, and leaves it out when there was none', () => {
    const fix = { kind: 'memory', serviceId: 'svc-web', part: 'web', fromBytes: 256 * MB, toBytes: 512 * MB } as const;
    expect(memoryUpdate({ ...fix, cpus: 0.5 })).toEqual({ id: 'svc-web', resources: { limits: { memoryBytes: 512 * MB, cpus: 0.5 } } });
    expect(memoryUpdate({ ...fix, cpus: null })).toEqual({ id: 'svc-web', resources: { limits: { memoryBytes: 512 * MB } } });
  });

  it('stores a secret-looking variable as a secret, judged by its value too (BR-010)', () => {
    expect(variableKind('STRIPE_SECRET_KEY')).toBe('secret');
    expect(variableKind('PUBLIC_URL', 'https://shop.example')).toBe('plain');
    // A connection string with a password is a secret, whatever its name.
    expect(variableKind('DATABASE_URL', 'postgres://app:hunter2@db:5432/app')).toBe('secret');
    expect(variableKind('DATABASE_URL', 'postgres://db:5432/app')).toBe('plain');
  });

  it('heads the card “Why it’s down” only when nothing is running', () => {
    expect(whyDownEyebrow({ state: 'down' })).toBe('Why it’s down');
    expect(whyDownEyebrow({ state: 'partly' })).toBe('What’s wrong');
  });

  it('names the existing action each fix runs', () => {
    expect(fixTech({ kind: 'memory', serviceId: 's', part: 'web', fromBytes: 256 * MB, toBytes: 512 * MB, cpus: null })).toBe(
      'services.update · web limits.memory 256 MB → 512 MB · rolling',
    );
    expect(fixTech({ kind: 'rollback', release: REL, label: 'v1.9.0' })).toBe('releases.rollback · redeploys ghcr.io/acme/web:1.9.0 as a new release');
    expect(fixTech({ kind: 'retry', serviceId: 's', part: 'web' })).toBe('services.restart · web · service update --force');
  });
});
