/** `updateServiceLabels` round-trip, with the optional `confirm` (BR-011: the protocol only grows; BR-008). */
import { describe, expect, it } from 'bun:test';
import { UpdateServiceLabelsMsg, UpdateServiceLabelsPayload } from './commands';

const ID = '00000000-0000-4000-8000-0000000000cc';

describe('updateServiceLabels', () => {
  it('parses a minimal payload with defaults, and confirm stays absent for older senders', () => {
    const p = UpdateServiceLabelsPayload.parse({ commandId: ID, service: 'shop_web' });
    expect(p.add).toEqual({});
    expect(p.removeKeys).toEqual([]);
    expect(p.confirm).toBeUndefined();
  });

  it('carries confirm', () => {
    expect(UpdateServiceLabelsPayload.parse({ commandId: ID, service: 's', confirm: true }).confirm).toBe(true);
    expect(UpdateServiceLabelsPayload.safeParse({ commandId: ID, service: 's', confirm: 'yes' }).success).toBe(false);
  });

  it('rejects a payload with no service, and a wrong type literal', () => {
    expect(UpdateServiceLabelsPayload.safeParse({ commandId: ID }).success).toBe(false);
    const msg = UpdateServiceLabelsMsg.parse({ type: 'updateServiceLabels', payload: { commandId: ID, service: 's' } });
    expect(msg.type).toBe('updateServiceLabels');
    expect(UpdateServiceLabelsMsg.safeParse({ type: 'restartService', payload: { commandId: ID, service: 's' } }).success).toBe(false);
  });
});
