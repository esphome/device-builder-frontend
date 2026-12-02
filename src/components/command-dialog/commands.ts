import { APIError } from "../../api/api-error.js";
import { type FirmwareJob, JobStatus, JobType } from "../../api/types/firmware-jobs.js";
import { ErrorCode } from "../../api/types/protocol.js";
import { OTA_PORT } from "../../api/types/streaming.js";
import { isTerminalJob, isTerminalJobStatus } from "../../util/firmware-job-status.js";
import { isNeverFlashed } from "../../util/never-flashed.js";
import { resumeFollowOnReady } from "../../util/resume-follow.js";
import { isValidationFailureLine } from "../../util/validation-log.js";
import { classifyNoCompatiblePeerReason } from "../../util/version-mismatch.js";
import type { CommandType, ESPHomeCommandDialog } from "../command-dialog.js";

const JOB_TYPE_TO_COMMAND: Record<JobType, CommandType> = {
  [JobType.COMPILE]: "compile",
  [JobType.INSTALL]: "install",
  [JobType.UPLOAD]: "install",
  [JobType.CLEAN]: "clean",
  [JobType.RESET_BUILD_ENV]: "reset",
  [JobType.PRUNE_BUILD_ENV]: "prune",
  [JobType.RENAME]: "rename",
  [JobType.ANALYZE_MEMORY]: "analyze_memory",
};

// The flash tail a compile head chains into — the only job types that ever
// hold a non-empty depends_on.
const CHAIN_FLASH_TYPES: readonly JobType[] = [JobType.UPLOAD, JobType.RENAME];
const UPLOAD_TYPES: readonly JobType[] = [JobType.UPLOAD];

// A live COMPILE with a held dependent is a chain head — attach in the
// chain's command mode so success reflects the flash, not just the build.
// Terminal reattach keeps plain compile mode: it's a log-review path and
// must show the log the user clicked, not chain into the flash log.
export function deriveFollowCommandType(
  jobs: Map<string, FirmwareJob>,
  job: FirmwareJob
): CommandType {
  // COMPILE-gated like firmwareJobTypeLabel: a failed OTA upload converted
  // offline also carries the flag but reopens as the Install it was.
  if (job.is_deferred_install && job.job_type === JobType.COMPILE) {
    return "offline_compile";
  }
  if (job.job_type === JobType.COMPILE && !isTerminalJobStatus(job.status)) {
    const dependent = findDependent(jobs, job.job_id, CHAIN_FLASH_TYPES);
    if (dependent) return JOB_TYPE_TO_COMMAND[dependent.job_type];
  }
  return JOB_TYPE_TO_COMMAND[job.job_type];
}

// An install chain is followed via its COMPILE head, but the flash target
// lives on the dependent UPLOAD — restoring port/bootloader off the head
// reads empty/false and a later "Build locally instead" resubmit flashes
// the app at the default address.
export function findDependentUpload(
  jobs: Map<string, FirmwareJob>,
  job: FirmwareJob
): FirmwareJob | undefined {
  if (job.job_type !== JobType.COMPILE) return undefined;
  return findDependent(jobs, job.job_id, UPLOAD_TYPES);
}

// First job held behind *jobId* with one of *types* — the chain's dependent tail.
function findDependent(
  jobs: Map<string, FirmwareJob>,
  jobId: string,
  types: readonly JobType[]
): FirmwareJob | undefined {
  for (const j of jobs.values()) {
    if (j.depends_on === jobId && types.includes(j.job_type)) return j;
  }
  return undefined;
}

export async function detachStream(host: ESPHomeCommandDialog): Promise<void> {
  if (!host._streamId) return;
  const streamId = host._streamId;
  host._streamId = "";
  // Flush the rAF batch so teardowns that keep the buffer visible
  // (close, hand-off, force-local) paint every line that arrived.
  // Restart paths follow up with a reset.
  host._log.flush();
  try {
    await host._api.stopStream(streamId);
  } catch {
    /* a stop that fails because the stream already finished is the common case */
  }
}

// Reset the per-run state a fresh attach starts from: the output buffer,
// status banner, and the failure flags that gate the reset/validation hints.
// Shared by every entry point that reuses the singleton dialog for a new run.
export function resetRunState(host: ESPHomeCommandDialog): void {
  host._state = "running";
  host._log.reset();
  host._statusMessage = "";
  host._userStopped = false;
  host._failedDuringValidate = false;
  host._compileMissingDependent = false;
  host._failedDuringFlash = false;
  host._connectionInterrupted = false;
  host._awaitingWakeAfter = "";
}

