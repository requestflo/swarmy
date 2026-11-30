import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  CloseCode,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_METRICS_INTERVAL_MS,
  PROTOCOL_VERSION,
  parseAgentEnvelope,
  type RegisterPayload,
} from '@swarmy/core/protocol';
import { SESSION_TOKEN_PREFIX, observedPublicIpv4, parseNodeProfile, type NodeProfile } from '@swarmy/core';
import type { LogLine } from '@swarmy/core/views';
import { prisma } from '@swarmy/db';
import {
  buildStageBus,
  deployEventBus,
  enrollMeshNode,
  foreignSwarmOf,
  meshMtuLive,
  meshLinksLive,
  orchestrateSwarmMembership,
  reconcileMeshPeer,
  stampDefaultBuilderRole,
  stampProfileLabels,
  stampReportedPublicIp,
  systemContext,
} from '@swarmy/trpc';
import { authRegistry } from '@swarmy/auth';
import { decideJoinAuth } from './join-auth';
import { judgeAgentSkew } from './agent-skew';
import type { AgentHubImpl } from './hub';
import type { GatewayStore } from './store';
import type { AgentSocket, ConnectionRegistry } from './registry';
import { terminalHub } from '../terminal';
import { downloadHub } from '../downloads';

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

interface Deps {
  hub: AgentHubImpl;
  store: GatewayStore;
  registry: ConnectionRegistry;
}

