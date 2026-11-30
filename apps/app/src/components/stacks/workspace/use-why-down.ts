import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_DIAGNOSIS_SETTINGS, memoryWords, type DiagnosisFix } from '@swarmy/core';
import { useTRPC } from '@/integrations/trpc';
import { useSetVariable } from './use-set-variable';
import { memoryUpdate, putBackWords } from './why-down-model';

/** The app's diagnosis (`diagnosis.app`), re-read every `pollMs` (DEFAULT_DIAGNOSIS_SETTINGS). */
export function useAppDiagnosis(stack: string, enabled = true) {
  const trpc = useTRPC();
  return useQuery({ ...trpc.diagnosis.app.queryOptions({ stack }), enabled, refetchInterval: DEFAULT_DIAGNOSIS_SETTINGS.pollMs });
}

export interface WhyDownActions {
  run: (fix: DiagnosisFix) => Promise<void>;
  setVariable: (fix: Extract<DiagnosisFix, { kind: 'set-variable' }>, value: string) => Promise<void>;
  /** After `RollbackConfirm` put a version back: the done words, and this app re-read. */
  putBack: (label: string) => void;
  pending: boolean;
  /** Why the last fix didn't apply, shown on the card (never only a toast; BR-106). */
  error: string | null;
  /** What the last fix started; cleared when the cause or its fix changes. */
  done: string | null;
}

/**
 * Each fix runs through the action that already owns it, with that action's
 * policy check and audit row (BR-007): `services.update` (memory, a plain
 * variable), `services.setSecretVar` (a secret), `services.restart` (retry).
 * Put back runs through `RollbackConfirm` (`releases.rollback`). `causeKey`
 * names the cause on screen; when it changes, the last outcome is cleared.
 */
export function useWhyDownActions(stack: string, causeKey: string): WhyDownActions {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const update = useMutation(trpc.services.update.mutationOptions());
  const restart = useMutation(trpc.services.restart.mutationOptions());
  const variable = useSetVariable();

  React.useEffect(() => {
    setDone(null);
    setError(null);
  }, [causeKey]);

  const settle = (words: string): void => {
    setError(null);
    setDone(words);
    // Only what a fix changes: this app's diagnosis, the live parts and the releases.
    for (const queryKey of [trpc.diagnosis.app.queryKey({ stack }), trpc.inventory.get.queryKey(), trpc.services.pathKey(), trpc.releases.pathKey()]) {
      void qc.invalidateQueries({ queryKey });
    }
  };
  const fail = (e: unknown): void => {
    setDone(null);
    setError(e instanceof Error ? e.message : String(e));
  };

  const attempt = async (work: () => Promise<string>): Promise<void> => {
    try {
      settle(await work());
    } catch (e) {
      fail(e);
    }
  };

  const run = (fix: DiagnosisFix): Promise<void> =>
    attempt(async () => {
      if (fix.kind === 'memory') {
        await update.mutateAsync(memoryUpdate(fix));
        return `${fix.part} is restarting with ${memoryWords(fix.toBytes)}, one copy at a time.`;
      }
      if (fix.kind !== 'retry') throw new Error('That fix opens on its own page.');
      await restart.mutateAsync({ id: fix.serviceId });
      return `Starting ${fix.part} again.`;
    });

  const setVariable: WhyDownActions['setVariable'] = (fix, value) =>
    attempt(async () => {
      const kind = await variable.set(fix, value);
      return `${fix.key} is set${kind === 'secret' ? ' as a secret' : ''}; ${fix.part} restarts with it, one copy at a time.`;
    });

  const putBack = (label: string): void => settle(putBackWords(label));

  return { run, setVariable, putBack, pending: update.isPending || restart.isPending || variable.pending, error, done };
}
