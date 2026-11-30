import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { memoryWords, type DiagnosisFix } from '@swarmy/core';
import { useTRPC } from '@/integrations/trpc';
import { useSetVariable } from './use-set-variable';
import { memoryUpdate } from './why-down-model';

/** How often the card re-reads while the app needs you (a part's last lines are read each time). */
export const WHY_DOWN_POLL_MS = 15_000;

/** The app's diagnosis (`diagnosis.app`); mounted only while something in it is down. */
export function useAppDiagnosis(stack: string) {
  const trpc = useTRPC();
  return useQuery({ ...trpc.diagnosis.app.queryOptions({ stack }), refetchInterval: WHY_DOWN_POLL_MS });
}

export interface WhyDownActions {
  run: (fix: DiagnosisFix) => Promise<void>;
  setVariable: (fix: Extract<DiagnosisFix, { kind: 'set-variable' }>, value: string) => Promise<void>;
  pending: boolean;
  /** Why the last fix didn't apply, shown on the card (never only a toast; BR-106). */
  error: string | null;
  /** What the last fix started. */
  done: string | null;
}

/**
 * Each fix runs through the action that already owns it, with that action's
 * policy check and audit row (BR-007): `services.update` (memory, a plain
 * variable), `services.setSecretVar` (a secret), `services.restart` (retry).
 * Put back runs through `RollbackConfirm` (`releases.rollback`).
 */
export function useWhyDownActions(): WhyDownActions {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const update = useMutation(trpc.services.update.mutationOptions());
  const restart = useMutation(trpc.services.restart.mutationOptions());
  const variable = useSetVariable();

  const settle = (words: string): void => {
    setError(null);
    setDone(words);
    void qc.invalidateQueries();
  };
  const fail = (e: unknown): void => {
    setDone(null);
    setError(e instanceof Error ? e.message : String(e));
  };

  const run = async (fix: DiagnosisFix): Promise<void> => {
    try {
      if (fix.kind === 'memory') {
        await update.mutateAsync(memoryUpdate(fix));
        settle(`${fix.part} is restarting with ${memoryWords(fix.toBytes)}, one copy at a time.`);
      } else if (fix.kind === 'retry') {
        await restart.mutateAsync({ id: fix.serviceId });
        settle(`Starting ${fix.part} again.`);
      }
    } catch (e) {
      fail(e);
    }
  };

  const setVariable: WhyDownActions['setVariable'] = async (fix, value) => {
    try {
      const kind = await variable.set(fix, value);
      settle(`${fix.key} is set${kind === 'secret' ? ' as a secret' : ''}; ${fix.part} restarts with it, one copy at a time.`);
    } catch (e) {
      fail(e);
    }
  };

  return { run, setVariable, pending: update.isPending || restart.isPending || variable.pending, error, done };
}
