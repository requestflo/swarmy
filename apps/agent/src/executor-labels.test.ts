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
  // `dropState`: the socket drops the snapshot frame, then a redial carries the result.
  const state = { dropState: false };
  const conn = {
    send(type: string, payload: Record<string, unknown>) {
      if (state.dropState && type === 'serviceState') return false;
      sent.push({ type, payload });
      return true;
    },
  } as unknown as AgentConnection;
  return { sent, conn, state };
}

const relabel = {
  v: 1, id: CMD, ts: 0, type: 'updateServiceLabels',
  payload: { commandId: CMD, service: 'site_web', add: { 'swarmy.env': 'production' }, removeKeys: [], confirm: true },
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
    expect((sent[done]!.payload.result as { confirmed?: boolean }).confirmed).toBe(true);
    const states = sent.map((m, i) => [m, i] as const).filter(([m]) => m.type === 'serviceState');
    expect(states).toHaveLength(1);
    expect(states[0]![1]).toBeLessThan(done);
    expect(labelsIn(states[0]![0])['swarmy.env']).toBe('production');
  });

  it('a timer snapshot listed before the change never lands after the fresh one', async () => {
    const m = manager();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let relabelled!: () => void;
    const updated = new Promise<void>((r) => (relabelled = r));
    let first = true;
    let staleRead!: () => void;
    const read = new Promise<void>((r) => (staleRead = r));
    const d = m.docker as unknown as Record<string, (...a: never[]) => Promise<unknown>>;
    const list = d.listServices!.bind(d);
    const update = d.updateServiceLabels!.bind(d);
    d.listServices = async () => {
      if (!first) return list();
      first = false;
      const stale = await list(); // read before the label update
      staleRead();
      await gate; // and answered late
      return stale;
    };
    d.updateServiceLabels = (async (...a: never[]) => {
      await read;
      const out = await update(...a);
      queueMicrotask(relabelled);
      return out;
    }) as never;
    const { sent, conn } = capture();
    const tick = sendServiceState(m.docker, conn);
    const command = handleCommand(m.docker, conn, relabel);
    await updated;
    // Answer the stale list late. With the queue the command waits for it;
    // without, the command would finish first and the stale list land last.
    setTimeout(release, 30);
    await Promise.all([tick, command]);

    const states = sent.filter((x) => x.type === 'serviceState');
    expect(labelsIn(states.at(-1)!)['swarmy.env']).toBe('production');
    const done = result(sent);
    expect(sent.slice(0, done).filter((x) => x.type === 'serviceState').at(-1)).toBe(states.at(-1));
  });

  it('merges waiting snapshots: at most one runs and one waits', async () => {
    const m = manager();
    let lists = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const d = m.docker as unknown as Record<string, unknown>;
    d.listServices = async () => {
      lists += 1;
      if (lists === 1) await gate;
      return [];
    };
    const { conn } = capture();
    const firstCall = sendServiceState(m.docker, conn);
    while (lists === 0) await Promise.resolve(); // the first one is now listing
    const calls = [firstCall, ...Array.from({ length: 4 }, () => sendServiceState(m.docker, conn))];
    release();
    await Promise.all(calls);
    expect(lists).toBe(2);
  });

  it('a hung listing is given up, so later snapshots still run', async () => {
    const { env } = await import('./env');
    const saved = env.SNAPSHOT_TIMEOUT_MS;
    env.SNAPSHOT_TIMEOUT_MS = 20;
    try {
      const m = manager();
      let calls = 0;
      const d = m.docker as unknown as Record<string, unknown>;
      d.listServices = () => (++calls === 1 ? new Promise(() => {}) : Promise.resolve([]));
      const { sent, conn } = capture();
      await sendServiceState(m.docker, conn); // hangs, then times out
      await sendServiceState(m.docker, conn);
      expect(sent.filter((x) => x.type === 'serviceState')).toHaveLength(1);
    } finally {
      env.SNAPSHOT_TIMEOUT_MS = saved;
    }
  });

  it('without confirm, answers first and pushes the inventory after (reconcile workers)', async () => {
    const { sent, conn } = capture();
    const plain = { ...relabel, payload: { ...(relabel as { payload: object }).payload, confirm: undefined } } as unknown as ControllerEnvelope;
    await handleCommand(manager().docker, conn, plain);
    const done = result(sent);
    expect(sent[done]!.payload.status).toBe('succeeded');
    expect(sent.slice(0, done).some((x) => x.type === 'serviceState')).toBe(false);
  });

  it('fails when the snapshot cannot be listed, so the controller never acts on old labels', async () => {
    const { sent, conn } = capture();
    await handleCommand(manager({ listServices: async () => { throw new Error('docker busy'); } }).docker, conn, relabel);
    expect(sent[result(sent)]!.payload.status).toBe('failed');
    expect((sent[result(sent)]!.payload.error as { code: string }).code).toBe('E_UNCONFIRMED');
  });

  it('fails with E_UNCONFIRMED when the node is no longer an active swarm manager', async () => {
    const { sent, conn } = capture();
    await handleCommand(manager({ swarmState: async () => 'pending' }).docker, conn, relabel);
    expect(sent[result(sent)]!.payload.status).toBe('failed');
    expect((sent[result(sent)]!.payload.error as { code: string }).code).toBe('E_UNCONFIRMED');
  });

  it('fails with E_UNCONFIRMED when the snapshot frame was dropped by a closing socket', async () => {
    const { sent, conn, state } = capture();
    state.dropState = true;
    await handleCommand(manager().docker, conn, relabel);
    expect((sent[result(sent)]!.payload.error as { code: string }).code).toBe('E_UNCONFIRMED');
  });
});
