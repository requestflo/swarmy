import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  carryLogDriver,
  carryNetworkAliases,
  DockerClient,
  dropAliasesOnTargets,
  isVersionConflict,
  toServiceCreateOptions,
  withVersionRetry,
} from '@swarmy/core/docker';
import type { CommandProgress, ControllerEnvelope, RegistryAuth, RenderedConfig, ServiceSpec } from '@swarmy/core/protocol';
import type { AgentConnection } from './connection';
import { buildGateAllows, BUILDER_ENABLE_HINT, carryContainerLabels, execGateAllows, EXEC_LOCAL_VETO_HINT, EXEC_ENABLE_HINT } from '@swarmy/core';
import { env } from './env';
import { backupVolume, restoreVolume, listSnapshots, backupDb, restoreDb } from './handlers/backup';
import { dbPitrWindow } from './handlers/pitr-window';
import { dbWalVerify } from './handlers/wal-verify';
import { dbWalgCopy } from './handlers/walg-copy';
import { snapshotLs } from './handlers/snapshot-ls';
import { handleSnapshotDump, handleStreamCancel, handleStreamCredit } from './handlers/snapshot-dump';
import { readEdgeCerts } from './handlers/edge-certs';
import { renewEdgeCert } from './handlers/edge-cert-renew';
import { appDbBackup, appDbRestore, appDbVerify } from './handlers/appdb';
import { queueOp } from './handlers/queue-op';
import { dbQuery } from './handlers/studio';
import { execCommand } from './handlers/exec';
import { applyDns } from './handlers/dns';
import { localReload } from './handlers/ingress-local';
import { applyMesh } from './handlers/mesh';
import { applyMeshControl } from './handlers/mesh-control';
import { applyMeshRelay } from './handlers/mesh-relay';
import { reimageMeshClient } from './handlers/mesh-reimage';
import { applyAccessRouter } from './handlers/access-router';
import { applyIngressConnector } from './handlers/ingress-connector';
import { buildImage } from './handlers/build';
import { pruneImages } from './handlers/prune';
import { runNodeHygiene } from './handlers/hygiene';
import { applyStorageNode, listVolumes, provisionVolume, removeVolume } from './handlers/storage';
import { applySwarmJoin, rotateSwarmTokens, setSwarmAutolock } from './handlers/swarm';
import { applyControllerService } from './handlers/controller-service';
import { probeSmtp } from './handlers/email';
import { updateAgent } from './handlers/update';
import { defaultRestartDeps, restartAgent } from './handlers/restart';
import { prepareSecretEnv } from './handlers/secret-env';
import { prePullForDeploy } from './handlers/deploy-pull';
import { startDeployWatch } from './handlers/deploy-watch-run';
import { defaultDiskDeps, formatDisk, growDisk, listDisks, repairDisk } from './handlers/disk';
import {
  secretCreate,
  secretRemove,
  secretList,
  configCreate,
  configRemove,
  configList,
  configInspect,
  runOnce,
} from './handlers/swarmres';
import { confirmServiceState, pushInventory } from './snapshots';
import {
  handleTermStart,
  handleTermInput,
  handleTermResize,
  handleTermClose,
} from './handlers/terminal';
import { createLogDemuxer } from './log-demux';

const activeLogStreams = new Map<string, () => void>();

/** E_BUILD_DISABLED message: says WHY (local veto vs role off) and how to enable. */
export function buildDisabledMessage(what: string, override = env.BUILD_OVERRIDE): string {
  if (override === 'deny') {
    return `${what} disabled on this agent: SWARMY_ALLOW_BUILD=false is set locally (remove it from /etc/swarmy/agent.env to let the Builder role decide)`;
  }
  return `${what} disabled on this agent: this node does not have the Builder role — ${BUILDER_ENABLE_HINT}`;
}

/**
 * SWARMY_ALLOW_EXEC=false is a node-local promise that nothing execs into a
 * container here. The studio, queue and app-DB commands all exec into a task
 * (or its DB client), so they honour the same local veto as `execCommand`.
 * Returns true (and answers the command) when vetoed.
 */
