/**
 * Single source of truth for protocol-level constants shared by the agent
 * (apps/agent) and the controller gateway (apps/api).
 */

/** Bumped on breaking wire changes. Pinned in the `swarmy.vN` subprotocol. */
export const PROTOCOL_VERSION = 1 as const;

/**
 * Every protocol version this controller can speak. An agent whose
 * `protocolVersions` share none of these is incompatible (`agentSkew`).
 * Widen this, never narrow it, when a new version lands beside the old one.
 */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly number[] = [PROTOCOL_VERSION];

/** WebSocket subprotocol advertised by the agent and required by the gateway. */
export const SUBPROTOCOL = `swarmy.v${PROTOCOL_VERSION}`;

/** Hard cap for a single WS frame (gateway `maxPayload`, agent pre-check). */
export const MAX_MESSAGE_BYTES = 1_048_576; // 1 MiB
/** Per `logChunk` payload cap; larger output is split into multiple chunks. */
export const MAX_LOG_CHUNK_BYTES = 65_536; // 64 KiB

/** First frame must be `register` within this window or the gateway closes. */
export const REGISTER_TIMEOUT_MS = 10_000;
/** Controller-dictated cadences (sent in registerAck). */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
export const DEFAULT_METRICS_INTERVAL_MS = 5_000;
/** A node is marked offline after this much silence (any inbound frame resets). */
export const OFFLINE_TIMEOUT_MS = DEFAULT_HEARTBEAT_INTERVAL_MS * 3;

/** Agent reconnect backoff (full-jitter). */
export const BACKOFF = {
  baseMs: 1_000,
  maxMs: 30_000,
  factor: 2,
  /** A connection up at least this long resets the attempt counter. */
  stableMs: 60_000,
  /** Abort a dial that hasn't reached OPEN by this deadline (hung SYN/upgrade). */
  dialTimeoutMs: 15_000,
} as const;

/**
 * Agent dead-link detection. The controller echoes a `ping` for every agent
 * heartbeat; once an agent has seen one, silence longer than this means the
 * link is dead even though the socket still reads OPEN (the peer vanished
 * without a FIN/RST: controller task killed, overlay veth NO-CARRIER) and
 * the agent drops it and redials.
 */
export const AGENT_LINK_IDLE_TIMEOUT_MS = DEFAULT_HEARTBEAT_INTERVAL_MS * 4;
/**
 * No live controller link for this long → the agent's own network endpoint is
 * presumed broken (a container agent's overlay attachment does not heal by
 * redialing), so a container agent exits and its restart policy recycles it.
 */
export const AGENT_STRANDED_EXIT_MS = 5 * 60_000;

/** Idempotency cache for already-seen command ids. */
export const COMMAND_DEDUP_TTL_MS = 600_000;
export const COMMAND_DEDUP_MAX = 1024;

/** Application-level close codes (4xxx = swarmy-specific). */
export const CloseCode = {
  UNAUTHORIZED: 4401,
  FORBIDDEN: 4403,
  UNSUPPORTED_VERSION: 4406,
  REGISTER_TIMEOUT: 4408,
  DUPLICATE_SESSION: 4409,
  MESSAGE_TOO_LARGE: 4413,
  INTERNAL: 1011,
  RESTARTING: 1012,
  TRY_AGAIN_LATER: 1013,
} as const;
export type CloseCode = (typeof CloseCode)[keyof typeof CloseCode];

/**
 * While a command reports `progress` (a deploy pulling a big image on a small
 * node), the hub re-arms its deadline to at least this idle budget on every
 * frame — so a pull that keeps moving never times out, and one that stalls
 * fails after this long without a frame.
 */
export const PROGRESS_IDLE_TIMEOUT_MS = 300_000;
/** Hard ceiling from dispatch for a command that keeps reporting progress. */
export const PROGRESS_MAX_TIMEOUT_MS = 45 * 60_000;

/** Per-command execution timeouts (ms) the agent enforces. 0 = no timeout. */
export const DEFAULT_COMMAND_TIMEOUTS: Record<string, number> = {
  buildImage: 1800000,
  pruneImages: 120000,
  // Idle budget: a deploy that pulls its image first (secret-env shim) streams
  // `progress` frames, each re-arming the deadline — see DEPLOY_PULL_*.
  deployService: 120_000,
  removeService: 60_000,
  scaleService: 60_000,
  restartService: 120_000,
  // A confirmed label change may wait for one snapshot already listing, then
  // list its own: 2 x the agent's SWARMY_SNAPSHOT_TIMEOUT_MS (20 s) and the update.
  updateServiceLabels: 60_000,
  pullImage: 600_000,
  execCommand: 300_000,
  applyIngress: 30_000,
  updateSwarmNode: 30_000,
  updateAgent: 300_000,
  // Answers at once, then exits ~0.75 s later (the supervisor restarts it).
  restartAgent: 15_000,
  streamLogs: 0,
  // Backups move whole databases/volumes through restic: the 15s fallback made
  // every non-trivial backup/restore report "command timeout" while the agent
  // kept working. Generous ceilings; callers may pass a tighter explicit value.
  backupVolume: 4 * 3_600_000,
  restoreVolume: 4 * 3_600_000,
  listSnapshots: 180_000,
  // Read-only `restic ls` of one directory: loading the repo index is the slow part.
  snapshotLs: 180_000,
  dbBackup: 4 * 3_600_000,
  dbRestore: 4 * 3_600_000,
  // Read-only PITR window check: one `wal-g backup-list` (+ a WAL listing).
  dbPitrWindow: 300_000,
  // Read-only WAL continuity check: one `wal-g wal-verify` (+ the WAL listing).
  dbWalVerify: 300_000,
  // `wal-g copy` of one base backup + the WAL since it, then the copy's own window read.
  dbWalgCopy: 4 * 3_600_000,
  // Read-only: one in-task shell loop over the edge's `.crt` files.
  edgeCerts: 30_000,
  // Renew now: two reloads + up to `waitMs` (≤ 5 min) for the CA, then a restore.
  edgeCertRenew: 420_000,
  appDbBackup: 4 * 3_600_000,
  appDbRestore: 4 * 3_600_000,
  appDbVerify: 2 * 3_600_000,
  // One bounded BullMQ EVAL on a cache member (queue studio / queue sampler).
  queueOp: 30_000,
  // Database studio: one bounded query (statement timeout default 15s, max 120s,
  // plus the in-task kill margin). Callers pass statement timeout + 15s.
  dbQuery: 60_000,
  ping: 5_000,
  // Up to 5 MX targets × perTargetMs (6s default), sequential.
  probeSmtp: 45_000,
  // Add a disk (host one-shots): a probe is quick; mkfs on a big cloud volume
  // (lazy inode init, no discard) and an online resize2fs take minutes.
  listDisks: 60_000,
  formatDisk: 900_000,
  growDisk: 900_000,
  // Re-attach (QA-075b): waits for the disk's apps to stop, then rsyncs what
  // was written to the root disk — bounded by how much there is.
  repairDisk: 4 * 3_600_000,
};
