import { describe, expect, it } from 'bun:test';
import { GUARDRAIL_RULE_IDS } from '@swarmy/core';
import type { OrgContext } from '../context';
import {
  coerceDecisionViolations,
  defaultGuardrailRules,
  encodeGuardrailRules,
  GUARDRAIL_DEFAULTS,
  parseGuardrailRules,
  recentDecisions,
  setStackEnv,
} from './guardrails.service';

describe('defaultGuardrailRules', () => {
  it('covers every rule id in display order with fresh param copies', () => {
    const a = defaultGuardrailRules();
    const b = defaultGuardrailRules();
    expect(a.map((r) => r.id)).toEqual([...GUARDRAIL_RULE_IDS]);
    a.find((r) => r.id === 'minDbReplicasProd')!.params.n = 99;
    expect(b.find((r) => r.id === 'minDbReplicasProd')!.params.n).toBe(2);
    expect(GUARDRAIL_DEFAULTS.minDbReplicasProd.params.n).toBe(2);
  });
});

describe('parseGuardrailRules — the rulesJson codec', () => {
  it('null / junk / non-array degrade to the full default set', () => {
    for (const raw of [null, undefined, 'junk', 42, { not: 'an array' }]) {
      const rules = parseGuardrailRules(raw);
      expect(rules).toEqual(defaultGuardrailRules());
    }
  });

  it('merges stored entries over defaults and drops unknown ids', () => {
    const rules = parseGuardrailRules([
      { id: 'noLatestTagInProd', enabled: false, severity: 'warn' },
      { id: 'minDbReplicasProd', params: { n: 3 } },
      { id: 'someFutureRule', enabled: true }, // unknown → dropped
      'garbage',
      null,
    ]);
    expect(rules.map((r) => r.id)).toEqual([...GUARDRAIL_RULE_IDS]);
    const latest = rules.find((r) => r.id === 'noLatestTagInProd')!;
    expect(latest.enabled).toBe(false);
    expect(latest.severity).toBe('warn');
    expect(latest.prodOnly).toBe(true); // derived, not storable
    expect(rules.find((r) => r.id === 'minDbReplicasProd')!.params.n).toBe(3);
    // untouched rule keeps its default
    expect(rules.find((r) => r.id === 'noPrivilegedContainers')!.enabled).toBe(true);
  });

  it('coerces bad field types back to defaults (never bricks the gate)', () => {
    const rules = parseGuardrailRules([
      { id: 'minDbReplicasProd', enabled: 'yes', severity: 'fatal', params: { n: 'two', m: 5 } },
    ]);
    const r = rules.find((x) => x.id === 'minDbReplicasProd')!;
    expect(r.enabled).toBe(true); // default
    expect(r.severity).toBe('block'); // default
    expect(r.params.n).toBe(2); // 'two' rejected → default kept
    expect(r.params.m).toBe(5); // extra numeric param allowed
  });

  it('round-trips through encodeGuardrailRules', () => {
    const edited = defaultGuardrailRules().map((r) =>
      r.id === 'requireHealthcheck' ? { ...r, enabled: true, severity: 'block' as const } : r,
    );
    expect(parseGuardrailRules(encodeGuardrailRules(edited))).toEqual(edited);
    // prodOnly is derived — it must not be persisted
    for (const e of encodeGuardrailRules(edited)) expect('prodOnly' in e).toBe(false);
  });
});

describe('coerceDecisionViolations — audit metadata → typed violations', () => {
  it('reads well-formed violations and defaults severity to block', () => {
    const v = coerceDecisionViolations({
      violations: [
        { rule: 'guardrails/no-latest-tag-in-prod', severity: 'block', message: 'm1', resource: 'web' },
        { rule: 'exposure/new-published-port', severity: 'warn', message: 'm2' },
        { rule: 'guardrails/x', severity: 'weird', message: 'm3' },
      ],
    });
    expect(v).toHaveLength(3);
    expect(v[0]).toEqual({
      rule: 'guardrails/no-latest-tag-in-prod',
      severity: 'block',
      message: 'm1',
      resource: 'web',
    });
    expect(v[1]!.severity).toBe('warn');
    expect(v[1]!.resource).toBeUndefined();
    expect(v[2]!.severity).toBe('block');
  });

  it('junk metadata degrades to an empty list', () => {
    expect(coerceDecisionViolations(null)).toEqual([]);
    expect(coerceDecisionViolations({})).toEqual([]);
    expect(coerceDecisionViolations({ violations: 'nope' })).toEqual([]);
    expect(coerceDecisionViolations({ violations: [{ rule: 1 }, null, 'x'] })).toEqual([]);
  });
});