function execVetoed(conn: AgentConnection, commandId: string): boolean {
  if (env.EXEC_OVERRIDE !== 'deny') return false;
  conn.send('commandResult', {
    commandId,
    status: 'rejected',
    error: { code: 'E_EXEC_DISABLED', message: `exec is ${EXEC_LOCAL_VETO_HINT}` },
  });
  return true;
}

export async function handleCommand(
  docker: DockerClient,
  conn: AgentConnection,
  envlp: ControllerEnvelope,
): Promise<void> {
  switch (envlp.type) {
    case 'ping':
      conn.send('ack', { refId: envlp.id, accepted: true });
      return;
    case 'deployService': {
      const { commandId, spec, registryAuth, pullPolicy, watch } = envlp.payload;
      let ok = false;
      const since = Date.now();
      await run(conn, commandId, async () => {
        const out = await deployOrUpdate(docker, spec, registryAuth ?? spec.registryAuth, {
          pullPolicy,
          // Heartbeats while the image pulls: the hub re-arms the deadline and
          // the dashboard shows "pulling image…" (handlers/deploy-pull).
          onProgress: (progress) => conn.send('commandResult', { commandId, status: 'running', progress }),
        });
        ok = true;
        return out;
      });
      pushInventory(docker, conn);
      // A traced deploy: follow its tasks (pull → start → running) and stream
      // `deployProgress` — after the result went out, never holding it up.
      if (watch && ok) startDeployWatch(docker, conn, { watch, spec, since, registryAuth: registryAuth ?? spec.registryAuth });
      return;
    }
    case 'scaleService': {
      const { commandId, service, replicas } = envlp.payload;
      await run(conn, commandId, async () => ({ serviceId: await docker.scaleService(service, replicas) }));
      pushInventory(docker, conn);
      return;
    }
    case 'restartService': {
      const { commandId, service } = envlp.payload;
      await run(conn, commandId, async () => ({ serviceId: await docker.restartService(service) }));
      pushInventory(docker, conn);
      return;
    }
    case 'inspectService': {
      const { commandId, service } = envlp.payload;
      // Read-only: surface the full raw inspect; no inventory push needed.
      await run(conn, commandId, async () => ({ inspect: await docker.inspectService(service) }));
      return;
    }
    case 'removeService': {
      const { commandId, service } = envlp.payload;
      await run(conn, commandId, async () => {
        await docker.removeService(service);
        return { serviceId: service };
      });
      pushInventory(docker, conn);
      return;
    }
    case 'updateServiceLabels': {
      const { commandId, service, add, removeKeys, confirm } = envlp.payload;
      let confirmed = false;
      await run(conn, commandId, async () => {
        const serviceId = await docker.updateServiceLabels(service, add, removeKeys);
        if (confirm) {
          // The controller acts on these labels at once (admission reads
          // `swarmy.env=production`), so show it them BEFORE the result, or
          // fail (BR-008).
          await confirmServiceState(docker, conn);
          confirmed = true;
          return { serviceId, confirmed: true };
        }
        return { serviceId };
      });
      pushInventory(docker, conn, { services: !confirmed });
      return;
    }
    case 'pullImage': {
      const { commandId, image, registryAuth } = envlp.payload;
      return run(conn, commandId, async () => {
        const digest = await docker.pullImage(
          image,
          registryAuth
            ? { username: registryAuth.username, password: registryAuth.password, serveraddress: registryAuth.server }
            : undefined,
        );
        return { image, digest };
      });
    }
    case 'updateSwarmNode': {
      const { commandId, swarmNodeId, availability, labels, role, remove } = envlp.payload;
      return run(conn, commandId, async () => {
        if (remove) {
          await docker.removeSwarmNode(swarmNodeId);
          return { swarmNodeId, removed: true };
        }
        await docker.updateSwarmNode(swarmNodeId, { availability, labels, role });
        return { swarmNodeId };
      });
    }
    case 'applyIngress': {
      const { commandId, rendered } = envlp.payload;
      return run(conn, commandId, () => applyIngress(docker, rendered));
    }
    case 'applyDns': {
      const { commandId } = envlp.payload;
      return run(conn, commandId, () => applyDns(envlp.payload));
    }
    case 'applyMesh': {
      const { commandId, rendered, mirrorImage, registryAuth } = envlp.payload;
      if (!env.ALLOW_MESH) {
        conn.send('commandResult', {
          commandId,
          status: 'rejected',
          error: { code: 'E_MESH_DISABLED', message: 'mesh disabled on this agent' },
        });
        return;
      }
      return run(conn, commandId, () => applyMesh(docker, rendered, { mirrorImage, registryAuth }));
    }
    case 'reimageMesh': {
      // The upgrade's mesh step (capability `reimageMesh`): the NetBird client
      // onto a new image, put back locally if it doesn't reconnect.
      const p = envlp.payload;
      if (!env.ALLOW_MESH) {
        conn.send('commandResult', {
          commandId: p.commandId,
          status: 'rejected',
          error: { code: 'E_MESH_DISABLED', message: 'mesh disabled on this agent' },
        });
        return;
      }
      return run(conn, p.commandId, async () => {
        const r = await reimageMeshClient(docker, p);
        // This link may ride the mesh that just blinked: give it a moment to redial so the answer isn't dropped.
        for (let i = 0; i < 30 && !conn.connected; i++) await new Promise((res) => setTimeout(res, 1_000));
        pushInventory(docker, conn);
        return r;
      });
    }
    case 'applyMeshControl':
    case 'applyAccessRouter':
    case 'applyMeshRelay': {
      const p = envlp.payload;
      if (!env.ALLOW_MESH) {
        conn.send('commandResult', {
          commandId: p.commandId,
          status: 'rejected',
          error: { code: 'E_MESH_DISABLED', message: 'mesh disabled on this agent' },
        });
        return;
      }
      if (envlp.type === 'applyMeshRelay') return run(conn, p.commandId, () => applyMeshRelay(docker, envlp.payload));
      return envlp.type === 'applyMeshControl'
        ? run(conn, p.commandId, () => applyMeshControl(docker, envlp.payload))
        : run(conn, p.commandId, () => applyAccessRouter(docker, envlp.payload));
    }
    case 'backupVolume': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => backupVolume(docker, conn, p));
    }
    case 'restoreVolume': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => restoreVolume(docker, conn, p));
    }
    case 'listSnapshots': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => listSnapshots(docker, p));
    }
    case 'ensureNetwork': {
      const p = envlp.payload;
      return run(conn, p.commandId, async () => ({
        networkId: await docker.ensureNetwork(p.name, {
          driver: p.driver,
          attachable: p.attachable,
          labels: p.labels,
          options: p.options,
        }),
      }));
    }
    case 'removeStackNetworks': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => docker.removeStackNetworks(p.stack));
    }
    case 'dbBackup': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => backupDb(docker, conn, p));
    }
    case 'dbRestore': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => restoreDb(docker, conn, p));
    }
    case 'dbPitrWindow': {
      // Read-only wal-g backup-list in a sidecar, the same as dbRestore's own
      // list: it execs into no task, so it has dbRestore's gates (none), not
      // the SWARMY_ALLOW_EXEC veto. Advertised in AGENT_CAPABILITIES.
      const p = envlp.payload;
      return run(conn, p.commandId, () => dbPitrWindow(docker, p));
    }
    case 'dbWalVerify': {
      // Read-only wal-g wal-verify in a sidecar, gated like dbPitrWindow (no
      // exec into a task, so no SWARMY_ALLOW_EXEC veto); the primary's
      // password is the sidecar's 0600 PGPASSFILE, as for dbBackup.
      // Advertised in AGENT_CAPABILITIES.
      const p = envlp.payload;
      return run(conn, p.commandId, () => dbWalVerify(docker, p));
    }
    case 'dbWalgCopy': {
      // `wal-g copy` between two S3 destinations in a sidecar: no task exec and
      // no volume, so dbPitrWindow's gates (none); both sides' credentials are
      // container env, the configs a tmpfs file. Advertised in AGENT_CAPABILITIES.
      const p = envlp.payload;
      return run(conn, p.commandId, () => dbWalgCopy(docker, p));
    }
    case 'snapshotLs': {
      // Read-only `restic ls` in a sidecar (capability `snapshotLs`): like
      // listSnapshots it execs into no task, so no SWARMY_ALLOW_EXEC veto.
      const p = envlp.payload;
      return run(conn, p.commandId, () => snapshotLs(docker, p));
    }
    case 'snapshotDump':
      // A stream, not a command: answered by binary chunks + one streamEnd
      // (capability `snapshotDump`; local veto SWARMY_ALLOW_SNAPSHOT_DOWNLOAD).
      return handleSnapshotDump(docker, conn, envlp.payload);
    case 'streamCredit':
      handleStreamCredit(envlp.payload);
      return;
    case 'streamCancel':
      handleStreamCancel(envlp.payload);
      return;
    case 'edgeCerts': {
      // Read-only: the `.crt` facts of this node's edge Caddy task (swarmy's
      // own edge, like the metrics scrape — no exec veto). Advertised in
      // AGENT_CAPABILITIES; a node with no edge task answers edge:false.
      const p = envlp.payload;
      return run(conn, p.commandId, () => readEdgeCerts(docker));
    }
    case 'edgeCertRenew': {
      // Renew now: the same in-task reach as applyIngress's reload (swarmy's
      // own edge task, its Caddyfile and its certificate directory), and the
      // old certificate is put back when no new one comes. Advertised in
      // AGENT_CAPABILITIES.
      const p = envlp.payload;
      return run(conn, p.commandId, () => renewEdgeCert(docker, p));
    }
    case 'appDbBackup': {
      const p = envlp.payload;
      if (execVetoed(conn, p.commandId)) return;
      return run(conn, p.commandId, () => appDbBackup(docker, conn, p));
    }
    case 'appDbRestore': {
      const p = envlp.payload;
      if (execVetoed(conn, p.commandId)) return;
      return run(conn, p.commandId, () => appDbRestore(docker, conn, p));
    }
    case 'appDbVerify': {
      const p = envlp.payload;
      if (execVetoed(conn, p.commandId)) return;
      return run(conn, p.commandId, () => appDbVerify(docker, conn, p));
    }
    case 'queueOp': {
      // Bounded BullMQ EVAL; the handler enforces DEFAULT_COMMAND_TIMEOUTS.queueOp.
      const p = envlp.payload;
      if (execVetoed(conn, p.commandId)) return;
      return run(conn, p.commandId, () => queueOp(docker, p));
    }
    case 'dbQuery': {
      // Database studio: one bounded query via the DB task's own client (in-task creds).
      const p = envlp.payload;
      if (execVetoed(conn, p.commandId)) return;
      return run(conn, p.commandId, () => dbQuery(docker, p));
    }
    case 'buildImage': {
      const p = envlp.payload;
      if (!buildGateAllows(env.BUILD_OVERRIDE, p.builderCapable)) {
        conn.send('commandResult', {
          commandId: p.commandId,
          status: 'rejected',
          error: { code: 'E_BUILD_DISABLED', message: buildDisabledMessage('build') },
        });
        return;
      }
      return run(conn, p.commandId, () => buildImage(docker, conn, p));
    }
    case 'pruneImages': {
      const p = envlp.payload;
      // Dangling-only cleanup is safe housekeeping on any node; the build gate
      // only guards pruning swarmy's own build images.
      if (p.strategy !== 'dangling' && !buildGateAllows(env.BUILD_OVERRIDE, p.builderCapable)) {
        conn.send('commandResult', {
          commandId: p.commandId,
          status: 'rejected',
          error: { code: 'E_BUILD_DISABLED', message: buildDisabledMessage('image GC') },
        });
        return;
      }
      return run(conn, p.commandId, () => pruneImages(docker, p));
    }
    case 'nodeHygiene': {
      const p = envlp.payload;
      if (!env.ALLOW_HYGIENE) {
        conn.send('commandResult', {
          commandId: p.commandId,
          status: 'rejected',
          error: { code: 'E_HYGIENE_DISABLED', message: 'disk hygiene is disabled on this node (SWARMY_ALLOW_HYGIENE=false)' },
        });
        return;
      }
      return run(conn, p.commandId, async () => {
        const result = await runNodeHygiene(docker, p);
        if (!p.dryRun && result.containers.removed > 0) pushInventory(docker, conn);
        return result;
      });
    }
    case 'applyStorageNode': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => applyStorageNode(docker, p));
    }
    case 'provisionVolume': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => provisionVolume(docker, p));
    }
    case 'removeVolume': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => removeVolume(docker, p));
    }
    case 'listVolumes': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => listVolumes(docker, p));
    }
    case 'listDisks': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => listDisks(defaultDiskDeps(docker)));
    }
    case 'formatDisk': {
      // Gated inside the handler (node capability + formatGate on a fresh probe).
      const p = envlp.payload;
      return run(conn, p.commandId, () => formatDisk(defaultDiskDeps(docker), p));
    }
    case 'growDisk': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => growDisk(defaultDiskDeps(docker), p));
    }
    case 'repairDisk': {
      // Gated inside the handler (node label + SWARMY_ALLOW_DISK_REPAIR); only ever a swarmy-labelled disk.
      const p = envlp.payload;
      return run(conn, p.commandId, () => repairDisk(defaultDiskDeps(docker), p));
    }
    case 'swarmJoin': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => applySwarmJoin(docker, p));
    }
    case 'swarmSetAutolock': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => setSwarmAutolock(docker, p));
    }
    case 'swarmRotateTokens': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => rotateSwarmTokens(docker, p));
    }
    case 'probeSmtp': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => probeSmtp(p));
    }
    case 'controllerService': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => applyControllerService(docker, p));
    }
    case 'updateAgent': {
      // On success the handler schedules its own exit AFTER the result has had
      // time to flush; systemd (Restart=always) or the replacement container
      // brings the new version up, and its register confirms the new version.
      const p = envlp.payload;
      return run(conn, p.commandId, () => updateAgent(docker, p));
    }
    case 'restartAgent': {
      // Answers, then exits cleanly ~0.75 s later; systemd / Docker / swarm
      // starts the agent again and its register tells the controller.
      const p = envlp.payload;
      return run(conn, p.commandId, () => restartAgent(defaultRestartDeps(docker)));
    }
    case 'secretCreate': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => secretCreate(docker, p));
    }
    case 'secretRemove': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => secretRemove(docker, p));
    }
    case 'secretList': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => secretList(docker));
    }
    case 'configCreate': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => configCreate(docker, p));
    }
    case 'configRemove': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => configRemove(docker, p));
    }
    case 'configList': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => configList(docker));
    }
    case 'configInspect': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => configInspect(docker, p));
    }
    case 'runOnce': {
      const p = envlp.payload;
      return run(conn, p.commandId, () => runOnce(docker, p));
    }
    case 'streamLogs':
      return handleStreamLogs(docker, conn, envlp.payload);
    case 'termStart':
      return handleTermStart(docker, conn, envlp.payload);
    case 'termInput':
      handleTermInput(envlp.payload);
      return;
    case 'termResize':
      handleTermResize(envlp.payload);
      return;
    case 'termClose':
      handleTermClose(envlp.payload);
      return;
    case 'execCommand': {
      const { commandId } = envlp.payload;
      if (!execGateAllows(env.EXEC_OVERRIDE, envlp.payload.nodeCapable)) {
        conn.send('commandResult', {
          commandId,
          status: 'rejected',
          error: {
            code: 'E_EXEC_DISABLED',
            message: env.EXEC_OVERRIDE === 'deny' ? `exec is ${EXEC_LOCAL_VETO_HINT}` : `exec is off for this node — ${EXEC_ENABLE_HINT}`,
          },
        });
        return;
      }
      return run(conn, commandId, () => execCommand(docker, conn, envlp.payload));
    }
    default:
      return;
  }
}

