import { beforeEach, describe, expect, it } from 'bun:test';
import type { LogLine } from '@swarmy/core';
import type { SwarmServiceInfo } from '@swarmy/core/protocol';
import type { OrgContext } from '../context';
import { clearDiagnosisReads, diagnoseAppDown } from './diagnosis.service';

beforeEach(() => clearDiagnosisReads());

const MB = 1024 ** 2;

const svc = (name: string, extra: Partial<SwarmServiceInfo> = {}): SwarmServiceInfo => ({
  id: `id-${name}`,
  name,
  image: `ghcr.io/acme/${name}:1`,
  mode: 'replicated',
  desiredReplicas: 1,
  runningReplicas: 1,
  createdAt: 0,
  updatedAt: 0,
  labels: { 'com.docker.stack.namespace': 'shop' },
  networks: [],
  env: [],
  ports: [],
  secrets: [],
  configs: [],
  ...extra,
});

const crashing = (name: string, lastError: string, failingSinceAgoMs = 2 * 60_000): SwarmServiceInfo =>
  svc(name, {
    runningReplicas: 0,
    taskHealth: { recentFailures: 3, lastError, lastErrorAt: Date.now() - 30_000, failingSince: Date.now() - failingSinceAgoMs, starting: false },
  });

interface Opts {
  services: SwarmServiceInfo[];
  /** Raw `docker service inspect` per service name. */
  inspect?: Record<string, unknown>;
  logs?: string[] | 'fail';
  releases?: Record<string, unknown>[];
}

function mockCtx(o: Opts) {
  const calls = { inventoryOrg: [] as string[], releaseWhere: [] as unknown[], dispatched: [] as string[], logTargets: [] as unknown[] };
  const ctx = {
    activeOrgId: 'org-a',
    user: { id: 'u1' },
    db: {
      release: {
        findMany: async (q: { where: unknown }) => {
          calls.releaseWhere.push(q.where);
          return o.releases ?? [];
        },
      },
    },
    hub: {
      liveInventory: (orgId: string) => {
        calls.inventoryOrg.push(orgId);
        return { services: o.services, containers: [] };
      },
      managerNode: () => 'mgr-1',
      isOnline: () => true,
      onlineNodeIds: () => ['mgr-1'],
      latestContainers: () => [],
      nodeInfoFor: () => ({ hostname: 'mgr-1', labels: {} }),
      dispatch: async (_node: string, cmd: string, payload: { service: string }) => {
        calls.dispatched.push(`${cmd}:${payload.service}`);
        return { inspect: o.inspect?.[payload.service] };
      },
      subscribeLogLines: (_node: string, payload: { target: unknown }) => {
        calls.logTargets.push(payload.target);
        if (o.logs === 'fail') throw new Error('agent went away');
        const lines = (o.logs ?? []).map((message, seq): LogLine => ({ seq, stream: 'stdout', ts: null, message }));
        return (async function* () {
          yield* lines;
        })();
      },
    },
  } as unknown as OrgContext;
  return { ctx, calls };
}

const inspectOf = (name: string, extra: { env?: string[]; memory?: number; cpus?: number } = {}) => ({
  Spec: {
    Name: name,
    TaskTemplate: {
      ContainerSpec: { Image: `ghcr.io/acme/${name}:1`, Env: extra.env ?? [] },
      ...(extra.memory ? { Resources: { Limits: { MemoryBytes: extra.memory, NanoCPUs: (extra.cpus ?? 1) * 1e9 } } } : {}),
    },
  },
});

describe('diagnoseAppDown — the org wall (BR-009)', () => {
  it('reads only the caller’s org inventory and releases', async () => {
    const { ctx, calls } = mockCtx({ services: [crashing('shop_web', 'task: non-zero exit (1)')] });
    await diagnoseAppDown(ctx, { stack: 'shop' });
    expect(calls.inventoryOrg.every((id) => id === 'org-a')).toBe(true);
    expect(calls.releaseWhere).toEqual([{ orgId: 'org-a', stackName: 'shop' }]);
  });

  it('throws NOT_FOUND for an app the org doesn’t have', async () => {
    const { ctx } = mockCtx({ services: [svc('other_web', { labels: { 'com.docker.stack.namespace': 'other' } })] });
    await expect(diagnoseAppDown(ctx, { stack: 'shop' })).rejects.toThrow(/not found/i);
  });
});