export async function handleAgentMessage(ws: AgentSocket, raw: string, deps: Deps): Promise<void> {
  let env;
  try {
    env = parseAgentEnvelope(JSON.parse(raw));
  } catch {
    ws.close(CloseCode.MESSAGE_TOO_LARGE, 'malformed');
    return;
  }

  if (ws.data.state === 'await_register' && env.type !== 'register') {
    ws.close(CloseCode.UNAUTHORIZED, 'expected register');
    return;
  }

  switch (env.type) {
    case 'register':
      await handleRegister(ws, env.payload, deps);
      return;
    case 'heartbeat': {
      const nodeId = ws.data.nodeId;
      // lastSeen is hub-truth now (Node.lastSeenAt column removed in the rip-out).
      if (nodeId) {
        deps.store.lastSeen.set(nodeId, Date.now());
        // Geo-edge: keep the public-ip label current (no-op when unchanged).
        const orgId = deps.store.nodeOrg.get(nodeId);
        if (orgId) {
          void stampReportedPublicIp(
            deps.hub,
            orgId,
            nodeId,
            env.payload.publicIp,
            ws.data.sourceIp ?? ws.remoteAddress,
            env.payload.reachability,
          );
        }
        // Echo a ping: the agent's only proof the link is alive in the inbound
        // direction. Without it a controller that vanished without a FIN (task
        // killed, overlay NO-CARRIER) left the agent "connected" forever.
        ws.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
            id: crypto.randomUUID(),
            ts: Date.now(),
            type: 'ping',
            payload: { nonce: `hb-${env.payload.seq}` },
          }),
        );
      }
      return;
    }
    case 'metrics': {
      const nodeId = ws.data.nodeId;
      if (!nodeId) return;
      const cpuCount = deps.store.nodeCpuCount.get(nodeId) || 1;
      const p = env.payload;
      deps.store.setNodeStats(nodeId, {
        nodeId,
        ts: p.sampledAt,
        cpuPercent: p.node.cpuPercent / cpuCount,
        cpuCount,
        memUsedBytes: p.node.memUsedBytes,
        memTotalBytes: p.node.memTotalBytes,
        netRxBytes: p.node.netRxBytes ?? 0,
        netTxBytes: p.node.netTxBytes ?? 0,
        fsUsedBytes: p.node.fsUsedBytes ?? null,
        fsTotalBytes: p.node.fsTotalBytes ?? null,
      });
      deps.store.containerStats.set(
        nodeId,
        p.containers.map((c) => ({
          containerId: c.containerId,
          name: c.name,
          cpuPercent: c.cpuPercent,
          memUsedBytes: c.memUsedBytes,
          memLimitBytes: c.memLimitBytes,
          netRxBytes: c.netRxBytes,
          netTxBytes: c.netTxBytes,
        })),
      );
      // Each local volume's size, sent after a fresh measurement or a register.
      if (p.volumes) deps.store.volumeSizes.set(nodeId, p.volumes);
      // Edge nodes: per-host request deltas scraped from the local Caddy (Q4).
      // Placed on the controller's clock (agent clock skew can't shift buckets).
      if (p.edge) {
        const orgId = deps.store.nodeOrg.get(nodeId);
        if (orgId) deps.store.edgeTraffic.record(orgId, nodeId, p.edge, Date.now());
      }
      return;
    }
    case 'containerList': {
      const nodeId = ws.data.nodeId;
      if (nodeId) deps.store.containers.set(nodeId, env.payload.containers);
      return;
    }
    case 'serviceState': {
      const nodeId = ws.data.nodeId;
      // Keep the FULL live Docker service info (labels/networks/env/ports) — it is
      // the source of truth for the inventory + canvas. Thin views derive from it.
      if (nodeId) {
        deps.store.serviceInfo.set(nodeId, env.payload.services);
        deps.store.managers.set(nodeId, env.payload.isManager);
        // Legacy agents omit swarmState — assume active (their behaviour is unchanged).
        deps.store.swarmStates.set(nodeId, env.payload.swarmState ?? 'active');
      }
      return;
    }
    case 'swarmLeft': {
      // Graceful departure: the agent's watchdog saw the node leave the swarm and
      // is exiting. Correct our view immediately (so the node stops showing as a
      // healthy manager the instant it happens), audit it, and emit an event so
      // future features (alerts, incidents, workload re-placement) can react.
      const nodeId = ws.data.nodeId;
      if (nodeId) {
        deps.store.swarmStates.set(nodeId, env.payload.swarmState);
        deps.store.managers.set(nodeId, false);
        deps.store.swarmNodes.set(nodeId, []);
        const orgId = deps.store.nodeOrg.get(nodeId);
        if (orgId) {
          deps.store.swarmLeftEvent.emit({
            nodeId,
            orgId,
            swarmState: env.payload.swarmState,
            at: env.payload.at,
          });
          void prisma.auditLog
            .create({
              data: {
                orgId,
                actorType: 'system',
                action: 'node.swarm.left',
                targetType: 'node',
                targetId: nodeId,
                metadata: { swarmState: env.payload.swarmState, reason: env.payload.reason ?? null },
              },
            })
            .catch(() => {
              /* audit is best-effort; never block the gateway on it */
            });
        }
      }
      return;
    }
    case 'nodeList': {
      // Live swarm node inventory from a manager — Docker-truth node role/status/labels.
      const nodeId = ws.data.nodeId;
      if (nodeId) deps.store.swarmNodes.set(nodeId, env.payload.nodes);
      return;
    }
    case 'commandResult': {
      const { commandId, status, result, error } = env.payload;
      // Intermediate progress frames ('running'/'accepted') are NOT terminal —
      // settling on them would resolve/reject the dispatch before the real
      // outcome arrives. Only settle on a terminal status.
      if (status === 'running' || status === 'accepted') {
        if (env.payload.progress) deps.hub.commandProgress(commandId, env.payload.progress);
        return;
      }
      const ok = status === 'succeeded';
      deps.hub.settleCommand(commandId, ok, result, error ? { message: error.message, code: error.code } : undefined);
      return;
    }
    case 'logChunk': {
      const { commandId, stream, data, seq } = env.payload;
      const line: LogLine = { seq, stream, ts: env.ts, message: data };
      deps.hub.emitLog(commandId, line);
      return;
    }
    case 'termStarted':
    case 'termData':
    case 'termExit':
      terminalHub.onAgentTermFrame(env.type, env.payload);
      return;
    case 'streamEnd':
      if (ws.data.nodeId) downloadHub.onEnd(ws.data.nodeId, env.payload);
      return;
    case 'deployProgress': {
      // A traced deploy's pull/start progress. Kept only when the sending node
      // belongs to the org that started the deploy (the bus checks org+stack).
      const nodeId = ws.data.nodeId;
      const orgId = nodeId ? deps.store.nodeOrg.get(nodeId) : undefined;
      if (orgId) deployEventBus.push(orgId, env.payload);
      return;
    }
    case 'buildStage': {
      // The builder entered clone/build/push. The build that dispatched this
      // commandId keeps it only when it came from the node it chose.
      const nodeId = ws.data.nodeId;
      if (nodeId) buildStageBus.emit(env.payload.commandId, { nodeId, stage: env.payload.stage, at: new Date() });
      return;
    }
    case 'ingressNodeStatus': {
      const nodeId = ws.data.nodeId;
      if (nodeId) deps.store.ingressNodeStatus.set(nodeId, env.payload);
      return;
    }
    case 'meshState': {
      const nodeId = ws.data.nodeId;
      const orgId = nodeId ? deps.store.nodeOrg.get(nodeId) : undefined;
      if (!nodeId || !orgId) return;
      // Live peer state, in memory (epic-docker-native-state: no MeshPeer table).
      // A node that joined the mesh before registering gets its peer from its
      // first connected sample, so migration + direct-connect see its mesh IP.
      reconcileMeshPeer(orgId, nodeId, env.payload);
      // Interface + overlay MTUs for the "too big for the mesh" check (newer agents).
      meshMtuLive.report(orgId, nodeId, env.payload);
      // Per-peer latency, path and bytes for `mesh.links` (newer agents; older ones send none).
      meshLinksLive.report(orgId, nodeId, env.payload.peers);
      return;
    }
    default:
      return;
  }
}

