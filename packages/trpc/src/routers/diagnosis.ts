import { z } from 'zod';
import { orgProcedure, router } from '../trpc';
import { diagnoseAppDown } from '../services/diagnosis.service';

/**
 * "Why is my app down?" (BR-106, BR-107). A read: the cause and the one fix,
 * composed from what Docker knows, for the caller's org only. The fix itself
 * runs through the action that already owns it (`services.update`,
 * `services.setSecretVar`, `services.restart`, `releases.rollback`), so its
 * policy check and audit row are that action's (BR-007, DR-036).
 */
export const diagnosisRouter = router({
  /** One app's diagnosis; null when nothing in it is failing or degraded. */
  app: orgProcedure
    .input(z.object({ stack: z.string().min(1).max(200) }))
    .query(({ ctx, input }) => diagnoseAppDown(ctx, input)),
});
