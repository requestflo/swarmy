import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2Icon } from 'lucide-react';
import { BlueprintParamsInput, type BlueprintMetaView } from '@swarmy/core';
import { Button } from '@swarmy/ui';
import { useTRPC } from '@/integrations/trpc';
import { useApps } from '@/components/apps/use-apps';
import { defaultSizeForNodes } from '@/components/blueprints/blueprint-option-fields';
import { memoryLabel } from '@/components/blueprints/template-words';
import { useTemplatePlan } from '@/components/blueprints/use-template-plan';
import { useTemplateDeploy } from '@/components/deploy/use-template-deploy';
import { templateStop } from '@/components/blueprints/template-stop';
import { fitsIn, useServerRoom, type ServerRoom } from '@/components/deploy/use-server-room';
import { bytes } from '@/lib/format';
import type { IntentAction } from '@/lib/intents';
import { useOnlineNodeCount } from '@/lib/use-online-node-count';
import { Pane, type PaneProps } from './intent-pane';

type DeployAction = Extract<IntentAction, { kind: 'deploy' }>;

function useFit(meta: BlueprintMetaView, pinned: ServerRoom | null): string {
  const room = useServerRoom();
  const top = pinned ?? room.roomiest;
  const need = memoryLabel(meta);
  if (room.pending) return need ? `${need} · checking room…` : 'checking room…';
  if (!top) return need ?? 'no server online';
  if (!meta.minMemoryMb) return `${bytes(top.freeBytes)} free on ${top.name}`;
  return fitsIn(meta.minMemoryMb, top.freeBytes) ? `${need} · fits on ${top.name}` : `${need} · ${top.name} has ${bytes(top.freeBytes)} free`;
}

/** "deploy ghost as blog": the template, its name and address, whether it fits, and the one coral Deploy. */
function Ready({ meta, action, intent, ctaRef, onGo }: PaneProps & { meta: BlueprintMetaView; action: DeployAction }): React.JSX.Element {
  const online = useOnlineNodeCount();
  const apps = useApps();
  const options = React.useMemo(() => Object.fromEntries(meta.options.map((o) => [o.key, o.defaultValue])), [meta]);
  const room = useServerRoom();
  // "to wkr-2": the named server when it's Ready (then the deploy is pinned there).
  const pinned = action.server ? (room.servers.find((x) => x.name === action.server) ?? null) : null;
  const unplaceable = action.to !== null && !pinned && !room.pending;
  const parsed = BlueprintParamsInput.safeParse({ name: action.name, size: defaultSizeForNodes(online), options, ...(pinned ? { node: pinned.id } : {}) });
  const plan = useTemplatePlan(meta, { name: action.name, options, ...(pinned ? { node: pinned.id } : {}) });
  const deploy = useTemplateDeploy(meta);
  const fit = useFit(meta, pinned);
  const taken = [...apps.apps, ...apps.platform].some((a) => a.name === action.name);
  const address = plan.data?.autoHost ?? (plan.isPending ? 'working it out…' : plan.isError ? 'made when it deploys' : 'none: it stays private');
  const where = !action.to
    ? 'swarmy picks the server with room'
    : pinned
      ? `${pinned.name} · pinned there`
      : room.pending
        ? 'checking your servers…'
        : action.server
          ? `${action.server} isn’t ready, so nothing can go on it`
          : `no server called “${action.to}”`;
  // A stopped run: where and why in plain words, and Retry from the failed step (BR-106, DR-060).
  const stop = deploy.result ? templateStop(deploy.result) : null;

  return (
    <Pane
      eyebrow="Action · preview"
      title={stop ? stop.headline : `Deploy ${meta.name} as ${action.name}`}
      body={
        deploy.error
          ? `That didn’t go out: ${deploy.error}`
          : stop
          ? `${stop.cause} ${stop.kept ?? ''} ${stop.plan}`.replace(/\s+/g, ' ').trim()
          : taken
            ? `There’s already an app called ${action.name}. Pick another name: “deploy ${meta.id} as another-name”.`
            : `${meta.tagline.replace(/\.?$/, '.')} It goes out with the template’s defaults and gets a working HTTPS address straight away — no DNS needed yet.`
      }
      rows={[
        ['Template', meta.version ? `${meta.name} ${meta.version}` : meta.name],
        ['Name', action.name],
        ['Address', address],
        ['Memory', fit],
        ['Server', where],
      ]}
      cta={
        <div className="flex flex-wrap gap-2">
          {stop ? (
            <Button ref={ctaRef} disabled={deploy.pending} onClick={deploy.retry}>
              {deploy.pending ? <Loader2Icon className="size-4 animate-spin" /> : null}
              {deploy.pending ? 'Trying again…' : 'Retry from the failed step'}
            </Button>
          ) : (
            <Button ref={ctaRef} disabled={!parsed.success || taken || unplaceable || deploy.pending} onClick={() => parsed.success && deploy.run(parsed.data)}>
              {deploy.pending ? <Loader2Icon className="size-4 animate-spin" /> : null}
              {deploy.pending ? `Deploying ${action.name}…` : `Deploy ${action.name}`}
            </Button>
          )}
          {intent.edit ? (
            <Button variant="outline" onClick={() => onGo({ ...intent, action: intent.edit! })}>
              Edit details
              <kbd className="border-border rounded border px-1 font-mono text-[10.5px]">⇥</kbd>
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

/** Loads the template, then the preview. No CLI or REST route deploys a template yet, so there's no code line. */
export function DeployPane(props: PaneProps & { action: DeployAction }): React.JSX.Element {
  const trpc = useTRPC();
  const list = useQuery(trpc.blueprints.list.queryOptions());
  const meta = list.data?.find((m) => m.id === props.action.template && !m.docOnly);
  if (meta) return <Ready {...props} meta={meta} />;
  return <Pane eyebrow="Action · preview" title={props.intent.title} body={list.isPending ? 'Looking up the template…' : 'That template isn’t available.'} rows={[]} cta={null} />;
}