async function run(
  conn: AgentConnection,
  commandId: string,
  fn: () => Promise<unknown>,
): Promise<void> {
  conn.send('commandResult', { commandId, status: 'running', startedAt: Date.now() });
  try {
    const result = await fn();
    conn.send('commandResult', { commandId, status: 'succeeded', finishedAt: Date.now(), result });
  } catch (e) {
    // Never fail silently: a failed command must reach journalctl too, not
    // only the controller (a stale-manager swarm join vanished this way).
    console.error(`[agent] command ${commandId} failed: ${e instanceof Error ? e.message : String(e)}`);
    conn.send('commandResult', {
      commandId,
      status: 'failed',
      finishedAt: Date.now(),
      error: { code: agentErrorCode(e), message: e instanceof Error ? e.message : String(e) },
    });
  }
}

/** A handler's own stable `E_*` code (e.g. `E_DISK_REFUSED`) survives; everything else stays `E_DOCKER`. */
export function agentErrorCode(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E_[A-Z][A-Z0-9_]*$/.test(code) ? code : 'E_DOCKER';
}

export async function deployOrUpdate(
  docker: DockerClient,
  input: ServiceSpec,
  registryAuth?: RegistryAuth,
  deployOpts: {
    pullPolicy?: 'always' | 'missing' | 'never';
    onProgress?: (p: CommandProgress) => void;
  } = {},
): Promise<{ serviceId: string; created: boolean }> {
  // Pull creds ride the X-Registry-Auth header (never the spec body) so the swarm
  // stores them with the service and every node can pull a private image.
  const auth = registryAuth
    ? { username: registryAuth.username, password: registryAuth.password, serveraddress: registryAuth.server }
    : undefined;
  // Secret app variables delivered as env: wrap the container in the
  // secret-env shim (values stay in /run/secrets — see handlers/secret-env).
  // The pull is its own phase with progress heartbeats, so a big image never
  // eats the deploy's budget; prepareSecretEnv then reads it locally.
  const pulled = await prePullForDeploy(
    {
      pullImage: (image, authconfig, onLine) => docker.pullImage(image, authconfig, onLine),
      imagePresent: (image) =>
        docker.docker
          .getImage(image)
          .inspect()
          .then(() => true)
          .catch(() => false),
    },
    input,
    { pullPolicy: deployOpts.pullPolicy, authconfig: auth, onProgress: deployOpts.onProgress },
  );
  const spec = await prepareSecretEnv(docker, input, {
    pull: !pulled && deployOpts.pullPolicy === 'always',
    authconfig: auth,
  });
  // Concurrent deploys of one stack (or a deploy racing a scale / label sync)
  // lose the optimistic version race with "update out of sequence", and two
  // creates of one name race too: re-read the live service and re-apply.
  return withVersionRetry(
    async () => {
      const existing = await docker.getServiceByName(spec.name);
      if (!existing) {
        const id = await docker.createService(spec, auth);
        return { serviceId: id, created: true };
      }
      const inspect = await existing.inspect();
      const opts = (await docker.prepareServiceOptions(spec)) as Record<string, unknown>;
      // Keep in-stack DNS aliases across lossy rebuilds (see carryNetworkAliases).
      carryNetworkAliases(
        opts as Parameters<typeof carryNetworkAliases>[0],
        spec,
        (inspect.Spec?.TaskTemplate as { Networks?: Array<{ Target?: string; Aliases?: string[] }> } | undefined)
          ?.Networks,
      );
      // Keep an operator-set log driver across lossy rebuilds; a service with none
      // picks up swarmy's bounded json-file default (see DEFAULT_LOG_DRIVER).
      carryLogDriver(
        opts as Parameters<typeof carryLogDriver>[0],
        spec,
        (inspect.Spec?.TaskTemplate as { LogDriver?: { Name?: string; Options?: Record<string, string> } } | undefined)
          ?.LogDriver,
      );
      // Keep the task containers' labels (log identity) across lossy rebuilds.
      carryContainerLabels(
        opts as Parameters<typeof carryContainerLabels>[0],
        spec,
        (inspect.Spec?.TaskTemplate as { ContainerSpec?: { Labels?: Record<string, string> } } | undefined)
          ?.ContainerSpec?.Labels,
      );
      // …but never onto the platform overlays: a legacy alias there is dropped.
      dropAliasesOnTargets(
        opts as Parameters<typeof dropAliasesOnTargets>[0],
        (await docker.platformNetworkIds?.()) ?? new Set<string>(),
      );
      await docker.updateServiceWithAuth(existing, { version: inspect.Version.Index, ...opts }, auth);
      return { serviceId: inspect.ID, created: false };
    },
    { retryIf: (e) => isVersionConflict(e) || isNameConflict(e) },
  );
}

