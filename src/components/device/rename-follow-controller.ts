import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { ConfiguredDevice } from "../../api/types/devices.js";
import { type FirmwareJob, JobStatus, JobType } from "../../api/types/firmware-jobs.js";
import type { LocalizeFunc } from "../../common/localize.js";
import { withBase } from "../../util/base-path.js";
import { deviceEditorUrl } from "../../util/file-paths.js";
import { isTerminalJob } from "../../util/firmware-job-status.js";
import { navigate } from "../../util/navigation.js";
import { notifyInfo } from "../../util/notify.js";
import { hasOpenDialog } from "../../util/open-dialogs.js";

export interface RenameFollowOptions {
  configuration: () => string;
  devices: () => readonly ConfiguredDevice[];
  jobs: () => ReadonlyMap<string, FirmwareJob>;
  /** Something on the page is unsaved or being saved, or the user is leaving. */
  busy: () => boolean;
  localize: () => LocalizeFunc;
}

/** Moves the device page to the new name once a rename of its device is done. */
export class RenameFollowController implements ReactiveController {
  /** The page's configuration once it was in the device list. A device that
   *  never was may only share its name with an old rename in the job history. */
  private _listed: string | null = null;

  /** Jobs first seen while the page's device was listed, by whether they were done
   *  then. A rename that was done is of an earlier device with the same name. */
  private _seenDone = new Map<string, boolean>();

  /** The finished rename; its job can be cleared while the page waits. */
  private _rename: FirmwareJob | undefined;

  private _moving = Promise.resolve();

  constructor(
    host: ReactiveControllerHost,
    private readonly _opts: RenameFollowOptions
  ) {
    host.addController(this);
  }

  hostConnected(): void {
    window.addEventListener("wa-after-hide", this._onDialogHidden);
  }

  hostDisconnected(): void {
    window.removeEventListener("wa-after-hide", this._onDialogHidden);
  }

  hostUpdated(): void {
    this._check();
  }

  /** Resolves once the page has moved, or right away when it has no reason to. */
  moved(): Promise<void> {
    this._check();
    return this._moving;
  }

  // The dialog counts as open until its own re-render.
  private _onDialogHidden = () => {
    setTimeout(() => this._check());
  };

  private _check(): void {
    const configuration = this._opts.configuration();
    // The page stays up while the next one loads.
    if (window.location.pathname !== withBase(deviceEditorUrl(configuration))) return;
    if (this._isListed(configuration)) {
      // The page's device is another one than before.
      if (this._listed !== configuration || this._rename) this._seenDone.clear();
      for (const job of this._opts.jobs().values()) {
        if (!this._seenDone.has(job.job_id)) {
          this._seenDone.set(job.job_id, isTerminalJob(job));
        }
      }
      this._listed = configuration;
      this._rename = undefined;
      return;
    }
    if (this._listed !== configuration) return;
    this._rename ??= this._finishedRename(configuration);
    // Moving detaches the editor, which breaks a dialog open inside it.
    if (!this._rename || this._opts.busy() || hasOpenDialog()) return;
    const name = this._rename.new_name;
    if (!this._isListed(`${name}.yaml`)) return;
    // The leave guard re-renders the page: don't start the move again.
    this._listed = null;
    this._moving = this._follow(name);
  }

  private _isListed(configuration: string): boolean {
    return this._opts.devices().some((d) => d.configuration === configuration);
  }

  private _finishedRename(configuration: string): FirmwareJob | undefined {
    const [last] = [...this._opts.jobs().values()]
      .filter((job) => job.configuration === configuration)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    // A job after the rename means that another device uses the name now.
    const renamed =
      last?.job_type === JobType.RENAME && last.status === JobStatus.COMPLETED;
    return renamed && !this._seenDone.get(last.job_id) ? last : undefined;
  }

  private async _follow(name: string): Promise<void> {
    const url = deviceEditorUrl(`${name}.yaml`) + window.location.search;
    if (!(await navigate(url, { replace: true }))) return;
    notifyInfo(this._opts.localize()("dashboard.action_friendly_name_success", { name }));
    // The router's render gives the page its new configuration.
    await new Promise((resolve) => setTimeout(resolve));
  }
}
