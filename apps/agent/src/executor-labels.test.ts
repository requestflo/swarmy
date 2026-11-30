/**
 * A label change reaches the controller's live inventory before its result
 * does. Admission reads `swarmy.env=production` from that inventory, so a
 * deploy sent the moment `guardrails.setStackEnv` returns must already see the
 * label, or it gets past the production guardrails (BR-008; e2e check 8).
 */
import { describe, expect, it } from 'bun:test';
import type { DockerClient } from '@swarmy/core/docker';
import type { ControllerEnvelope } from '@swarmy/core/protocol';
import type { AgentConnection } from './connection';
import { handleCommand } from './executor';
import { sendServiceState } from './snapshots';

const CMD = '00000000-0000-4000-8000-0000000000bb';

function manager(over: Partial<Record<string, unknown>> = {}) {
  const labels: Record<string, string> = {};
  return {
    labels,
    docker: {
      updateServiceLabels: async (_s: string, add: Record<string, string>, removeKeys: string[]) => {
        Object.assign(labels, add);
        for (const k of removeKeys) delete labels[k];
        return 'svc-id';
      },
      swarmState: async () => 'active',
      isManager: async () => true,
      listServices: async () => [{ id: 'svc-id', name: 'site_web', labels: { ...labels } }],
      listContainers: async () => [],
      listNodes: async () => [],
      ...over,
    } as unknown as DockerClient,
  };
}

function capture() {
  const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const conn = { send: (type: string, payload: Record<string, unknown>) => sent.push({ type, payload }) } as unknown as AgentConnection;
  return { sent, conn };
}

const relabel = {
  v: 1, id: CMD, ts: 0, type: 'updateServiceLabels',
  payload: { commandId: CMD, service: 'site_web', add: { 'swarmy.env': 'production' }, removeKeys: [] },
} as unknown as ControllerEnvelope;

const result = (sent: ReturnType<typeof capture>['sent']) =>
  sent.findIndex((m) => m.type === 'commandResult' && m.payload.status !== 'running');
const labelsIn = (m: { payload: Record<string, unknown> }) =>
  (m.payload.services as Array<{ labels: Record<string, string> }>)[0]?.labels ?? {};

describe('updateServiceLabels', () => {
  it('sends the relabelled service snapshot, once, before the succeeded result', async () => {
    const { sent, conn } = capture();
    await handleCommand(manager().docker, conn, relabel);

    const done = result(sent);
    expect(sent[done]!.payload.status).toBe('succeeded');
    const states = sent.map((m, i) => [m, i] as const).filter(([m]) => m.type === 'serviceState');
    expect(states).toHaveLength(1);
    expect(states[0]![1]).toBeLessThan(done);
    expect(labelsIn(states[0]![0])['swarmy.env']).toBe('production');
  });

  it('a timer snapshot listed before the change never lands after the fresh one', async () => {
    const m = manager();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    const list = m.docker.listServices.bind(m.docker);
    (m.docker as unknown as { listServices: () => Promise<unknown> }).listServices = async () => {
      if (!first) return list();
      first = false;
      const stale = await list(); // read before the label update
      await gate; // and answered late
      return stale;
    };
    const { sent, conn } = capture();
    const tick = sendServiceState(m.docker, conn);
    const command = handleCommand(m.docker, conn, relabel);
    await Bun.sleep(5);
    release();
    await Promise.all([tick, command]);

    const states = sent.filter((x) => x.type === 'serviceState');
    expect(labelsIn(states.at(-1)!)['swarmy.env']).toBe('production');
    const done = result(sent);
    expect(sent.slice(0, done).filter((x) => x.type === 'serviceState').at(-1)).toBe(states.at(-1));
  });

  it('fails when the snapshot cannot be listed, so the controller never acts on old labels', async () => {
    const { sent, conn } = capture();
    await handleCommand(manager({ listServices: async () => { throw new Error('docker busy'); } }).docker, conn, relabel);
    expect(sent[result(sent)]!.payload.status).toBe('failed');
  });

  it('fails without sending an empty list when the swarm is not active', async () => {
    const { sent, conn } = capture();
    await handleCommand(manager({ swarmState: async () => 'pending' }).docker, conn, relabel);
    expect(sent[result(sent)]!.payload.status).toBe('failed');
    expect(sent.slice(0, result(sent)).some((x) => x.type === 'serviceState')).toBe(false);
  });
});
