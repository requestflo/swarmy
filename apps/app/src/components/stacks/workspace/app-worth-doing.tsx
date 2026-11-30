import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@swarmy/ui';
import { NextAction } from '@/components/calm';
import type { AppItem } from '@/components/apps/use-apps';
import { AppWhyDown } from './app-why-down';
import type { AppFacts } from './use-app-facts';
import { whyDownFallback } from './why-down-model';

/**
 * The app's one next action (the page's only coral button): why a part is
 * down and its fix first (`AppWhyDown`), else the worst resilience gap for
 * this app. While the app needs you, something always shows (BR-106).
 */
export function AppWorthDoing({ app, f }: { app: AppItem; f: AppFacts }): React.JSX.Element | null {
  const problem = <ResilienceGap app={app} f={f} />;
  if (app.words.attention) {
    // No diagnosis (it may have just come back): the resilience gap, else "Needs you".
    const fallback = whyDownFallback(f.problems) === 'resilience' ? problem : <NeedsYou app={app} />;
    return <AppWhyDown app={app} fallback={fallback} />;
  }
  return f.problems?.[0] ? problem : null;
}

function ResilienceGap({ app, f }: { app: AppItem; f: AppFacts }): React.JSX.Element | null {
  const p = f.problems?.[0];
  if (!p) return null;
  return (
    <NextAction
      eyebrow="Worth doing"
      tone={p.severity === 'crit' ? 'bad' : p.severity === 'info' ? 'info' : 'warn'}
      title={p.title}
      tech={`${p.check}${p.resource ? ` · ${p.resource}` : ''} · ${p.detail} ${p.fixHint}`}
      actions={
        <Button asChild>
          <Link to={p.fixPath}>{p.fixLabel}</Link>
        </Button>
      }
    >
      If a server fails, this is where {app.name} could stop. Fixing it takes a few minutes and changes nothing else.
    </NextAction>
  );
}

/** The app needs you but swarmy found nothing failing when it looked: say so, and where to look. */
function NeedsYou({ app }: { app: AppItem }): React.JSX.Element {
  return (
    <NextAction
      eyebrow="Needs you"
      tone={app.words.tone}
      title={app.words.say}
      actions={
        <Button asChild>
          <Link to="/stacks/$name/releases" params={{ name: app.name }}>See its releases</Link>
        </Button>
      }
    >
      When swarmy looked, nothing in {app.name} was failing, so it may have just come back. This card updates on its own.
    </NextAction>
  );
}
