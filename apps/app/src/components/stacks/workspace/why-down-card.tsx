import * as React from 'react';
import type { AppDiagnosis } from '@swarmy/core';
import { Depth, NextAction } from '@/components/calm';
import type { WhyDownActions } from './use-why-down';
import { WhyDownFixes } from './why-down-fixes';
import { fixTech, tailAtSummary, whyDownEyebrow, whyDownTone } from './why-down-model';

/**
 * One diagnosis as a card (BR-106, BR-110): the cause in a sentence, how much
 * of the app it takes down, the fix as the coral button with the quieter ways
 * forward beside it, and what the last fix did, on the card. Shared by the
 * app's Overview ("Why is my app down?") and a deploy that stopped
 * (`deploy/deploy-stopped`), which adds "Change and redeploy" as `extra`.
 */
export function WhyDownCard({
  d,
  actions,
  eyebrow,
  extra,
}: {
  d: AppDiagnosis;
  actions: WhyDownActions;
  eyebrow?: string;
  /** More ways forward after the diagnosis's own. */
  extra?: React.ReactNode;
}): React.JSX.Element {
  const tail = d.logTail.length ? <LogTail lines={d.logTail} /> : null;
  return (
    <NextAction
      eyebrow={eyebrow ?? whyDownEyebrow(d)}
      tone={whyDownTone(d)}
      title={d.headline}
      tech={[...d.evidence, fixTech(d.fix)].join(' · ')}
      actions={
        <>
          <WhyDownFixes d={d} actions={actions} />
          {extra}
        </>
      }
    >
      <p>
        {d.cause} {d.scope}
      </p>
      <p className="text-foreground/80 mt-1.5">{d.plan}</p>
      {tail ? tailAtSummary(d) ? tail : <Depth at="controls">{tail}</Depth> : null}
      <WhyDownOutcome actions={actions} />
    </NextAction>
  );
}

/** What the last fix did, or why it didn't apply, on the card (never only a toast; BR-106). */
export function WhyDownOutcome({ actions }: { actions: Pick<WhyDownActions, 'error' | 'done'> }): React.JSX.Element | null {
  if (actions.error) {
    return (
      <p role="alert" className="text-tone-bad mt-1.5">
        That didn’t apply: {actions.error}
      </p>
    );
  }
  return actions.done ? (
    <p role="status" className="text-tone-ok mt-1.5">
      {actions.done} This clears once it stays up.
    </p>
  ) : null;
}

/** The part's last printed lines, newest at the bottom. */
function LogTail({ lines }: { lines: string[] }): React.JSX.Element {
  return (
    <pre
      aria-label="What it printed last"
      className="calm-code mt-2 max-h-48 overflow-auto rounded-lg px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap"
    >
      {lines.slice(-12).join('\n')}
    </pre>
  );
}