// Clear the followed-job binding: ids, primed snapshots, and timer clocks.
export function resetJobBinding(host: ESPHomeCommandDialog): void {
  host._jobId = "";
  host._timerJobId = "";
  host._jobStatus = null;
  host._primedSource = null;
  host._timer.reset();
}

// Restart the dialog onto *job*. The cleared binding is what makes the prime
// take the fresh timer rather than inherit the chain's.
function restartRunOn(host: ESPHomeCommandDialog, job: FirmwareJob): void {
  resetRunState(host);
  resetJobBinding(host);
  host._closeTimerDetail();
  host._resetAnsiLogScroll();
  primeAndFollow(host, job);
}

export async function startCommand(host: ESPHomeCommandDialog): Promise<void> {
  await detachStream(host);
  host._jobId = "";
  resetRunState(host);
  // Clear primed snapshots so a Retry that picks a different source can't
  // leak the prior job's REMOTE label into renderBuildFailureSuggestion
  // before the new _jobs context update lands. open() already clears these
  // on a fresh dialog; startCommand is the Retry path.
  host._jobStatus = null;
  host._primedSource = null;

  if (host._commandType === "validate") {
    startValidateStream(host);
    return;
  }
  await startFirmwareJob(host);
}

// Validate uses the per-connection streaming command (not a queued job).
export function startValidateStream(host: ESPHomeCommandDialog): void {
  host._streamId = host._api.validate(
    host.configuration,
    {
      onOutput: (line) => {
        host._enqueueLine(line);
        if (isValidationFailureLine(line)) host._failedDuringValidate = true;
      },
      onResult: (data) => {
        host._streamId = "";
        host._log.flush();
        host._state = data.success ? "success" : "error";
        host._statusMessage = host._localize(
          data.success ? "command.validate_success" : "command.validate_failed"
        );
      },
      onError: (error) => {
        host._streamId = "";
        host._log.flush();
        host._state = "error";
        host._statusMessage = error;
      },
      onConnectionLost: () => {
        // The validate subprocess died with the connection; a re-run
        // would be a fresh submission, so leave that to the user.
        host._streamId = "";
        markConnectionInterrupted(host);
      },
    },
    { showSecrets: host._showSecrets }
  );
}

// --show-secrets is baked into the subprocess at spawn time — toggling has
// to tear down + restart. Serialised via _restartInflight so a fast double-
// toggle can't race two restarts (detachStream clears _streamId
// synchronously, so without the guard a second click during the awaited stop
// proceeds with a no-op detach + spawn, then the original await resumes and
// spawns another stream).
export async function toggleShowSecrets(host: ESPHomeCommandDialog): Promise<void> {
  host._showSecrets = !host._showSecrets;
  if (host._commandType !== "validate") return;
  if (host._restartInflight) return;
  host._restartInflight = true;
  try {
    await detachStream(host);
    host._log.reset();
    host._state = "running";
    host._statusMessage = "";
    host._resetAnsiLogScroll();
    startValidateStream(host);
  } finally {
    host._restartInflight = false;
  }
}

// Queue a firmware job, then follow its output via follow_job.
export async function startFirmwareJob(host: ESPHomeCommandDialog): Promise<void> {
  let job: FirmwareJob;
  try {
    switch (host._commandType) {
      case "offline_compile":
      case "install":
        job = await host._api.firmwareInstall(
          host.configuration,
          host._port,
          false,
          host._bootloader
        );
        break;
      case "compile":
        job = await host._api.firmwareCompile(host.configuration);
        break;
      case "clean":
        job = await host._api.firmwareClean(host.configuration);
        break;
      case "analyze_memory":
        job = await host._api.firmwareAnalyzeMemory(host.configuration);
        break;
      case "prune":
        job = await host._api.firmwarePruneBuildEnv();
        break;
      default:
        return;
    }
  } catch (err) {
    host._state = "error";
    host._statusMessage = _installErrorMessage(host, err);
    return;
  }

  primeAndFollow(host, job);
}

// The creation-time source snapshot the overlay paints from before the jobs
// context catches up.
export function primedSourceOf(
  job: FirmwareJob
): NonNullable<ESPHomeCommandDialog["_primedSource"]> {
  return {
    source: job.source,
    source_label: job.source_label,
    source_esphome_version: job.source_esphome_version,
    source_pin_sha256: job.source_pin_sha256,
  };
}

