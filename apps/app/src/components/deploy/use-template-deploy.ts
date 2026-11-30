import * as React from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { BlueprintDeployResultView, BlueprintMetaView, BlueprintParamsInput } from '@swarmy/core';
import { useTRPC } from '@/integrations/trpc';
import { dropDraft } from './deploy-again';
import { landOnDeployedApp } from './deploy-handoff';

/**
 * Deploy a template with the Configure page's params (`blueprints.deploy`).
 * Once the app itself went out it lands on the app page's "Deploying → It's
 * live" state, result, one-time reveals and the values it was sent with
 * carried over in memory (`landOnDeployedApp`). A run that stopped before the
 * app existed stays here with its way forward (BR-106): `retry` runs it again
 * from the failed step and `change` goes back to the form with every value
 * kept. Either way the next deploy reuses what the stopped run made
 * (`resume`, DR-060). A refusal stays on screen as `error`, never only a toast.
 */
export function useTemplateDeploy(meta: BlueprintMetaView, opts: { resume?: boolean } = {}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [result, setResult] = React.useState<BlueprintDeployResultView | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const last = React.useRef<BlueprintParamsInput | null>(null);
  // Coming back to change a run, or after one stopped: the next deploy goes over what it made.
  const resume = React.useRef(!!opts.resume);
  const deploy = useMutation(
    trpc.blueprints.deploy.mutationOptions({
      onSuccess: (r) => {
        void qc.invalidateQueries();
        const again = last.current ? ({ kind: 'template', template: meta.id, params: last.current } as const) : null;
        if (landOnDeployedApp(r, navigate, again)) {
          dropDraft('template', meta.id);
          return;
        }
        resume.current = true;
        setResult(r);
      },
      onError: (e) => setError(e.message),
    }),
  );
  const run = (params: BlueprintParamsInput): void => {
    if (deploy.isPending) return;
    last.current = params;
    setError(null);
    deploy.mutate({ id: meta.id, params, ...(resume.current ? { resume: true } : {}) });
  };
  /** Retry from the failed step: the same values; what already finished is reused. */
  const retry = (): void => {
    if (last.current) run(last.current);
  };
  /** Change and redeploy: back to the form, every value kept. */
  const change = (): void => {
    setError(null);
    setResult(null);
  };
  return { run, retry, change, pending: deploy.isPending, result, error, clear: change };
}
