import * as React from 'react';
import { EyeIcon, EyeOffIcon } from 'lucide-react';
import { fixLabel, type DiagnosisFix } from '@swarmy/core';
import { Button, Input } from '@swarmy/ui';
import type { WhyDownActions } from './use-why-down';
import { valueFieldType } from './why-down-model';

const TOUCH = 'pointer-coarse:min-h-11';

/**
 * "Set DATABASE_URL": the one typed field and its button (two steps, BR-107).
 * The value is masked from the start, whatever it looks like (BR-010); the eye
 * button shows it to the person typing it.
 */
export function WhyDownSetVariable({
  fix,
  variant,
  actions,
}: {
  fix: Extract<DiagnosisFix, { kind: 'set-variable' }>;
  variant: 'default' | 'outline';
  actions: WhyDownActions;
}): React.JSX.Element {
  const [value, setValue] = React.useState('');
  const [shown, setShown] = React.useState(false);
  return (
    <form
      className="flex min-w-0 flex-1 basis-72 flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) void actions.setVariable(fix, value);
      }}
    >
      <span className="flex min-w-0 flex-1 basis-48 items-center gap-1">
        <Input
          aria-label={`Value of ${fix.key}`}
          autoComplete="off"
          spellCheck={false}
          type={valueFieldType(shown)}
          value={value}
          placeholder={`Value of ${fix.key}`}
          onChange={(e) => setValue(e.target.value)}
          className="h-9 min-w-0 flex-1 font-mono text-[12.5px]"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={shown ? `Hide the value of ${fix.key}` : `Show the value of ${fix.key}`}
          aria-pressed={shown}
          className={TOUCH}
          onClick={() => setShown((s) => !s)}
        >
          {shown ? <EyeOffIcon aria-hidden className="size-4" /> : <EyeIcon aria-hidden className="size-4" />}
        </Button>
      </span>
      <Button type="submit" variant={variant} className={TOUCH} disabled={!value || actions.pending}>
        {fixLabel(fix)}
      </Button>
    </form>
  );
}
