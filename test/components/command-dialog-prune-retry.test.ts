// Retry on a failed or stopped prune re-queues it: the prune job is first
// attached through followJob, so startCommand is only ever its Retry path.

import { describe, expect, it, vi } from "vitest";
import { makeFirmwareJob as makeJob } from "../_make-firmware-job.js";
import { JobStatus, JobType } from "../../src/api/types/firmware-jobs.js";
import { startCommand } from "../../src/components/command-dialog/commands.js";
import { makeCommandDialogHost as makeHost } from "./_command-dialog-host.js";

describe("command dialog prune retry", () => {
  it("queues a new prune job and follows it", async () => {
    const job = makeJob({
      job_id: "prune-2",
      job_type: JobType.PRUNE_BUILD_ENV,
      configuration: "",
      status: JobStatus.QUEUED,
    });
    const firmwarePruneBuildEnv = vi.fn().mockResolvedValue(job);
    const { host, follows } = makeHost(
      new Map(),
      { firmwarePruneBuildEnv },
      { _commandType: "prune", _state: "error", configuration: "", _jobId: "prune-1" }
    );

    await startCommand(host);

    expect(firmwarePruneBuildEnv).toHaveBeenCalledTimes(1);
    expect(host._jobId).toBe("prune-2");
    expect(Object.keys(follows)).toEqual(["prune-2"]);
  });
});
