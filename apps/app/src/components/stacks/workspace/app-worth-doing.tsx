import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@swarmy/ui';
import { NextAction } from '@/components/calm';
import type { AppItem } from '@/components/apps/use-apps';
import { AppWhyDown } from './app-why-down';
import type { AppFacts } from './use-app-facts';

/**
 * The app's one next action (the page's only coral button): why a part is
 * down and its fix first (`AppWhyDown`), else the worst resilience gap for
 * this app. Nothing → nothing.
 */
export function AppWorthDoing({ app, f }: { app: AppItem; f: AppFacts }): React.JSX.Element | null {
  const stack = app.name;
  if (app.words.attention) return <AppWhyDown app={app} />;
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
      If a server fails, this is where {stack} could stop. Fixing it takes a few minutes and changes nothing else.
    </NextAction>
  );
}
