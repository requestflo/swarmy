import * as React from 'react';
import { Button } from '@swarmy/ui';
import { NextAction } from '@/components/calm';
import type { AppItem } from '@/components/apps/use-apps';
import { CardSkeleton } from '@/components/states';
import { useAppDiagnosis, useWhyDownActions } from './use-why-down';
import { WhyDownCard } from './why-down-card';
import { diagnosisCauseKey } from './why-down-model';

/**
 * "Why is my app down?" at the top of the app (BR-106, BR-107, BR-110): the
 * cause in a sentence, how much of the app it takes down, and the one fix as
 * the page's coral button, with Retry or Put back beside it. Read from what
 * Docker knows, so it works on a fresh install with no logs or AI set up.
 */
export function AppWhyDown({ app, fallback }: { app: AppItem; fallback: React.ReactNode }): React.JSX.Element {
  const q = useAppDiagnosis(app.name);
  const actions = useWhyDownActions(app.name, diagnosisCauseKey(q.data ?? null));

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
  return <WhyDownCard d={d} actions={actions} />;
}