async function handleRegister(ws: AgentSocket, payload: RegisterPayload, deps: Deps): Promise<void> {
  const { auth, facts } = payload;
  let nodeId: string | null = null;
  let orgId: string | null = null;
  let roleHint: 'manager' | 'worker' | null = null;
  let profile: NodeProfile | null = null;
  // A genuinely NEW enrollment (no existing node for this hostname) — the only
  // case where first-node defaults (e.g. the Builder role) may be applied.
  let brandNew = false;

  if (auth.kind === 'join') {
    const token = await prisma.joinToken.findUnique({ where: { tokenHash: sha256(auth.joinToken) } });
    // The re-adoption target: the existing node for this org+hostname (if any).
    // Its token binding is what makes a consumed token still valid for the ONE
    // box it enrolled — the durable fallback credential that lets reboots and
    // "re-run the one-liner" self-heal. Decision logic (incl. the revocation
    // kill switch) lives in decideJoinAuth so it's unit-tested in isolation.
    const owner = token
      ? await prisma.node.findUnique({
          where: { orgId_name: { orgId: token.orgId, name: facts.hostname } },
          select: { id: true, joinTokenId: true },
        })
      : null;
    const decision = decideJoinAuth(token, owner);

    if (decision.kind === 'reject') {
      ws.close(decision.code === 'forbidden' ? CloseCode.FORBIDDEN : CloseCode.UNAUTHORIZED, decision.reason);
      return;
    }
    // token is non-null past a non-reject decision.
    orgId = token!.orgId;

    if (decision.kind === 'readopt') {
      nodeId = decision.nodeId; // re-adoption, not an enrollment — uses stays put
    } else {
      // The Node row is now an enrollment/identity record only — role/status/labels/
      // resources/version are Docker-truth and live in the hub (serviceState/nodeList).
      const node = await prisma.node.upsert({
        where: { orgId_name: { orgId, name: facts.hostname } },
        create: { orgId, name: facts.hostname, hostname: facts.hostname, joinTokenId: token!.id },
        update: { joinTokenId: token!.id },
      });
      nodeId = node.id;
      brandNew = owner === null;
      await prisma.joinToken.update({ where: { id: token!.id }, data: { uses: { increment: 1 } } });
    }
    roleHint = token!.roleHint === 'MANAGER' ? 'manager' : token!.roleHint === 'WORKER' ? 'worker' : null;
    profile = parseNodeProfile(token!.profile);
  } else {
    const node = await prisma.node.findUnique({ where: { id: auth.nodeId } });
    if (!node || !node.sessionSecretHash || !safeEqualHex(node.sessionSecretHash, sha256(auth.sessionSecret))) {
      ws.close(CloseCode.FORBIDDEN, 'invalid session');
      return;
    }
    nodeId = node.id;
    orgId = node.orgId;
  }

  // Both auth branches either assigned these or returned; assert for the type
  // narrower and as a defensive backstop.
  if (!nodeId || !orgId) {
    ws.close(CloseCode.UNAUTHORIZED, 'registration failed');
    return;
  }

  // Rotate the per-node session secret on every successful register.
  const sessionSecret = `${SESSION_TOKEN_PREFIX}_${randomBytes(32).toString('base64url')}`;
  const updated = await prisma.node.update({
    where: { id: nodeId },
    data: { sessionSecretHash: sha256(sessionSecret), sessionVersion: { increment: 1 } },
    select: { sessionVersion: true },
  });

  deps.store.nodeOrg.set(nodeId, orgId);
  deps.store.nodeCpuCount.set(nodeId, facts.cpuCount);
  deps.store.nodeHostname.set(nodeId, facts.hostname);
  deps.store.agentBuild.set(nodeId, {
    version: facts.agentVersion,
    commit: facts.agentCommit,
    packaging: facts.agentPackaging,
    buildOverride: facts.buildOverride,
    execOverride: facts.execOverride,
    shellOverride: facts.shellOverride,
    registryForwarder: facts.registryForwarder,
    skew: judgeAgentSkew(nodeId, facts),
    capabilities: facts.capabilities,
    registeredAt: Date.now(),
  });
  const previous = deps.registry.add(nodeId, ws);
  previous?.close(CloseCode.DUPLICATE_SESSION, 'newer session');
  ws.data.state = 'ready';
  ws.data.nodeId = nodeId;
  ws.data.orgId = orgId;

  ws.send(
    JSON.stringify({
      v: PROTOCOL_VERSION,
      id: crypto.randomUUID(),
      ts: Date.now(),
      type: 'registerAck',
      payload: {
        nodeId,
        sessionCredential: { sessionSecret, sessionVersion: updated.sessionVersion },
        negotiatedVersion: PROTOCOL_VERSION,
        heartbeatIntervalMs: DEFAULT_HEARTBEAT_INTERVAL_MS,
        metricsIntervalMs: DEFAULT_METRICS_INTERVAL_MS,
        serverTime: Date.now(),
        // B8: tell the agent its public IP as we see it, so it needs no echo service.
        ...(observedPublicIpv4(ws.data.sourceIp ?? ws.remoteAddress)
          ? { observedPublicIp: observedPublicIpv4(ws.data.sourceIp ?? ws.remoteAddress) }
          : {}),
      },
    }),
  );

  // Geo-edge: stamp the self-detected public IP once the node's swarm identity
  // is known (label dispatch no-ops until then; heartbeats re-try it anyway).
  void stampReportedPublicIp(deps.hub, orgId, nodeId, facts.publicIp, ws.data.sourceIp ?? ws.remoteAddress);

  // WS7 install profiles: first-register-with-token only. The label bundle
  // stamps once the swarm join lands (retried inside); private-mesh nodes are
  // auto-enrolled into the org mesh when a driver is enabled — quietly a no-op
  // otherwise (the profile is a starting point, never a hard requirement).
  if (profile) {
    void stampProfileLabels(deps.hub, orgId, nodeId, profile);
    // Mesh-first join (epic: zero-trust-networking): a node launched with an
    // embedded setup key already joined + confirmed mesh connectivity before
    // this register call (facts.meshConnected). Only fall back to the
    // profile-triggered dashboard-driven enrollment path for nodes that
    // didn't self-enroll — otherwise this would mint/dispatch a second,
    // redundant (and wasted, since NetBird setup keys are single-use) join.
    if (profile === 'private-mesh' && !facts.meshConnected) {
      const ctx = systemContext({ db: prisma as never, hub: deps.hub, auth: authRegistry as never }, orgId);
      void enrollMeshNode(ctx, { nodeId }).catch((err) => {
        console.warn(
          `[profiles] node ${nodeId}: private-mesh auto-enroll skipped:`,
          err instanceof Error ? err.message : err,
        );
      });
    }
  }

  // CI/CD: a single-node org's only node defaults to the Builder role so
  // "link a repo → Build" works out of the box (label stamps once the swarm
  // join lands; no-op when the org has other nodes). Brand-new nodes only —
  // a repair/re-adopt never re-enables a role the operator switched off.
  if (brandNew) {
    void stampDefaultBuilderRole({ db: prisma, hub: deps.hub }, orgId, nodeId).catch((err) => {
      console.warn(`[cicd] node ${nodeId}: default Builder role skipped:`, err instanceof Error ? err.message : err);
    });
  }

  // node-onboarding P2: init or join the org's Docker Swarm (best-effort, async).
  // Surface failures (e.g. a missing SWARMY_SECRET_KEY blocking the token vault)
  // instead of swallowing them — a silent failure here leaves the swarm running
  // but the node never joins (stuck off-swarm).
  void orchestrateSwarmMembership({
    db: prisma as never,
    hub: deps.hub,
    orgId,
    nodeId,
    roleHint,
    alreadyInSwarm: facts.swarmRole !== 'none',
    // Mesh-first join: advertise the node's confirmed mesh IP instead of its
    // LAN address so swarm control + data-plane traffic rides the mesh.
    // Absent/unconnected ⇒ undefined ⇒ agent's existing LAN self-derivation.
    // An empty string is "not addressed yet", never an address (QA-063).
    meshIp: facts.meshConnected && facts.meshIp ? facts.meshIp : null,
    // Manager liveness is hub truth: a live manager's fresh tokens always win
    // (no second swarm), and a known swarm whose managers stay away gets
    // re-elected instead of waited on forever. `db` only answers "does the
    // org have other enrolled nodes"; no swarm state is stored.
    peers: () =>
      deps.store
        .nodesForOrg(orgId)
        .filter((id) => deps.registry.get(id) !== undefined)
        .map((id) => ({
          nodeId: id,
          isManager: deps.store.managers.get(id),
          swarmState: deps.store.swarmStates.get(id),
        })),
    // QA-065: "already in a swarm" is only fine when it is THIS org's swarm.
    foreignSwarm: () =>
      foreignSwarmOf(deps.hub, orgId, nodeId, {
        inSwarm: facts.swarmRole !== 'none',
        isManager: facts.swarmRole === 'manager',
      }),
    onEvent: (e) => {
      if (e.state !== 'reelected' && e.state !== 'failed') return;
      console.warn(`[swarm] node ${e.nodeId}: ${e.state} — ${e.detail}`);
      void prisma.auditLog
        .create({
          data: {
            orgId: e.orgId,
            actorType: 'system',
            action: e.state === 'reelected' ? 'swarm.reelected' : 'node.swarm.join_failed',
            targetType: 'node',
            targetId: e.nodeId,
            metadata: { detail: e.detail },
          },
        })
        .catch(() => undefined);
    },
  }).catch((err) => {
    console.error('[swarm] membership orchestration failed:', err instanceof Error ? err.message : err);
  });
}

/** A binary frame: a stream chunk from a registered agent (anything else closes the socket). */
export function handleAgentBinary(ws: AgentSocket, message: Buffer): void {
  const nodeId = ws.data.nodeId;
  if (ws.data.state !== 'ready' || !nodeId) {
    ws.close(CloseCode.UNAUTHORIZED, 'expected register');
    return;
  }
  downloadHub.onChunk(nodeId, new Uint8Array(message.buffer, message.byteOffset, message.byteLength));
}

export function handleAgentClose(ws: AgentSocket, deps: Deps): void {
  const nodeId = ws.data.nodeId;
  if (!nodeId) return;
  // Only the node's CURRENT link carries its downloads; a superseded one closing doesn't end them.
  if (deps.registry.get(nodeId) === ws) downloadHub.onAgentGone(nodeId);
  deps.registry.remove(nodeId, ws);
  // Node liveness is hub-truth now (status/lastSeenAt columns removed). forget()
  // retains a last-known snapshot for ABAC/dr-reconcile, then drops live telemetry.
  deps.store.forget(nodeId);
}