// Prime status + source so the overlay paints on the first frame, then follow.
// Leaves _commandType to the caller (the install chain relies on it).
function primeAndFollow(host: ESPHomeCommandDialog, job: FirmwareJob): void {
  host._jobId = job.job_id;
  // Chaining from the compile head into its dependent flash keeps the timer
  // on the compile — the build time (clocks + backend stamps) lives there;
  // the flash tail has neither, so re-pointing would reset the readout
  // mid-install. Any other (re)prime is a fresh run and takes the new job.
  if (!host._timerJobId || job.depends_on !== host._timerJobId) {
    host._timerJobId = job.job_id;
  }
  host._jobStatus = job.status;
  host._primedSource = primedSourceOf(job);
  followJob(host, job.job_id);
}

export function followJob(host: ESPHomeCommandDialog, jobId: string): void {
  // Snapshot whether this attach saw the job live. Reattaching to a
  // terminal job is a review path: yanking the user to logs after they
  // opened firmware-tasks for past output is the surprise behaviour.
  const wasLiveAtAttach = !isTerminalJobStatus(host._jobStatus);
  host._streamId = host._api.firmwareFollowJob(jobId, {
    onOutput: (line) => {
      host._enqueueLine(line);
      if (isValidationFailureLine(line)) host._failedDuringValidate = true;
    },
    onResult: (result) => {
      host._streamId = "";
      host._log.flush();
      const success = result.status === JobStatus.COMPLETED;

      // Queued is the outcome regardless of which job carried it; check
      // before chaining into a dependent flash — a converted chain's
      // upload is already cancelled.
      if (result.queued_update_armed) {
        host._jobId = "";
        // Arm the wake watcher only for a live interactive install — same
        // predicate as the logs flip below; a reattach is a review path.
        if (wasLiveAtAttach && host._commandType === "install") {
          host._awaitingWakeAfter = jobId;
          if (maybeFollowWakeUpload(host)) return; // wake flash already live
        }
        host._state = "success";
        // A never-flashed device can't come online by itself, so
        // "installs when it comes back online" would be a dead promise
        // — point at the USB first-install instead.
        host._statusMessage = host._localize(
          isNeverFlashed(host._localDevice)
            ? "dashboard.queued_first_install"
            : "dashboard.queued_successfully"
        );
        return;
      }

      // On a successful install/rename COMPILE, follow the dependent flash —
      // the install's UPLOAD or the rename's flash-and-swap tail — so success
      // reflects the device, not just the build (#1131). Gate on the finished
      // job being the COMPILE so the flash's own completion falls through.
      const finished = host._jobs.get(jobId);
      if (
        success &&
        (host._commandType === "install" || host._commandType === "rename") &&
        finished?.job_type === JobType.COMPILE
      ) {
        // The held dependent is created with the chain; its job_queued is
        // ordered ahead of this compile's job_completed on the shared WS, so it
        // is normally already in _jobs. A miss is therefore a real backend gap.
        const flash = findDependent(host._jobs, jobId, CHAIN_FLASH_TYPES);
        if (flash) {
          // primeAndFollow re-primes the source snapshot from the flash (local)
          // so the remote-builder sub-line doesn't linger on the compile's
          // receiver.
          primeAndFollow(host, flash);
          return;
        }
        // No flash step — the device was never flashed, so don't report success.
        console.warn("compile succeeded but no dependent flash for job", jobId);
        host._state = "error";
        host._statusMessage = host._localize(`command.${host._commandType}_failed`);
        // The compile succeeded, so the clean/reset build-failure hint is
        // misleading here — suppress it.
        host._compileMissingDependent = true;
        host._jobId = "";
        return;
      }

      host._state = success ? "success" : "error";
      host._statusMessage = host._localize(
        success
          ? `command.${host._commandType}_success`
          : `command.${host._commandType}_failed`
      );
      // Latched here, where the outcome is known — a render-time read of the
      // jobs context would degrade when history pruning evicts the job. A
      // combined INSTALL job can't be attributed to a phase and stays false.
      host._failedDuringFlash = !success && finished?.job_type === JobType.UPLOAD;
      host._jobId = "";
      if (
        success &&
        wasLiveAtAttach &&
        host._commandType === "install" &&
        host._showLogsAfterInstall
      ) {
        host._flipToLogs();
      }
    },
    onError: (error) => {
      host._streamId = "";
      host._log.flush();
      host._state = "error";
      host._statusMessage = error;
      host._jobId = "";
    },
    onConnectionLost: () => {
      // The job keeps running server-side; keep _jobId and re-follow
      // once the reconnect's auth lands. The follow replays the full
      // history, so the log resets rather than duplicating it.
      host._streamId = "";
      resumeFollowOnReady(host._api, {
        // Stale when the dialog closed, the user stopped, the chain
        // moved to the dependent flash, or something already reattached.
        isStale: () => !host._open || host._jobId !== jobId || host._streamId !== "",
        resume: () => {
          host._log.reset();
          host._resetAnsiLogScroll();
          followJob(host, jobId);
        },
        giveUp: () => {
          markConnectionInterrupted(host);
          host._jobId = "";
        },
      });
    },
  });
}

