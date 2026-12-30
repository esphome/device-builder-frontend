import type { FirmwareJob, JobType } from "../api/types/firmware-jobs.js";

/** First job held behind *jobId* with one of *types* — the chain's dependent tail. */
export function findDependent(
  jobs: Map<string, FirmwareJob>,
  jobId: string,
  types: readonly JobType[]
): FirmwareJob | undefined {
  for (const j of jobs.values()) {
    if (j.depends_on === jobId && types.includes(j.job_type)) return j;
  }
  return undefined;
}
