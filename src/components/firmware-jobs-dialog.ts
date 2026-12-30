import "@home-assistant/webawesome/dist/components/icon/icon.js";
import "@home-assistant/webawesome/dist/components/spinner/spinner.js";
import { consume } from "@lit/context";
import {
  mdiBroom,
  mdiCancel,
  mdiCheckCircle,
  mdiClockOutline,
  mdiClose,
  mdiCloseCircle,
  mdiCogRefresh,
  mdiDeleteSweep,
  mdiHammerWrench,
  mdiMemory,
  mdiPlaylistRemove,
  mdiRenameOutline,
  mdiUpload,
} from "@mdi/js";
import { html, LitElement, nothing } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import memoizeOne from "memoize-one";
import type { ESPHomeAPI } from "../api/index.js";
import type { ConfiguredDevice } from "../api/types/devices.js";
import type { FirmwareJob } from "../api/types/firmware-jobs.js";
import type { PairingSummary, PeerSummary } from "../api/types/remote-build.js";
import type { LocalizeFunc } from "../common/localize.js";
import {
  apiContext,
  buildOffloadPairingsContext,
  buildServerPeersContext,
  devicesContext,
  firmwareJobsContext,
  localizeContext,
  versionContext,
} from "../context/index.js";
import { primaryDialogHeaderStyles } from "../styles/dialog-header.js";
import { espHomeStyles } from "../styles/shared.js";
import { textStyles } from "../styles/text.js";
import { DialogOpenController } from "../util/dialog-open-controller.js";
import { getErrorMessage } from "../util/error-message.js";
import { deviceEditorUrl } from "../util/file-paths.js";
import { fireEvent } from "../util/fire-event.js";
import { cancelFirmwareJob } from "../util/firmware-job-actions.js";
import { firmwareJobDisplayName } from "../util/firmware-job-display.js";
import { navigate } from "../util/navigation.js";
import { LONG_TOAST_DURATION_MS, notifyError, notifySuccess } from "../util/notify.js";
import { NowTickController } from "../util/now-tick-controller.js";
import { pairingDisplayName } from "../util/pairing-display-name.js";
import { postInstallShowLogsHandler } from "../util/post-install-logs.js";
import "./base-dialog.js";
import "./command-dialog.js";
import { registerMdiIcons } from "../util/register-icons.js";
import "./confirm-dialog.js";
import type { ESPHomeCommandDialog } from "./command-dialog.js";
import type { ESPHomeConfirmDialog } from "./confirm-dialog.js";
import type { ESPHomeFirmwareInstallDialog } from "./firmware-install-dialog.js";
import { firmwareJobsDialogStyles } from "./firmware-jobs-dialog/styles.js";
import type { ESPHomeLogsDialog } from "./logs-dialog.js";
import { canResetBuildEnv, resettablePairings } from "./remote-build-hint.js";
import { firmwareJobsListStyles } from "./shared/firmware-jobs-list-styles.js";
import "./firmware-install-dialog.js";
import "./logs-dialog.js";
import { bucketJobs, renderEmpty, renderGroups } from "./shared/firmware-jobs-list.js";

registerMdiIcons({
  broom: mdiBroom,
  cancel: mdiCancel,
  "check-circle": mdiCheckCircle,
  "clock-outline": mdiClockOutline,
  close: mdiClose,
  "close-circle": mdiCloseCircle,
  "cog-refresh": mdiCogRefresh,
  "delete-sweep": mdiDeleteSweep,
  "hammer-wrench": mdiHammerWrench,
  memory: mdiMemory,
  "playlist-remove": mdiPlaylistRemove,
  "rename-outline": mdiRenameOutline,
  upload: mdiUpload,
});

@customElement("esphome-firmware-jobs-dialog")
export class ESPHomeFirmwareJobsDialog extends LitElement {
  @consume({ context: localizeContext, subscribe: true })
  @state()
  _localize: LocalizeFunc = (key) => key;
  @consume({ context: apiContext }) _api!: ESPHomeAPI;
  @consume({ context: firmwareJobsContext, subscribe: true }) @state() _jobs: Map<
    string,
    FirmwareJob
  > = new Map();
  @consume({ context: devicesContext, subscribe: true })
  @state()
  _devices: ConfiguredDevice[] = [];
  @consume({ context: versionContext, subscribe: true })
  @state()
  private _esphomeVersion = "";