/** A create that lost the race to a concurrent create of the same name. */
export function isNameConflict(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /name conflicts with an existing object/i.test(msg);
}

async function execShell(cmd: string[]): Promise<void> {
  if (!cmd.length) return;
  const proc = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore' });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`${cmd[0]} exited ${code}`);
}

async function applyIngress(
  docker: DockerClient,
  rendered: RenderedConfig,
): Promise<{ driver: string; reloaded: boolean }> {
  for (const file of rendered.files) {
    await mkdir(path.dirname(file.path), { recursive: true });
    await writeFile(file.path, file.contents, { mode: file.mode ?? 0o644 });
  }
  for (const sl of rendered.serviceLabels) {
    try {
      const svc = await docker.getServiceByName(sl.service);
      if (!svc) continue;
      const inspect = await svc.inspect();
      const spec = inspect.Spec as { Labels?: Record<string, string> };
      spec.Labels = { ...(spec.Labels ?? {}), ...sl.labels };
      for (const key of sl.removeLabelKeys) delete spec.Labels[key];
      await svc.update({ version: inspect.Version.Index, ...(spec as Record<string, unknown>) });
    } catch {
      // best-effort label sync
    }
  }
  // Edge-per-node: reload THIS node's task of the edge service (geo-edge).
  if (rendered.localReload) {
    await localReload(
      docker,
      rendered.localReload.service,
      rendered.localReload.command,
      rendered.localReload.file,
    );
  }
  if (rendered.reloadCommand?.length) await execShell(rendered.reloadCommand);
  if (rendered.adminApi) {
    // A failed admin push means the routes did NOT land — surface it (the
    // controller records it and the dashboard shows the edge as degraded)
    // instead of reporting a successful apply over a dead proxy.
    const res = await fetch(rendered.adminApi.url, {
      method: rendered.adminApi.method,
      body: rendered.adminApi.body,
      headers: rendered.adminApi.contentType ? { 'content-type': rendered.adminApi.contentType } : undefined,
    }).catch((e: unknown) => {
      throw new Error(
        `ingress admin API ${rendered.adminApi?.url} unreachable: ${e instanceof Error ? e.message : String(e)}`,
      );
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`ingress admin API ${rendered.adminApi.url} returned ${res.status}: ${body.slice(0, 400)}`);
    }
  }
  // Token-mode tunnels (e.g. cloudflared) deploy a connector swarm service.
  await applyIngressConnector(docker, rendered);
  return { driver: rendered.driver, reloaded: true };
}