describe('recentDecisions — the override reason rides along', () => {
  it('shows the reason an admin gave, and nothing when none was recorded', async () => {
    const at = new Date('2026-10-20T10:00:00Z');
    const rows = [
      { id: 2n, action: 'service.deploy.override', ts: at, targetId: 'web', metadata: { violations: [], reason: 'hotfix' }, actor: { name: 'Ada', email: null } },
      { id: 1n, action: 'guardrails.deploy.blocked', ts: at, targetId: 'shop', metadata: { violations: [] }, actor: null },
    ];
    const ctx = { activeOrgId: 'o1', db: { auditLog: { findMany: async () => rows } } } as unknown as OrgContext;
    const [over, blocked] = await recentDecisions(ctx, { limit: 10 });
    expect(over).toMatchObject({ id: '2', kind: 'overridden', actor: 'Ada', stack: 'web', reason: 'hotfix' });
    expect(blocked).toMatchObject({ id: '1', kind: 'blocked' });
    expect(blocked && 'reason' in blocked).toBe(false);
  });
});

describe('setStackEnv (BR-008, BR-007)', () => {
  const svc = (name: string) => ({
    id: name, name, image: 'web:1', mode: 'replicated', desiredReplicas: 1, runningReplicas: 1, createdAt: 0, updatedAt: 0,
    labels: { 'com.docker.stack.namespace': 'shop' },
  });
  function rig(fail?: { at: string; code?: string; message?: string }, opts: { oldAgent?: boolean } = {}) {
    const sent: any[] = [];
    const audits: any[] = [];
    const services = [svc('shop_a'), svc('shop_b'), svc('shop_c')];
    const hub = {
      liveInventory: () => ({ services, containers: [] }),
      isOnline: () => true,
      managerNode: () => 'mgr',
      dispatch: async (_n: string, cmd: string, payload: any) => {
        sent.push({ cmd, payload });
        if (fail && payload.service === fail.at) throw Object.assign(new Error(fail.message ?? 'the change was made, but…'), fail.code ? { code: fail.code } : {});
        // An older agent ignores confirm; its next snapshot carries the label.
        if (opts.oldAgent) {
          const s = services.find((x) => x.name === payload.service)!;
          setTimeout(() => { (s.labels as Record<string, string>)['swarmy.env'] = 'production'; }, 5);
          return { serviceId: payload.service };
        }
        return { serviceId: payload.service, confirmed: true };
      },
    };
    const ctx = { hub, activeOrgId: 'org', user: { id: 'u' }, db: { auditLog: { create: async (a: any) => audits.push(a.data) } } } as unknown as OrgContext;
    return { ctx, sent, audits };
  }

  it('asks the agent to confirm every label before the result', async () => {
    const { ctx, sent, audits } = rig();
    await setStackEnv(ctx, { stack: 'shop', production: true });
    expect(sent.map((s) => [s.cmd, s.payload.confirm])).toEqual([
      ['service.updateLabels', true], ['service.updateLabels', true], ['service.updateLabels', true],
    ]);
    expect(audits).toHaveLength(1);
  });

  it('audits the services already relabelled when a later one fails', async () => {
    const { ctx, audits } = rig({ at: 'shop_b', code: 'E_UNCONFIRMED' });
    await expect(setStackEnv(ctx, { stack: 'shop', production: true })).rejects.toThrow();
    const meta = JSON.parse(JSON.stringify(audits[0].metadata));
    expect(meta).toMatchObject({ production: true, outcome: 'incomplete', services: ['shop_a', 'shop_b'], notChanged: ['shop_c'] });
  });

  it('audits a failed attempt too, and names the outcome when nothing changed', async () => {
    const { ctx, audits } = rig({ at: 'shop_a', message: 'docker said no' });
    await expect(setStackEnv(ctx, { stack: 'shop', production: true })).rejects.toThrow('docker said no');
    expect(JSON.parse(JSON.stringify(audits[0].metadata))).toMatchObject({ outcome: 'incomplete', services: [], unknown: [], notChanged: ['shop_a', 'shop_b', 'shop_c'] });
  });

  it('a timeout counts as unknown, and the error says the stack is only partly marked', async () => {
    const { ctx, audits } = rig({ at: 'shop_b', message: 'command timeout' });
    await expect(setStackEnv(ctx, { stack: 'shop', production: true })).rejects.toThrow(
      'shop is only partly marked production (command timeout): done for shop_a; unknown for shop_b; not done for shop_c',
    );
    expect(JSON.parse(JSON.stringify(audits[0].metadata))).toMatchObject({ services: ['shop_a'], unknown: ['shop_b'], notChanged: ['shop_c'] });
  });

  it('an offline node was never sent the command, so it counts as not changed', async () => {
    const { ctx, audits } = rig({ at: 'shop_b', message: 'node mgr is offline' });
    await expect(setStackEnv(ctx, { stack: 'shop', production: true })).rejects.toThrow('not done for shop_b, shop_c');
    expect(JSON.parse(JSON.stringify(audits[0].metadata))).toMatchObject({ services: ['shop_a'], unknown: [], notChanged: ['shop_b', 'shop_c'] });
  });

  it('with an older agent, waits until the live inventory shows the label', async () => {
    const { ctx, audits } = rig(undefined, { oldAgent: true });
    await setStackEnv(ctx, { stack: 'shop', production: true });
    expect(audits[0].metadata.services).toEqual(['shop_a', 'shop_b', 'shop_c']);
  });
});
