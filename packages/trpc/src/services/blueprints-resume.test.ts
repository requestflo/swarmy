import { describe, expect, it } from 'bun:test';
import type { ServiceSpec } from '@swarmy/core/protocol';
import type { OrgContext } from '../context';
import { BLUEPRINT_LABEL, deployBlueprint, resumableStack, withBlueprintLabel } from './blueprints.service';

/**
 * DR-060 (a template is retried from its failed step): a run that stopped
 * part-way leaves its data behind under the app's name, so a plain retry
 * was refused ("already exists"). A retry (`resume`) may go over what a run
 * of the SAME template made, and nothing else.
 */

const ALL_OFF = ['noLatestTagInProd', 'minDbReplicasProd', 'requireBackupPolicy', 'requireHealthcheck', 'requireResourceLimits', 'requireSignedImagesProd', 'noPrivilegedContainers', 'noHostPortsProd'].map(
  (id) => ({ id, enabled: false, severity: 'block' }),
);

const STACK = 'com.docker.stack.namespace';

function fakeCtx(seed: ServiceSpec[] = []) {
  const deployed: ServiceSpec[] = [];
  const audits: Array<{ action: string; metadata: Record<string, unknown> }> = [];
  const live = new Map<string, ServiceSpec>(seed.map((s) => [s.name, s]));
  const ctx = {
    activeOrgId: 'org1',
    user: { id: 'user1' },
    membership: { role: 'admin', orgId: 'org1' },
    db: {
      node: { findFirst: async () => null, findMany: async () => [{ id: 'n1' }] },
      guardrailConfig: { findUnique: async () => ({ rulesJson: ALL_OFF, productionSafetyMode: false }) },
      exposureConfig: { findUnique: async () => null },
      backupSchedule: { count: async () => 0 },
      auditLog: {
        create: async ({ data }: { data: { action: string; metadata: Record<string, unknown> } }) => {
          audits.push(data);
          return data;
        },
      },
      emailConfig: { findUnique: async () => null },
      registryConfig: { findUnique: async () => null },
    },
    hub: {
      liveInventory: () => ({
        services: [...live.values()].map((s) => ({
          id: `id-${s.name}`, name: s.name, image: s.image, mode: 'replicated', desiredReplicas: 1, runningReplicas: 1,
          createdAt: 0, updatedAt: 0, labels: s.labels ?? {}, networks: [], env: Object.entries(s.env ?? {}).map(([k, v]) => `${k}=${v}`),
          ports: [], secrets: (s.secrets ?? []).map((r) => r.source), configs: [], mounts: [],
        })),
        containers: [],
      }),
      isOnline: () => true,
      onlineNodeIds: () => ['n1'],
      managerNode: () => 'n1',
      managerNodes: () => ['n1'],
      nodeInventory: () => [],
      nodeInfoFor: () => ({ availability: 'active' }),
      swarmStateFor: () => 'active',
      swarmNodeIdFor: () => 'swarm-1',
      dispatch: async (_node: string, command: string, payload: Record<string, any>) => {
        if (command === 'service.deploy') {
          deployed.push(payload.spec);
          live.set(payload.spec.name, payload.spec);
        }
        if (command === 'secret.list') return { secrets: [] };
        if (command === 'secret.create') return { id: `id-${payload.name}`, name: payload.name };
        if (command === 'volume.list') return { volumes: [] };
        return {};
      },
    },
  } as unknown as OrgContext;
  return { ctx, deployed, audits };
}

const params = { name: 'blog', size: 'm' as const, options: {} };
/** What a stopped run of a template with a database step leaves: managed data under the app's name. */
const leftData: ServiceSpec = { name: 'blog_main-primary', image: 'postgres:17', labels: { [STACK]: 'blog', 'swarmy.managed': 'true' } };

describe('resumableStack (pure) — DR-060', () => {
  const part = (stack: string, labels: Record<string, string>) => ({ stack, labels });

  it('an empty name, or one holding only managed data, can be retried into', () => {
    expect(resumableStack([], 'blog', 'ghost')).toBe(true);
    expect(resumableStack([part('blog', { 'swarmy.managed': 'true' })], 'blog', 'ghost')).toBe(true);
  });

  it('parts the same template made can be gone over; another template’s or app’s cannot', () => {
    expect(resumableStack([part('blog', { [BLUEPRINT_LABEL]: 'ghost' })], 'blog', 'ghost')).toBe(true);
    expect(resumableStack([part('blog', { [BLUEPRINT_LABEL]: 'n8n' })], 'blog', 'ghost')).toBe(false);
    expect(resumableStack([part('blog', {})], 'blog', 'ghost')).toBe(false);
  });

  it('only looks under its own name', () => {
    expect(resumableStack([part('shop', {})], 'blog', 'ghost')).toBe(true);
  });

  it('withBlueprintLabel keeps the part’s own labels', () => {
    const spec: { labels?: Record<string, string> } = { labels: { a: '1' } };
    expect(withBlueprintLabel(spec, 'ghost').labels).toEqual({ a: '1', [BLUEPRINT_LABEL]: 'ghost' });
  });
});

describe('deployBlueprint resume — Retry from the failed step (DR-060, BR-106)', () => {
  it('without resume, data a stopped run left still takes the name', async () => {
    const { ctx } = fakeCtx([leftData]);
    await expect(deployBlueprint(ctx, { id: 'ghost', params })).rejects.toThrow('already exists');
  });

  it('a retry goes over what the stopped run left, and says it was a retry in the audit', async () => {
    const { ctx, deployed, audits } = fakeCtx([leftData]);
    const r = await deployBlueprint(ctx, { id: 'ghost', params, resume: true });
    expect(r.ok).toBe(true);
    expect(deployed.map((s) => s.name).sort()).toEqual(['blog_ghost', 'blog_mysql']);
    const audit = audits.find((a) => a.action === 'blueprints.deploy');
    expect(audit?.metadata.resumed).toBe(true);
  });

  it('every part a template deploys carries which template made it', async () => {
    const { ctx, deployed } = fakeCtx();
    await deployBlueprint(ctx, { id: 'ghost', params });
    for (const s of deployed) expect(s.labels?.[BLUEPRINT_LABEL]).toBe('ghost');
  });

  it('a changed redeploy of the same template isn’t refused for its own parts', async () => {
    const { ctx } = fakeCtx();
    await deployBlueprint(ctx, { id: 'ghost', params });
    await expect(deployBlueprint(ctx, { id: 'ghost', params: { ...params, size: 's' } })).rejects.toThrow('already exists');
    // With resume it runs its steps (the fake hub can't inspect a live spec, so only the first is checked).
    const again = await deployBlueprint(ctx, { id: 'ghost', params: { ...params, size: 's' }, resume: true });
    expect(again.steps[0]?.status).toBe('succeeded');
  });

  it('a retry never goes over another app, and says so in plain words', async () => {
    const other: ServiceSpec = { name: 'blog_web', image: 'nginx:1.27', labels: { [STACK]: 'blog' } };
    const { ctx, deployed } = fakeCtx([other]);
    await expect(deployBlueprint(ctx, { id: 'ghost', params, resume: true })).rejects.toThrow(
      'Something else already uses the name blog, so swarmy won’t deploy over it. Pick another name.'.replace('’', "'"),
    );
    expect(deployed).toEqual([]);
  });
});