  @consume({ context: buildOffloadPairingsContext, subscribe: true })
  @state()
  _pairings: Map<string, PairingSummary> | null = null;
  @consume({ context: buildServerPeersContext, subscribe: true })
  @state()
  _buildServerPeers: PeerSummary[] | null = null;

  private readonly _dialog = new DialogOpenController(this);
  @query("esphome-command-dialog") private _commandDialog!: ESPHomeCommandDialog;
  // Logs dialog for the post-install hand-off when reattaching from this
  // surface. Without one, request-show-logs-after-install would no-op. (#139)
  @query("esphome-logs-dialog") private _logsDialog!: ESPHomeLogsDialog;
  // Download flow for a finished compile reviewed from this list. Mounted
  // on first use, since most sessions never open it from here and it
  // re-renders on every job progress tick once mounted.
  @query("esphome-firmware-install-dialog")
  private _firmwareInstallDialog?: ESPHomeFirmwareInstallDialog;
  @state() private _installDialogMounted = false;
  @query("#reset-local-confirm") private _confirmDialog!: ESPHomeConfirmDialog;
  @query("#reset-peer-confirm") private _resetPeerConfirmDialog!: ESPHomeConfirmDialog;
  @query("#reset-all-peers-confirm")
  private _resetAllConfirmDialog!: ESPHomeConfirmDialog;
  @query("#prune-confirm") private _pruneConfirmDialog!: ESPHomeConfirmDialog;

  // The pairing a pending remote-reset confirm targets; null when the
  // confirm dialog is closed.
  @state() private _pendingResetPeer: { pin_sha256: string; label: string } | null = null;
  @state() private _pendingResetAll: PairingSummary[] = [];

  private _onPostInstallShowLogs = postInstallShowLogsHandler(
    () => this._logsDialog,
    () => this._localize
  );

  // Ticker for live relative-time strings ("started 2m ago"). Open-only.
  private readonly _ticker = new NowTickController(this);

  get _now(): number {
    return this._ticker.now;
  }

  // Rendering every history row is costly and the list is invisible while
  // closed, so it only exists from open() until the hide animation ends.
  @state() private _listMounted = false;

  open() {
    this._listMounted = true;
    this._dialog.open = true;
    this._ticker.start();
  }

  close() {
    this._dialog.open = false;
    this._ticker.stop();
  }

  // Open the Reset Build Environment confirm flow without needing this
  // dialog open. The confirm + command dialogs are siblings of the jobs
  // dialog in this host's shadow DOM, so they work even when it's closed
  // — surfaces like the header kebab can entry-point the same flow.
  openResetBuildEnv() {
    this._confirmDialog.open();
  }

  openPruneBuildEnv() {
    this._pruneConfirmDialog.open();
  }

  // Same entry-point shape for the REMOTE reset, gated on the pairing
  // still being reset-capable (a race with disconnect/unpair no-ops).
  openResetPeerBuildEnv(pin_sha256: string) {
    const pairing = this._pairings?.get(pin_sha256);
    if (pairing === undefined || !canResetBuildEnv(pairing)) return;
    this._pendingResetPeer = {
      pin_sha256,
      label: pairingDisplayName(pairing),
    };
    this._resetPeerConfirmDialog.open();
  }

  // Entry point for resetting every reset-capable build server at once.
  openResetAllPeerBuildEnv() {
    const targets = resettablePairings(this._pairings);
    if (targets.length === 0) return;
    // Snapshot so the confirmed set matches the count the dialog showed.
    this._pendingResetAll = targets;
    this._resetAllConfirmDialog.open();
  }

  private _onRequestDownloadFirmware = async (e: CustomEvent<ConfiguredDevice>) => {
    e.stopPropagation();
    this._installDialogMounted = true;
    await this.updateComplete;
    this._firmwareInstallDialog?.downloadArtifacts(e.detail);
  };

  private _onRequestOpenEditor = (e: CustomEvent<{ configuration: string }>) => {
    e.stopPropagation();
    this.close();
    void navigate(deviceEditorUrl(e.detail.configuration));
  };

  private _onCleanBuild = (e: CustomEvent<ConfiguredDevice>) =>
    this._commandDialog.openForDevice(e.detail, "clean");