describe('diagnoseAppDown — reads only what Docker already knows (BR-106, BR-111)', () => {
  it('returns null and dispatches nothing when every part is up', async () => {
    const { ctx, calls } = mockCtx({ services: [svc('shop_web'), svc('shop_api')] });
    expect(await diagnoseAppDown(ctx, { stack: 'shop' })).toBeNull();
    expect(calls.dispatched).toEqual([]);
    expect(calls.logTargets).toEqual([]);
  });

  it('reads the broken part’s live spec and logs, and raises its memory', async () => {
    const { ctx, calls } = mockCtx({
      services: [crashing('shop_web', 'task: non-zero exit (137)'), svc('shop_api')],
      inspect: { shop_web: inspectOf('shop_web', { memory: 256 * MB, cpus: 0.5 }) },
      logs: ['booting\nlistening on :3000\n'],
    });
    const d = (await diagnoseAppDown(ctx, { stack: 'shop' }))!;
    expect(calls.dispatched).toEqual(['service.inspect:shop_web']);
    expect(calls.logTargets).toEqual([{ kind: 'service', service: 'shop_web' }]);
    expect(d.rule).toBe('memory');
    expect(d.part).toEqual({ id: 'id-shop_web', name: 'shop_web', short: 'web' });
    expect(d.fix).toEqual({ kind: 'memory', serviceId: 'id-shop_web', part: 'web', fromBytes: 256 * MB, toBytes: 512 * MB, cpus: 0.5 });
    expect(d.logTail).toEqual(['booting', 'listening on :3000']);
    expect(d.scope).toBe('The other part is running.');
  });

  it('names a missing variable from the logs, and never returns a variable’s value (BR-010)', async () => {
    const { ctx } = mockCtx({
      services: [crashing('shop_api', 'task: non-zero exit (1)')],
      inspect: { shop_api: inspectOf('shop_api', { env: ['PORT=8080', 'API_TOKEN=tok_live_s3cr3t'] }) },
      logs: ['Error: Missing required environment variable: DATABASE_URL'],
    });
    const d = (await diagnoseAppDown(ctx, { stack: 'shop' }))!;
    expect(d.fix).toEqual({ kind: 'set-variable', serviceId: 'id-shop_api', serviceName: 'shop_api', part: 'api', key: 'DATABASE_URL' });
    expect(JSON.stringify(d)).not.toContain('tok_live_s3cr3t');
  });

  it('still answers when the logs and the spec can’t be read', async () => {
    const { ctx } = mockCtx({ services: [crashing('shop_web', 'task: non-zero exit (1)')], logs: 'fail' });
    const d = (await diagnoseAppDown(ctx, { stack: 'shop' }))!;
    expect(d.rule).toBe('crash');
    expect(d.fix.kind).toBe('retry');
    expect(d.logTail).toEqual([]);
  });

  const row = (id: string, status: string, agoMs: number, tag: string) => ({
    id,
    stackName: 'shop',
    status,
    imagesJson: [{ name: 'web', image: `ghcr.io/acme/web:${tag}` }],
    actor: 'ana@acme.dev',
    strategyJson: null,
    healthGateJson: null,
    notes: null,
    createdAt: new Date(Date.now() - agoMs),
  });

  it('puts back the last healthy release when the failures began right after a deploy', async () => {
    const { ctx } = mockCtx({
      services: [crashing('shop_web', 'task: non-zero exit (1)')],
      releases: [row('r2', 'FAILED', 5 * 60_000, '2.0.0'), row('r1', 'HEALTHY', 86_400_000, '1.9.0')],
    });
    const d = (await diagnoseAppDown(ctx, { stack: 'shop' }))!;
    expect(d.fix.kind).toBe('rollback');
    expect(d.fix.kind === 'rollback' ? [d.fix.release.id, d.fix.label] : null).toEqual(['r1', 'v1.9.0']);
  });

  it('reads when the failures began from the agent, so a deploy made during them is not blamed (DR-059)', async () => {
    const { ctx } = mockCtx({
      services: [crashing('shop_web', 'task: non-zero exit (1)', 60 * 60_000)],
      releases: [row('r2', 'FAILED', 5 * 60_000, '2.0.0'), row('r1', 'HEALTHY', 86_400_000, '1.9.0')],
    });
    const d = (await diagnoseAppDown(ctx, { stack: 'shop' }))!;
    expect(d.fix.kind).toBe('retry');
  });

  it('keeps a part’s reads briefly, so a second viewer sends nothing to the agent', async () => {
    const { ctx, calls } = mockCtx({ services: [crashing('shop_web', 'task: non-zero exit (1)')] });
    await diagnoseAppDown(ctx, { stack: 'shop' });
    await diagnoseAppDown(ctx, { stack: 'shop' });
    expect(calls.dispatched).toEqual(['service.inspect:shop_web']);
    expect(calls.logTargets.length).toBe(1);
  });

  it('reads fresh once the service changes, so a fix just applied is never offered again', async () => {
    const web = crashing('shop_web', 'task: non-zero exit (1)');
    const { ctx, calls } = mockCtx({ services: [web] });
    await diagnoseAppDown(ctx, { stack: 'shop' });
    web.updatedAt = 1_000; // a fix updated the service (a new spec version)
    await diagnoseAppDown(ctx, { stack: 'shop' });
    expect(calls.dispatched).toEqual(['service.inspect:shop_web', 'service.inspect:shop_web']);
    expect(calls.logTargets.length).toBe(2);
  });

  it('says what the health check runs from the live spec when no copy is up', async () => {
    const { ctx } = mockCtx({
      // Swarm's own health kill; a plain exit 137 would read as memory.
      services: [crashing('shop_web', 'unhealthy container')],
      inspect: {
        shop_web: {
          Spec: {
            Name: 'shop_web',
            TaskTemplate: {
              ContainerSpec: { Image: 'ghcr.io/acme/shop_web:1', Healthcheck: { Test: ['CMD', 'curl', '-f', 'http://localhost/health'] } },
              Resources: { Limits: { MemoryBytes: 256 * MB } },
            },
          },
        },
      },
    });
    const d = (await diagnoseAppDown(ctx, { stack: 'shop' }))!;
    expect(d.rule).toBe('healthcheck');
    expect(d.cause).toContain('“curl -f http://localhost/health”');
  });
});
