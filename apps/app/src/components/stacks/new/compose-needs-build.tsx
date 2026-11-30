import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { needsBuildWords, type NeedsBuild } from '@swarmy/core/compose';
import { Button } from '@swarmy/ui';
import { NextAction } from '@/components/calm';

/**
 * A service with `build:` and no `image:` (BR-106, DR-060): said before the
 * person presses Deploy, with why in plain words and the one next action.
 * swarmy builds from a git repo on a builder (DR-012, DR-013), so the way
 * forward is the git deploy; the repo is named when the compose points at one.
 */
export function ComposeNeedsBuild({ list }: { list: NeedsBuild[] }): React.JSX.Element {
  const names = list.map((n) => n.service);
  return (
    <NextAction
      eyebrow="Needs building first"
      tone="warn"
      title={`${names.length === 1 ? names[0] : `${names.length} services`} can’t go out from a pasted file.`}
      tech={`${list.map((n) => `${n.service}.build ${n.context ?? '(no context)'}`).join(' · ')} · stacks.deployFromCompose answers 400 BUILD_NEEDED`}
      actions={
        <Button asChild className="pointer-coarse:min-h-11">
          <Link to="/deploy" search={{ source: 'git' }}>
            Deploy it from its git repo
          </Link>
        </Button>
      }
    >
      {needsBuildWords(list)}
    </NextAction>
  );
}
