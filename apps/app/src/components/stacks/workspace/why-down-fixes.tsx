import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { fixLabel, type AppDiagnosis, type DiagnosisFix } from '@swarmy/core';
import { Button } from '@swarmy/ui';
import { RollbackConfirm } from '@/components/releases/rollback-confirm';
import type { WhyDownActions } from './use-why-down';
import { WhyDownSetVariable } from './why-down-set-variable';

const TOUCH = 'pointer-coarse:min-h-11';

/** The fix (the page's one coral button) and the quieter ways forward after it. */
export function WhyDownFixes({ d, actions }: { d: AppDiagnosis; actions: WhyDownActions }): React.JSX.Element {
  return (
    <>
      {[d.fix, ...d.also].map((fix, i) => (
        <FixButton key={fix.kind} fix={fix} stack={d.stack} primary={i === 0} actions={actions} />
      ))}
    </>
  );
}

function FixButton({
  fix,
  stack,
  primary,
  actions,
}: {
  fix: DiagnosisFix;
  stack: string;
  primary: boolean;
  actions: WhyDownActions;
}): React.JSX.Element {
  const variant = primary ? 'default' : 'outline';
  if (fix.kind === 'rollback') {
    return (
      <RollbackConfirm
        release={fix.release}
        label={fix.label}
        trigger={<Button variant={variant} className={TOUCH}>{fixLabel(fix)}</Button>}
        // Like the other fixes: the card says what started and re-reads this app.
        onDone={() => actions.putBack(fix.label)}
      />
    );
  }
  if (fix.kind === 'set-variable') return <WhyDownSetVariable fix={fix} variant={variant} actions={actions} />;
  if (fix.kind === 'open') {
    return (
      <Button asChild variant={variant} className={TOUCH}>
        {fix.place === 'registry' ? (
          <Link to="/ci">{fix.label}</Link>
        ) : fix.place === 'variables' ? (
          <Link to="/stacks/$name/config" params={{ name: stack }}>{fix.label}</Link>
        ) : (
          <Link to="/stacks/$name" params={{ name: stack }} search={{ part: fix.serviceId }}>{fix.label}</Link>
        )}
      </Button>
    );
  }
  return (
    <Button variant={variant} className={TOUCH} disabled={actions.pending} onClick={() => void actions.run(fix)}>
      {fixLabel(fix)}
    </Button>
  );
}