  // Step aside for Settings; the event keeps bubbling to the layout listener.
  private _onOpenSettings = () => this.close();

  static styles = [
    espHomeStyles,
    primaryDialogHeaderStyles,
    textStyles,
    firmwareJobsListStyles,
    firmwareJobsDialogStyles,
  ];

  /** Bucket the live jobs Map into sorted / active / terminal lists.
   *  Memoised on the upstream Map reference; the context provider
   *  hands out a new Map identity on every job-lifecycle push, so
   *  the cache invalidates exactly when the lists would change. One
   *  sort + two filter passes per push, not per render. */
  private _bucketJobs = memoizeOne(bucketJobs);

  protected render() {
    const { sorted, active, terminal } = this._bucketJobs(this._jobs);
    const hasJobs = sorted.length > 0;

    return html`
      <esphome-base-dialog
        ?open=${this._dialog.open}
        .label=${this._localize("firmware_jobs.title")}
        @request-close=${this._dialog.onRequestClose}
        @after-hide=${this._onAfterHide}
      >
        <div class="toolbar">
          <button
            class="tool-btn"
            title=${this._localize("firmware_jobs.reset_build_env")}
            @click=${this._onResetClick}
          >
            <wa-icon library="mdi" name="cog-refresh"></wa-icon>
            ${this._localize("firmware_jobs.reset_build_env")}
          </button>
          <span class="spacer"></span>
          ${
            terminal.length > 0
              ? html`
                  <button
                    class="tool-btn tool-btn--ghost"
                    title=${this._localize("firmware_jobs.clear_history")}
                    @click=${this._onClearHistory}
                  >
                    <wa-icon library="mdi" name="delete-sweep"></wa-icon>
                    ${this._localize("firmware_jobs.clear_history")}
                  </button>
                `
              : nothing
          }
        </div>
        ${
          !this._listMounted
            ? nothing
            : hasJobs
              ? renderGroups(this, active, terminal)
              : renderEmpty(this._localize)
        }
      </esphome-base-dialog>
      <esphome-command-dialog
        @open-settings=${this._onOpenSettings}
        @request-open-editor=${this._onRequestOpenEditor}
        @request-show-logs-after-install=${this._onPostInstallShowLogs}
        @request-download-firmware=${this._onRequestDownloadFirmware}
      ></esphome-command-dialog>
      ${
        this._installDialogMounted
          ? html`<esphome-firmware-install-dialog
              @open-settings=${this._onOpenSettings}
              @request-open-editor=${this._onRequestOpenEditor}
              @clean-build=${this._onCleanBuild}
            ></esphome-firmware-install-dialog>`
          : nothing
      }
      <esphome-logs-dialog></esphome-logs-dialog>
      <esphome-confirm-dialog
        id="reset-local-confirm"
        heading=${this._localize("firmware_jobs.reset_confirm_title")}
        confirm-label=${this._localize("firmware_jobs.reset_confirm_button")}
        message=${this._localize("firmware_jobs.reset_confirm_message")}
        @confirm=${this._onResetConfirmed}
      ></esphome-confirm-dialog>
      <esphome-confirm-dialog
        id="reset-peer-confirm"
        heading=${this._localize("firmware_jobs.reset_peer_confirm_title", {
          label: this._pendingResetPeer?.label ?? "",
        })}
        confirm-label=${this._localize("firmware_jobs.reset_peer_confirm_button")}
        message=${this._localize("firmware_jobs.reset_peer_confirm_message", {
          label: this._pendingResetPeer?.label ?? "",
        })}
        @confirm=${this._onResetPeerConfirmed}
      ></esphome-confirm-dialog>
      <esphome-confirm-dialog
        id="reset-all-peers-confirm"
        ?destructive=${true}
        heading=${this._localize("firmware_jobs.reset_all_peers_confirm_title", {
          count: this._pendingResetAll.length,
        })}
        confirm-label=${this._localize("firmware_jobs.reset_all_peers_confirm_button")}
        message=${this._localize("firmware_jobs.reset_all_peers_confirm_message")}
        @confirm=${this._onResetAllPeersConfirmed}
      ></esphome-confirm-dialog>
      <esphome-confirm-dialog
        id="prune-confirm"
        heading=${this._localize("firmware_jobs.prune_confirm_title")}
        confirm-label=${this._localize("firmware_jobs.prune_confirm_button")}
        message=${this._localize("firmware_jobs.prune_confirm_message", {
          version: this._esphomeVersion,
        })}
        @confirm=${this._onPruneConfirmed}
      ></esphome-confirm-dialog>
    `;
  }

