import * as React from 'react';
import { CheckCircle2Icon, Loader2Icon, MinusCircleIcon, XCircleIcon } from 'lucide-react';
import type { BlueprintDeployResultView, BlueprintStepStatus } from '@swarmy/core';
import { Button } from '@swarmy/ui';
import { Depth, NextAction } from '@/components/calm';
import { DeploySecretsBanner } from '@/components/deploy/deploy-secrets-banner';
import { templateStop } from './template-stop';

const TOUCH = 'pointer-coarse:min-h-11';

function StatusIcon({ status }: { status: BlueprintStepStatus }): React.JSX.Element {
  if (status === 'succeeded') return <CheckCircle2Icon aria-hidden className="text-tone-ok size-4" />;
  if (status === 'failed') return <XCircleIcon aria-hidden className="text-tone-bad size-4" />;
  return <MinusCircleIcon aria-hidden className="text-tone-idle size-4" />;
}

/**
 * A run that stopped before the app itself went out (so there is no app page
 * to watch). Never a dead end (BR-106, DR-060): the step it stopped at and why
 * in plain words, what is kept, then Retry from the failed step and Change and
 * redeploy, both on screen. A retry that is refused says so here too. The
 * one-time reveals from the steps that did run stay below. Every run that got
 * the app out lands on the app page instead (components/deploy/deploy-flow).
 */
export function BlueprintDeployResult({
  result,
  onRetry,
  onChange,
  pending,
  error,
}: {
  result: BlueprintDeployResultView;
  onRetry: () => void;
  onChange: () => void;
  pending: boolean;
  /** Why the last retry didn't go out, if it didn't. */
  error: string | null;
}): React.JSX.Element {
  const stop = templateStop(result);
  const retryLeads = stop?.lead !== 'change';
  const retry = (
    <Button key="retry" variant={retryLeads ? 'default' : 'outline'} className={TOUCH} disabled={pending} onClick={onRetry}>
      {pending ? <Loader2Icon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
      {pending ? 'Trying again…' : 'Retry from the failed step'}
    </Button>
  );
  const change = (
    <Button key="change" variant={retryLeads ? 'outline' : 'default'} className={TOUCH} disabled={pending} onClick={onChange}>
      Change and redeploy
    </Button>
  );
  return (
    <div className="flex flex-col gap-4">
      <NextAction
        eyebrow="Stopped"
        tone="bad"
        title={stop?.headline ?? `${result.stackName} didn’t go out.`}
        tech={stop ? `step ${stop.index + 1} of ${result.steps.length} · ${stop.step.label} · ${stop.step.kind} · blueprints.deploy resume` : undefined}
        actions={retryLeads ? [retry, change] : [change, retry]}
      >
        <p>
          {stop?.cause ?? 'It stopped without saying why.'} {stop?.kept ?? ''}
        </p>
        {stop ? <p className="text-foreground/80 mt-1.5">{stop.plan}</p> : null}
        {error ? (
          <p role="alert" className="text-tone-bad mt-1.5">
            That didn’t go out: {error}
          </p>
        ) : null}
      </NextAction>
      <ol aria-label="What ran" className="calm-card divide-border divide-y">
        {result.steps.map((step, i) => (
          <li key={`${step.kind}-${i}`} className="flex items-start gap-3 px-4 py-2.5">
            <span className="pt-0.5">
              <StatusIcon status={step.status} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium">{step.label}</p>
              {step.status === 'skipped' ? <p className="text-muted-foreground text-xs">Not run yet: it comes after the stop.</p> : null}
              <Depth at="controls">
                {step.detail ? <p className="mono-data text-muted-foreground text-[11px]">{step.detail}</p> : null}
                {step.error ? <p className="mono-data text-tone-bad text-[11px] break-words">{step.error}</p> : null}
              </Depth>
            </div>
          </li>
        ))}
      </ol>
      <DeploySecretsBanner notes={result.notes} />
    </div>
  );
}
