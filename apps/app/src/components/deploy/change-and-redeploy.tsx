import * as React from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Button } from '@swarmy/ui';
import { keepDraft, type DeployAgain } from './deploy-again';

const TOUCH = 'pointer-coarse:min-h-11';

/**
 * "Change and redeploy" (BR-106, DR-060): back to the form the deploy came
 * from with every value it was sent with, so the person changes one thing
 * and deploys again. Without those values (it was sent from another tab, or
 * the page was reloaded) it opens the app's own settings instead.
 */
export function ChangeAndRedeploy({
  stack,
  again,
  primary = false,
}: {
  stack: string;
  again: DeployAgain | null;
  primary?: boolean;
}): React.JSX.Element {
  const navigate = useNavigate();
  const variant = primary ? 'default' : 'outline';
  if (!again) {
    return (
      <Button asChild variant={variant} className={TOUCH}>
        <Link to="/stacks/$name/config" params={{ name: stack }}>
          Change its settings
        </Link>
      </Button>
    );
  }
  const go = (): void => {
    keepDraft(again);
    if (again.kind === 'template') {
      void navigate({ to: '/deploy/$template', params: { template: again.template }, search: { name: again.params.name } });
    } else {
      void navigate({ to: '/stacks/new' });
    }
  };
  return (
    <Button variant={variant} className={TOUCH} onClick={go}>
      Change and redeploy
    </Button>
  );
}
