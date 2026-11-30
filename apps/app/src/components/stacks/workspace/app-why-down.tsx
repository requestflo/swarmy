import * as React from 'react';
import { Button } from '@swarmy/ui';
import { Depth, NextAction } from '@/components/calm';
import type { AppItem } from '@/components/apps/use-apps';
import { CardSkeleton } from '@/components/states';
import { useAppDiagnosis, useWhyDownActions } from './use-why-down';
import { WhyDownFixes } from './why-down-fixes';
import { fixTech, tailAtSummary, whyDownEyebrow, whyDownTone } from './why-down-model';

/**
 * "Why is my app down?" at the top of the app (BR-106, BR-107, BR-110): the
 * cause in a sentence, how much of the app it takes down, and the one fix as
 * the page's coral button, with Retry or Put back beside it. Read from what
 * Docker knows, so it works on a fresh install with no logs or AI set up.
 */
export function AppWhyDown({ app, fallback }: { app: AppItem; fallback: React.ReactNode }): React.JSX.Element {
  const q = useAppDiagnosis(app.name);
  const cause = q.data ? `${q.data.part.id}:${q.data.rule}:${q.data.fix.kind}` : '';
  const actions = useWhyDownActions(app.name, cause);

  if (q.isPending) return <CardSkeleton lines={3} />;
  // A failed refetch keeps showing the last answer; the error card is for no answer at all.
  if (q.isError && !q.data) {
    return (
      <NextAction
        eyebrow="What’s wrong"
        tone={app.words.tone}
        title={app.words.say}
        actions={<Button onClick={() => void q.refetch()}>Look again</Button>}
      >
        swarmy couldn’t read why just now: {q.error.message}
      </NextAction>
    );
  }
  const d = q.data;
  // Nothing failing by the time it looked (it may have come back): never an empty space.
  if (!d) return <>{fallback}</>;

  const tail = d.logTail.length ? <LogTail lines={d.logTail} /> : null;
  return (
    <NextAction
      eyebrow={whyDownEyebrow(d)}
      tone={whyDownTone(d)}
      title={d.headline}
      tech={[...d.evidence, fixTech(d.fix)].join(' · ')}
      actions={<WhyDownFixes d={d} actions={actions} />}
    >
      <p>
        {d.cause} {d.scope}
      </p>
      <p className="text-foreground/80 mt-1.5">{d.plan}</p>
      {tail ? tailAtSummary(d) ? tail : <Depth at="controls">{tail}</Depth> : null}
      {actions.error ? (
        <p role="alert" className="text-tone-bad mt-1.5">
          That didn’t apply: {actions.error}
        </p>
      ) : actions.done ? (
        <p role="status" className="text-tone-ok mt-1.5">
          {actions.done} This clears once it stays up.
        </p>
      ) : null}
    </NextAction>
  );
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
