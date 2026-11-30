import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { DiagnosisFix } from '@swarmy/core';
import { useTRPC } from '@/integrations/trpc';
import { variableKind } from './why-down-model';

type SetVariableFix = Extract<DiagnosisFix, { kind: 'set-variable' }>;

/**
 * "Set X" from the why-down card. The kind is decided from the key AND the
 * typed value (BR-010): a secret goes through `services.setSecretVar` with
 * env delivery, so the app reads it as `X` and the value never enters the
 * spec; a plain value merges into the env through `services.update`, the
 * Variables tab's own path. Both are `service.configure` and audited (BR-007).
 * Throws the server's own message, which the card shows.
 */
export function useSetVariable(): { set: (fix: SetVariableFix, value: string) => Promise<'secret' | 'plain'>; pending: boolean } {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const secret = useMutation(trpc.services.setSecretVar.mutationOptions());
  const update = useMutation(trpc.services.update.mutationOptions());

  const set = async (fix: SetVariableFix, value: string): Promise<'secret' | 'plain'> => {
    const kind = variableKind(fix.key, value);
    if (kind === 'secret') {
      await secret.mutateAsync({ id: fix.serviceId, key: fix.key, value, delivery: 'env' });
    } else {
      // Always the live env, never a cached copy, before merging one key into it.
      const cur = await qc.fetchQuery({ ...trpc.services.get.queryOptions({ id: fix.serviceId }), staleTime: 0 });
      const env = Object.entries({ ...cur.env, [fix.key]: value }).map(([key, v]) => ({ key, value: v }));
      await update.mutateAsync({ id: fix.serviceId, env });
    }
    return kind;
  };
  return { set, pending: secret.isPending || update.isPending };
}
