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

const CMD = '00000000-0000-4000-8000-0000000000bb';

function manager() {
  const labels: Record<string, string> = {};
  return {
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
  } as unknown as DockerClient;
}

describe('updateServiceLabels', () => {
  it('sends the relabelled service snapshot before the succeeded result', async () => {
    const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const conn = { send: (type: string, payload: Record<string, unknown>) => sent.push({ type, payload }) } as unknown as AgentConnection;
    const envlp = {
      v: 1, id: CMD, ts: 0, type: 'updateServiceLabels',
      payload: { commandId: CMD, service: 'site_web', add: { 'swarmy.env': 'production' }, removeKeys: [] },
    } as unknown as ControllerEnvelope;

    await handleCommand(manager(), conn, envlp);

    const done = sent.findIndex((m) => m.type === 'commandResult' && m.payload.status === 'succeeded');
    const state = sent.findIndex((m) => m.type === 'serviceState');
    expect(done).toBeGreaterThan(-1);
    expect(state).toBeGreaterThan(-1);
    expect(state).toBeLessThan(done);
    const services = sent[state]!.payload.services as Array<{ labels: Record<string, string> }>;
    expect(services[0]!.labels['swarmy.env']).toBe('production');
  });
});