  private _onAfterHide = (): void => {
    this._dialog.open = false;
    this._listMounted = false;
    this._ticker.stop();
  };

  _jobDisplayName(job: FirmwareJob): string {
    return firmwareJobDisplayName(job, this._devices, this._localize, this._jobs);
  }

  _openJob(job: FirmwareJob) {
    this._commandDialog.followJob(job, this._jobDisplayName(job));
  }

  _onCancelClick(e: Event, job: FirmwareJob) {
    e.stopPropagation();
    void this._cancel(job);
  }

  private async _cancel(job: FirmwareJob) {
    await cancelFirmwareJob(this._api, this._localize, job.job_id);
  }

  private _onResetClick = () => {
    this._confirmDialog.open();
  };

  private _onResetConfirmed = async () => {
    let job: FirmwareJob;
    try {
      job = await this._api.firmwareResetBuildEnv();
    } catch (err) {
      console.error("Failed to queue reset_build_env job:", err);
      return;
    }
    // Drop the user into the log viewer so they can watch the wipe.
    this._commandDialog.followJob(job, this._jobDisplayName(job));
  };

  private _onPruneConfirmed = async () => {
    let job: FirmwareJob;
    try {
      job = await this._api.firmwarePruneBuildEnv();
    } catch (err) {
      notifyError(
        this._localize("firmware_jobs.prune_failed", { detail: getErrorMessage(err) })
      );
      return;
    }
    this._commandDialog.followJob(job, this._jobDisplayName(job));
  };

  private _onResetPeerConfirmed = async () => {
    // Deliberately not cleared: the closing dialog's heading/message still
    // bind to it, and the next openResetPeerBuildEnv overwrites it anyway.
    const pending = this._pendingResetPeer;
    if (pending === null) return;
    let job: FirmwareJob;
    try {
      job = await this._api.remoteBuildResetPeerBuildEnv({
        pin_sha256: pending.pin_sha256,
      });
    } catch (err) {
      notifyError(
        this._localize("firmware_jobs.reset_peer_failed", {
          label: pending.label,
          detail: getErrorMessage(err),
        })
      );
      return;
    }
    // Same landing as the local reset: watch the server-side wipe live.
    // A busy refusal surfaces in this job's stream (the mirror fails
    // with a retry-when-idle message), not as a command error.
    this._commandDialog.followJob(job, this._jobDisplayName(job));
  };

  private _onResetAllPeersConfirmed = async () => {
    const targets = this._pendingResetAll;
    const results = await Promise.allSettled(
      targets.map((p) =>
        this._api.remoteBuildResetPeerBuildEnv({ pin_sha256: p.pin_sha256 })
      )
    );
    let started = 0;
    results.forEach((result, i) => {
      if (result.status === "fulfilled") {
        started++;
        return;
      }
      notifyError(
        this._localize("firmware_jobs.reset_peer_failed", {
          label: pairingDisplayName(targets[i]),
          detail: getErrorMessage(result.reason),
        }),
        { duration: LONG_TOAST_DURATION_MS }
      );
    });
    if (started === 0) return;
    const failed = started < targets.length;
    notifySuccess(
      this._localize("firmware_jobs.reset_all_peers_started", { count: started }),
      // On a partial failure the jobs list stays closed: the modal would
      // sit above the toaster and hide which servers refused (they have
      // no job row). Offer the list from the toast instead.
      failed
        ? {
            duration: LONG_TOAST_DURATION_MS,
            action: {
              label: this._localize("firmware_jobs.menu_item"),
              onClick: () => this.open(),
            },
          }
        : undefined
    );
    // The wipes run as ordinary jobs; show the list so they can be watched.
    if (!failed) this.open();
  };

  private _onClearHistory = async () => {
    try {
      await this._api.firmwareClear();
    } catch (err) {
      console.error("Failed to clear firmware history:", err);
      return;
    }
    // firmware/clear has no broadcast event — let app-shell prune local context.
    fireEvent(this, "firmware-history-cleared");
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "esphome-firmware-jobs-dialog": ESPHomeFirmwareJobsDialog;
  }
}
