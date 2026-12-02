// Live-jobs dedup keys on (config, type) so an install's compile and upload
// both survive — the upload's terminal must not evict the compile (#1131).
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeFirmwareJob as makeJob } from "../_make-firmware-job.js";
import { JobStatus, JobType } from "../../src/api/types/firmware-jobs.js";
import type { ESPHomeApp } from "../../src/components/app-shell.js";
import {
  handleJobEvent,
  onFirmwareHistoryCleared,
  seedJobs,
} from "../../src/components/app-shell/jobs.js";

function makeHost(): ESPHomeApp {
  return {
    _firmwareJobs: new Map(),
    _activeJobs: new Map(),
    _recentJobs: new Map(),
    _recentJobTimers: new Map(),
  } as unknown as ESPHomeApp;
}

const done = (overrides: Parameters<typeof makeJob>[0]) =>
  makeJob({ status: JobStatus.COMPLETED, ...overrides });

describe("live jobs dedup (config, type)", () => {
  it("keeps an install's compile and upload terminals for the same config", () => {
    const host = makeHost();
    handleJobEvent(
      host,
      "job_completed",
      done({ job_id: "c", job_type: JobType.COMPILE })
    );
    handleJobEvent(
      host,
      "job_completed",
      done({ job_id: "u", job_type: JobType.UPLOAD, depends_on: "c" })
    );
    expect(new Set(host._firmwareJobs.keys())).toEqual(new Set(["c", "u"]));
  });

  it("still collapses two compiles for the same config to the newest", () => {
    const host = makeHost();
    handleJobEvent(
      host,
      "job_completed",
      done({ job_id: "c1", job_type: JobType.COMPILE })
    );
    handleJobEvent(
      host,
      "job_completed",
      done({ job_id: "c2", job_type: JobType.COMPILE })
    );
    expect(new Set(host._firmwareJobs.keys())).toEqual(new Set(["c2"]));
  });
});

// Stopping an install's compile cancels its dependent upload in the same
// cascade. The compile's cancel arrives while the upload is still queued, which
// the supersede branch mistook for a live successor and returned early without
// releasing the card's active slot — leaving it stuck "Installing" (#1482).
describe("stop during install releases the device's active slot", () => {
  const CFG = "kitchen.yaml";
  const queued = (o: Parameters<typeof makeJob>[0]) =>
    makeJob({ configuration: CFG, status: JobStatus.QUEUED, ...o });

  it("clears the active slot when a stopped compile cascades onto its upload", () => {
    const host = makeHost();
    // Install enqueues compile + dependent upload (upload queued first), then
    // the compile starts and becomes the latched active job.
    handleJobEvent(
      host,
      "job_queued",
      queued({ job_id: "u", job_type: JobType.UPLOAD, depends_on: "c" })
    );
    handleJobEvent(
      host,
      "job_queued",
      queued({ job_id: "c", job_type: JobType.COMPILE })
    );
    handleJobEvent(
      host,
      "job_started",
      queued({ job_id: "c", job_type: JobType.COMPILE, status: JobStatus.RUNNING })
    );
    expect(host._activeJobs.get(CFG)?.job_id).toBe("c");

    handleJobEvent(
      host,
      "job_cancelled",
      queued({ job_id: "c", job_type: JobType.COMPILE, status: JobStatus.CANCELLED })
    );
    handleJobEvent(
      host,
      "job_cancelled",
      queued({
        job_id: "u",
        job_type: JobType.UPLOAD,
        depends_on: "c",
        status: JobStatus.CANCELLED,
      })
    );
    expect(host._activeJobs.has(CFG)).toBe(false);
  });

  it("keeps a live successor's slot when an older job is cancelled", () => {
    const host = makeHost();
    handleJobEvent(
      host,
      "job_started",
      queued({ job_id: "old", job_type: JobType.COMPILE, status: JobStatus.RUNNING })
    );
    handleJobEvent(
      host,
      "job_queued",
      queued({ job_id: "new", job_type: JobType.COMPILE })
    );
    expect(host._activeJobs.get(CFG)?.job_id).toBe("new");

    handleJobEvent(
      host,
      "job_cancelled",
      queued({ job_id: "old", job_type: JobType.COMPILE, status: JobStatus.CANCELLED })
    );
    expect(host._activeJobs.get(CFG)?.job_id).toBe("new");
  });
});

// Ephemeral job types (a memory analysis) never enter history; the card
// still gets its short outcome flash.
describe("terminal analyze-memory jobs never enter history", () => {
  const CFG = "kitchen.yaml";

  it("drops the job and releases the active slot, keeping the recent flash", () => {
    const host = makeHost();
    const running = makeJob({
      job_id: "m1",
      job_type: JobType.ANALYZE_MEMORY,
      configuration: CFG,
      status: JobStatus.RUNNING,
    });
    handleJobEvent(host, "job_started", running);
    expect(host._firmwareJobs.has("m1")).toBe(true);
    expect(host._activeJobs.get(CFG)?.job_id).toBe("m1");

    handleJobEvent(host, "job_completed", { ...running, status: JobStatus.COMPLETED });
    expect(host._firmwareJobs.has("m1")).toBe(false);
    expect(host._activeJobs.has(CFG)).toBe(false);
    expect(host._recentJobs.get(CFG)?.job_id).toBe("m1");
  });

  it("leaves a terminal compile for the same device in place", () => {
    const host = makeHost();
    handleJobEvent(
      host,
      "job_completed",
      done({ job_id: "c", job_type: JobType.COMPILE, configuration: CFG })
    );
    handleJobEvent(
      host,
      "job_failed",
      makeJob({
        job_id: "m2",
        job_type: JobType.ANALYZE_MEMORY,
        configuration: CFG,
        status: JobStatus.FAILED,
      })
    );
    expect(new Set(host._firmwareJobs.keys())).toEqual(new Set(["c"]));
  });
});