// A queued update's wake flash is a brand-new standalone OTA UPLOAD (no
// depends_on — the deferral's held upload was cancelled), so no chain link
// reaches it; re-follow it off the jobs context and report whether a follow
// started. The armed job id is excluded: its result frame can outrun the
// terminal event on the context, and a re-slept device's failed flash must
// not chase its own stale entry.
export function maybeFollowWakeUpload(host: ESPHomeCommandDialog): boolean {
  if (!host._awaitingWakeAfter || !host._open || host._jobId || host._streamId) {
    return false;
  }
  for (const j of host._jobs.values()) {
    if (
      j.job_type === JobType.UPLOAD &&
      j.depends_on === "" &&
      j.configuration === host.configuration &&
      j.job_id !== host._awaitingWakeAfter &&
      j.port === OTA_PORT &&
      !isTerminalJob(j)
    ) {
      // Fresh buffer on purpose (unlike the in-chain hand-off): the build
      // output can be hours stale by wake time, and the follow replays only
      // the upload's own history.
      restartRunOn(host, j);
      return true;
    }
  }
  return false;
}

// Terminal interruption state; the message and the hint-suppressing
// flag travel together.
function markConnectionInterrupted(host: ESPHomeCommandDialog): void {
  host._log.flush();
  host._state = "error";
  host._statusMessage = host._localize("command.connection_interrupted");
  host._connectionInterrupted = true;
}

export function stopCommand(host: ESPHomeCommandDialog): void {
  if (host._state !== "running") return;
  // The cancel can't reach the backend while disconnected.
  if (!host._apiConnected) return;
  if (host._jobId) host._api.firmwareCancel(host._jobId).catch(() => {});
  host._state = "error";
  host._userStopped = true;
  host._statusMessage = host._localize("command.stopped");
  void detachStream(host);
  host._jobId = "";
}

// Cancel-already-terminal race: backend rejects with NOT_FOUND (job already
// cleared) or INVALID_ARGS ("Cannot cancel a {status} job"). Anything else is
// re-raised so we don't queue a second install while the original keeps running.
function isCancelAlreadyTerminal(err: unknown): boolean {
  if (!(err instanceof APIError)) return false;
  return (
    err.errorCode === ErrorCode.NOT_FOUND || err.errorCode === ErrorCode.INVALID_ARGS
  );
}

function formatForceLocalError(err: unknown): string {
  if (err instanceof APIError) return err.details || err.errorCode;
  if (err instanceof Error) return err.message;
  return String(err);
}

function _installErrorMessage(host: ESPHomeCommandDialog, err: unknown): string {
  if (
    err instanceof APIError &&
    err.errorCode === ErrorCode.NO_COMPATIBLE_PEER &&
    host._appVersion
  ) {
    // ``_appVersion`` empty during a reconnect race would leak ``""``
    // into the ``{local}`` placeholder and misattribute the bucket;
    // fall through to the raw backend message until the version
    // snapshot lands.
    const reason = classifyNoCompatiblePeerReason(
      host._pairings?.values() ?? [],
      host._appVersion
    );
    return host._localize(`command.install_no_compatible_peer_${reason}`, {
      local: host._appVersion,
    });
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

// Cancel the in-flight REMOTE install and resubmit as LOCAL. Dialog stays
// attached: followJob on the new id re-primes _primedSource so the sub-line
// disappears on the very first paint.
export async function onForceLocalClick(host: ESPHomeCommandDialog): Promise<void> {
  if (host._switchingToLocal) return;
  host._switchingToLocal = true;
  const configuration = host.configuration;
  const port = host._port;
  const cancelJobId = host._jobId;
  try {
    if (cancelJobId) {
      try {
        await host._api.firmwareCancel(cancelJobId);
      } catch (cancelErr) {
        if (!isCancelAlreadyTerminal(cancelErr)) throw cancelErr;
      }
    }
    const job = await host._api.firmwareInstall(
      configuration,
      port,
      true,
      host._bootloader
    );
    // Keep _commandType "install": the public followJob would derive "compile"
    // from the returned COMPILE (#1131) and skip the chain. Clear the
    // cancelled attempt, then restart onto the fresh compile.
    await detachStream(host);
    restartRunOn(host, job);
  } catch (err) {
    host._state = "error";
    host._statusMessage = host._localize("command.force_local_failed");
    const detail = formatForceLocalError(err);
    if (detail) {
      host._log.flush();
      host._log.append([detail]);
    }
  } finally {
    host._switchingToLocal = false;
  }
}
