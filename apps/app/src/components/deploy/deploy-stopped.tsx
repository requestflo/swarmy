import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@swarmy/ui';
import { NextAction } from '@/components/calm';
import { CardSkeleton } from '@/components/states';
import { useAppDiagnosis, useWhyDownActions } from '@/components/stacks/workspace/use-why-down';
import { WhyDownCard, WhyDownOutcome } from '@/components/stacks/workspace/why-down-card';
import { diagnosisCauseKey } from '@/components/stacks/workspace/why-down-model';
import { ChangeAndRedeploy } from './change-and-redeploy';
import type { DeployAgain } from './deploy-again';
import { deployStopWords, diagnosisSpeaksFor } from './deploy-stop';
import type { DeployStep } from './deploy-steps';
import type { DeployWatch } from './use-deploy-progress';

const TOUCH = 'pointer-coarse:min-h-11';

/**
 * A deploy that went out and then stopped, never a dead end (BR-106, DR-060).
 * A part that won't start is explained by the same rules as "why is my app
 * down?" (DR-059): the cause in plain words and its one fix (more memory,
 * the missing variable, put back) with Retry beside it. Change and redeploy
 * is always there, back to the form with every value kept. When the rules
 * have no answer (the certificate, or the part is up again by the time
 * swarmy looks) it still says why and offers the next action.
 */
export function DeployStopped({
  stack,
  watch,
  failed,
  again,
}: {
  stack: string;
  watch: DeployWatch;
  failed: DeployStep;
  again: DeployAgain | null;
}): React.JSX.Element {
  const speaks = diagnosisSpeaksFor(failed);
  const q = useAppDiagnosis(stack, speaks);
  const actions = useWhyDownActions(stack, diagnosisCauseKey(q.data ?? null));
  const change = <ChangeAndRedeploy stack={stack} again={again} />;

  if (speaks && q.isPending) return <CardSkeleton lines={3} />;
  // A failed refetch keeps the last answer (the card never flips to an error over good data).
  if (speaks && q.data) return <WhyDownCard d={q.data} actions={actions} eyebrow="Why it stopped" extra={change} />;

  const primary = watch.primary;
  const part = primary ? (primary.name.startsWith(`${stack}_`) ? primary.name.slice(stack.length + 1) : primary.name) : null;
  const words = deployStopWords(failed, {
    part,
    host: watch.domain?.host ?? null,
    certError: watch.domain?.status?.certificate?.error ?? null,
    reading: q.isError ? 'error' : 'none',
  });
  const lead =
    words.lead === 'address' ? (
      <Button asChild className={TOUCH}>
        <Link to="/stacks/$name/network" params={{ name: stack }}>
          Check its address
        </Link>
      </Button>
    ) : primary && part ? (
      <Button className={TOUCH} disabled={actions.pending} onClick={() => void actions.run({ kind: 'retry', serviceId: primary.id, part })}>
        Retry
      </Button>
    ) : null;
  return (
    <NextAction
      eyebrow="Why it stopped"
      tone="bad"
      title={words.headline}
      tech={[failed.tech, words.lead === 'retry' && primary ? `services.restart · ${primary.name}` : null].filter(Boolean).join(' · ') || undefined}
      actions={
        <>
          {lead}
          {lead ? change : <ChangeAndRedeploy stack={stack} again={again} primary />}
          {q.isError ? (
            <Button variant="ghost" className={TOUCH} onClick={() => void q.refetch()}>
              Look again
            </Button>
          ) : null}
        </>
      }
    >
      <p>{words.cause}</p>
      <WhyDownOutcome actions={actions} />
    </NextAction>
  );
}
