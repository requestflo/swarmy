import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { fixLabel, type AppDiagnosis, type DiagnosisFix } from '@swarmy/core';
import { Button, Input } from '@swarmy/ui';
import { variableKind } from './why-down-model';
import { RollbackConfirm } from '@/components/releases/rollback-confirm';
import type { WhyDownActions } from './use-why-down';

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
      />
    );
  }
  if (fix.kind === 'set-variable') return <SetVariable fix={fix} variant={variant} actions={actions} />;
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

/**
 * "Set DATABASE_URL": the one typed field and its button (two steps, BR-107).
 * Masked as soon as the name or the value looks secret (BR-010).
 */
function SetVariable({
  fix,
  variant,
  actions,
}: {
  fix: Extract<DiagnosisFix, { kind: 'set-variable' }>;
  variant: 'default' | 'outline';
  actions: WhyDownActions;
}): React.JSX.Element {
  const [value, setValue] = React.useState('');
  const secret = variableKind(fix.key, value) === 'secret';
  return (
    <form
      className="flex min-w-0 flex-1 basis-72 flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) void actions.setVariable(fix, value);
      }}
    >
      <Input
        aria-label={`Value of ${fix.key}`}
        autoComplete="off"
        spellCheck={false}
        type={secret ? 'password' : 'text'}
        value={value}
        placeholder={`Value of ${fix.key}`}
        onChange={(e) => setValue(e.target.value)}
        className="h-9 min-w-0 flex-1 basis-48 font-mono text-[12.5px]"
      />
      <Button type="submit" variant={variant} className={TOUCH} disabled={!value || actions.pending}>
        {fixLabel(fix)}
      </Button>
    </form>
  );
}
