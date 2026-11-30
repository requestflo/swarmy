/**
 * Every threshold "why is my app down?" uses, named with its default in one
 * place (BR-100: durations and thresholds are named settings with a
 * default). No imports, so the task summary the agent runs (`inventory.ts`),
 * the rules (`diagnosis.ts`), the controller's gatherer and the dashboard all
 * read the same object. DR-059 (why is my app down is read from Docker) says
 * why these are not yet a setting a team can change.
 */
export interface DiagnosisSettings {
  /** A deploy this many minutes or less before the failures began is the suspect. */
  releaseSuspectMinutes: number;
  /** A task counts as having run fine only if it stayed up this long (ms); a crash-loop blip doesn't. */
  healthyRunMs: number;
  /** "Give it more memory" multiplies the current limit by this. */
  memoryRaiseFactor: number;
  /** Never suggest a memory limit above this, per copy (bytes). */
  memoryCeilingBytes: number;
  /** Lines of the failing part's output read and shown. */
  logTailLines: number;
  /**
   * A cause (out of memory, a missing variable, the error it printed) is read
   * only from this many last lines: the ones just before it stopped, not an
   * older copy's.
   */
  causeLines: number;
  /** Failing parts read in detail per app (the rest are counted, not read). */
  maxPartsRead: number;
  /** Releases read to find the suspect deploy and the version to put back. */
  releasesRead: number;
  /** How long the controller waits for a part's last lines (ms). */
  logReadTimeoutMs: number;
  /** How long the controller keeps a part's inspect and last lines for other viewers (ms). */
  readCacheMs: number;
  /** How often the dashboard asks again while the app needs you (ms). */
  pollMs: number;
}

export const DEFAULT_DIAGNOSIS_SETTINGS: Readonly<DiagnosisSettings> = {
  releaseSuspectMinutes: 30,
  healthyRunMs: 60_000,
  memoryRaiseFactor: 2,
  memoryCeilingBytes: 16 * 1024 ** 3,
  logTailLines: 40,
  causeLines: 8,
  maxPartsRead: 3,
  releasesRead: 10,
  logReadTimeoutMs: 4_000,
  readCacheMs: 10_000,
  pollMs: 15_000,
};