describe("follow_jobs snapshot replay", () => {
  afterEach(() => vi.useRealTimers());

  it("applies a burst of snapshot frames in one pass", () => {
    vi.useFakeTimers();
    const host = makeHost();
    let sets = 0;
    let jobs = host._firmwareJobs;
    Object.defineProperty(host, "_firmwareJobs", {
      get: () => jobs,
      set: (v) => {
        sets++;
        jobs = v;
      },
    });
    for (const id of ["a", "b", "c"]) {
      handleJobEvent(host, "snapshot", done({ job_id: id }));
    }
    expect(sets).toBe(0);
    vi.runAllTimers();
    expect(sets).toBe(1);
    expect(new Set(host._firmwareJobs.keys())).toEqual(new Set(["a", "b", "c"]));
  });

  it("keeps a live event that raced ahead of the buffered snapshot", () => {
    vi.useFakeTimers();
    const host = makeHost();
    handleJobEvent(host, "snapshot", makeJob({ job_id: "a", status: JobStatus.QUEUED }));
    handleJobEvent(
      host,
      "job_started",
      makeJob({ job_id: "a", status: JobStatus.RUNNING })
    );
    vi.runAllTimers();
    expect(host._firmwareJobs.get("a")!.status).toBe(JobStatus.RUNNING);
  });

  it("does not resurrect a job that a live terminal event removed", () => {
    vi.useFakeTimers();
    const host = makeHost();
    const memory = {
      job_id: "m",
      job_type: JobType.ANALYZE_MEMORY,
      configuration: "a.yaml",
    };
    handleJobEvent(host, "snapshot", makeJob({ ...memory, status: JobStatus.RUNNING }));
    handleJobEvent(
      host,
      "job_completed",
      makeJob({ ...memory, status: JobStatus.COMPLETED })
    );
    vi.runAllTimers();
    expect(host._firmwareJobs.has("m")).toBe(false);
    expect(host._activeJobs.has("a.yaml")).toBe(false);
  });

  it("keeps the active slot picked by a live event", () => {
    vi.useFakeTimers();
    const host = makeHost();
    const base = { configuration: "a.yaml" };
    handleJobEvent(
      host,
      "snapshot",
      makeJob({ ...base, job_id: "c", status: JobStatus.QUEUED })
    );
    handleJobEvent(
      host,
      "snapshot",
      makeJob({ ...base, job_id: "u", status: JobStatus.QUEUED })
    );
    handleJobEvent(
      host,
      "job_started",
      makeJob({ ...base, job_id: "c", status: JobStatus.RUNNING })
    );
    vi.runAllTimers();
    expect(host._activeJobs.get("a.yaml")!.job_id).toBe("c");
  });

  it("lets a replay frame replace an older initial-state row", () => {
    vi.useFakeTimers();
    const host = makeHost();
    seedJobs(host, [makeJob({ job_id: "a", status: JobStatus.RUNNING })]);
    handleJobEvent(
      host,
      "snapshot",
      makeJob({ job_id: "a", status: JobStatus.COMPLETED })
    );
    vi.runAllTimers();
    expect(host._firmwareJobs.get("a")!.status).toBe(JobStatus.COMPLETED);
    expect(host._activeJobs.size).toBe(0);
  });

  it("does not restore cleared history from buffered frames", () => {
    vi.useFakeTimers();
    const host = makeHost();
    handleJobEvent(
      host,
      "snapshot",
      makeJob({ job_id: "a", status: JobStatus.COMPLETED })
    );
    onFirmwareHistoryCleared(host);
    vi.runAllTimers();
    expect(host._firmwareJobs.size).toBe(0);
  });

  it("keeps the active map identity when a batch only adds finished jobs", () => {
    vi.useFakeTimers();
    const host = makeHost();
    const before = host._activeJobs;
    handleJobEvent(
      host,
      "snapshot",
      makeJob({ job_id: "a", status: JobStatus.COMPLETED })
    );
    vi.runAllTimers();
    expect(host._activeJobs).toBe(before);
  });

  it("keeps a slot set earlier in the batch when a later terminal frame is for another job", () => {
    vi.useFakeTimers();
    const host = makeHost();
    const base = { configuration: "a.yaml" };
    seedJobs(host, [makeJob({ ...base, job_id: "c", status: JobStatus.RUNNING })]);
    handleJobEvent(
      host,
      "snapshot",
      makeJob({ ...base, job_id: "u", status: JobStatus.QUEUED })
    );
    handleJobEvent(
      host,
      "snapshot",
      makeJob({ ...base, job_id: "c", status: JobStatus.COMPLETED })
    );
    vi.runAllTimers();
    expect(host._activeJobs.get("a.yaml")!.job_id).toBe("u");
  });

  it("releases a slot set earlier in the batch when a later frame terminates that job", () => {
    vi.useFakeTimers();
    const host = makeHost();
    const base = { configuration: "a.yaml" };
    handleJobEvent(
      host,
      "snapshot",
      makeJob({ ...base, job_id: "u", status: JobStatus.QUEUED })
    );
    handleJobEvent(
      host,
      "snapshot",
      makeJob({ ...base, job_id: "u", status: JobStatus.COMPLETED })
    );
    vi.runAllTimers();
    expect(host._activeJobs.has("a.yaml")).toBe(false);
  });
});