async function handleStreamLogs(
  docker: DockerClient,
  conn: AgentConnection,
  p: Extract<ControllerEnvelope, { type: 'streamLogs' }>['payload'],
): Promise<void> {
  if (p.action === 'stop') {
    activeLogStreams.get(p.commandId)?.();
    activeLogStreams.delete(p.commandId);
    conn.send('commandResult', { commandId: p.commandId, status: 'canceled' });
    return;
  }
  try {
    const logOpts = {
      follow: true as const,
      stdout: true,
      stderr: true,
      tail: p.tail,
      timestamps: p.timestamps,
    };
    let stream: NodeJS.ReadableStream;
    if (p.target.kind === 'container') {
      stream = (await docker.docker.getContainer(p.target.containerId).logs(logOpts)) as unknown as NodeJS.ReadableStream;
    } else {
      const svc = await docker.getServiceByName(p.target.service);
      if (!svc) {
        conn.send('commandResult', {
          commandId: p.commandId,
          status: 'failed',
          error: { code: 'E_NOT_MANAGER', message: 'service logs require a manager' },
        });
        return;
      }
      stream = (await svc.logs(logOpts)) as unknown as NodeJS.ReadableStream;
    }
    let seq = 0;
    // Non-TTY services send Docker's 8-byte frame headers; strip them (and keep
    // stderr as stderr) instead of shipping them into every log line.
    const demux = createLogDemuxer((name, data) => {
      conn.send('logChunk', { commandId: p.commandId, stream: name, seq: seq++, data, eof: false });
    });
    stream.on('data', (chunk: Buffer) => demux(chunk));
    stream.on('end', () => {
      conn.send('logChunk', { commandId: p.commandId, stream: 'stdout', seq: seq++, data: '', eof: true });
    });
    activeLogStreams.set(p.commandId, () => (stream as unknown as { destroy?: () => void }).destroy?.());
  } catch (e) {
    conn.send('commandResult', {
      commandId: p.commandId,
      status: 'failed',
      error: { code: 'E_DOCKER', message: e instanceof Error ? e.message : String(e) },
    });
  }
}
