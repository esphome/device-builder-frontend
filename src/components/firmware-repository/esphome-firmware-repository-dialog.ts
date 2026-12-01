import "@home-assistant/webawesome/dist/components/icon/icon.js";
import "@home-assistant/webawesome/dist/components/spinner/spinner.js";
import { consume } from "@lit/context";
import { html, LitElement } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { apiErrorDetails, ClientValidationError } from "../../api/api-error.js";
import type { ESPHomeAPI } from "../../api/index.js";
import type {
  FirmwareRepositoryArtifactType,
  FirmwareRepositoryFile,
} from "../../api/types/firmware-repository.js";
import type { FirmwareRepositoryRecord } from "../../api/types/firmware-repository.js";
import type { FirmwareRepositorySaveMetadata } from "../../api/types/firmware-repository.js";
import type { LocalizeFunc } from "../../common/localize.js";
import { apiContext, localizeContext } from "../../context/index.js";
import { primaryDialogHeaderStyles } from "../../styles/dialog-header.js";
import { espHomeStyles } from "../../styles/shared.js";
import { textStyles } from "../../styles/text.js";
import { copyToClipboard } from "../../util/copy-to-clipboard.js";
import { DialogOpenController } from "../../util/dialog-open-controller.js";
import { configurationStem } from "../../util/download-text.js";
import { downloadBlob } from "../../util/download-text.js";
import { notifyError, notifySuccess } from "../../util/notify.js";
import { basename } from "../../util/yaml-validation-summary.js";
import type { ESPHomeConfirmDialog } from "../confirm-dialog.js";
import type { RepositoryDownloadDetail } from "./esphome-firmware-repository-record.js";
import {
  compareFirmwareRecordsLatestFirst,
  firmwareDisplayName,
} from "./record-utils.js";
import { firmwareRepositoryDialogStyles } from "./styles.js";

import "../base-dialog.js";
import "../confirm-dialog.js";
import "./esphome-firmware-repository-record.js";
import "./esphome-firmware-repository-save-form.js";

@customElement("esphome-firmware-repository-dialog")
export class ESPHomeFirmwareRepositoryDialog extends LitElement {
  @consume({ context: localizeContext, subscribe: true })
  @state()
  private _localize: LocalizeFunc = (key) => key;

  @consume({ context: apiContext })
  private _api!: ESPHomeAPI;

  @state()
  private _records: FirmwareRepositoryRecord[] = [];

  @state()
  private _device = "";

  @state()
  private _displayNameFallback = "";

  @state()
  private _saveMode = false;

  @state()
  private _saveConfiguration = "";

  @state()
  private _summary = "";

  @state()
  private _releaseUrl = "";

  @state()
  private _loading = false;

  @state()
  private _busy = false;

  @state()
  private _error = "";

  @state()
  private _pendingDelete: FirmwareRepositoryRecord | null = null;

  @query("#delete-confirm")
  private _deleteConfirm!: ESPHomeConfirmDialog;

  private readonly _dialog = new DialogOpenController(this);

  static styles = [
    espHomeStyles,
    primaryDialogHeaderStyles,
    textStyles,
    firmwareRepositoryDialogStyles,
  ];

  open(configuration: string, displayName?: string): void {
    this._saveMode = false;
    this._device = configurationStem(basename(configuration), configuration);
    this._displayNameFallback = displayName || this._device;
    this._records = [];
    this._error = "";
    this._dialog.open = true;
    void this._load();
  }

  openSave(configuration: string, displayName?: string): void {
    this._saveMode = true;
    this._saveConfiguration = configuration;
    this._device = configurationStem(basename(configuration), configuration);
    this._displayNameFallback = displayName || this._device;
    this._summary = "";
    this._releaseUrl = "";
    this._records = [];
    this._error = "";
    this._dialog.open = true;
  }

  protected render() {
    const currentRecord = this._records.find((record) => record.device === this._device);
    const displayName = currentRecord
      ? firmwareDisplayName(currentRecord, this._displayNameFallback)
      : this._displayNameFallback || this._device;
    return html`
      <esphome-base-dialog
        ?open=${this._dialog.open}
        ?busy=${this._busy}
        .label=${
          this._saveMode
            ? this._localize("firmware_repository.save_dialog_title")
            : this._localize("firmware_repository.dialog_title", {
                device: displayName,
              })
        }
        @request-close=${this._dialog.onRequestClose}
        @after-hide=${this._dialog.onAfterHide}
      >
        <div class="repository-content">${this._renderBody()}</div>
      </esphome-base-dialog>
      <esphome-confirm-dialog
        id="delete-confirm"
        .heading=${this._localize("firmware_repository.delete_confirm_title", {
          device: this._pendingDelete
            ? firmwareDisplayName(this._pendingDelete, this._displayNameFallback)
            : "",
          version: this._pendingDelete?.version ?? "",
        })}
        .message=${this._localize("firmware_repository.delete_confirm_message")}
        .confirmLabel=${this._localize("firmware_repository.delete_confirm_action")}
        ?destructive=${true}
        @confirm=${this._onDeleteConfirmed}
      ></esphome-confirm-dialog>
    `;
  }

  private _renderBody() {
    if (this._saveMode) {
      return html`<esphome-firmware-repository-save-form
        .localize=${this._localize}
        .summary=${this._summary}
        .releaseUrl=${this._releaseUrl}
        .busy=${this._busy}
        .error=${this._error}
        @summary-changed=${(event: CustomEvent<string>) => {
          this._summary = event.detail;
        }}
        @release-url-changed=${(event: CustomEvent<string>) => {
          this._releaseUrl = event.detail;
        }}
        @save-firmware=${this._saveFirmware}
        @cancel-save=${this._cancelSave}
      ></esphome-firmware-repository-save-form>`;
    }
    if (this._loading) {
      return html`<div class="state" role="status">
        <wa-spinner></wa-spinner>${this._localize("firmware_repository.loading")}
      </div>`;
    }
    if (this._error) {
      return html`<div class="state state--error" role="alert">
        ${this._error}
        <button class="refresh-btn" @click=${this._load}>
          ${this._localize("firmware_repository.retry")}
        </button>
      </div>`;
    }
    if (this._records.length === 0) {
      return html`<div class="state" role="status">
        ${this._localize("firmware_repository.empty_device", {
          device: this._displayNameFallback || this._device,
        })}
      </div>`;
    }
    return html`<div
      class="record-list ${this._records.length === 1 ? "record-list--single" : ""}"
      role="list"
    >
      ${this._records.map(
        (record) =>
          html`<esphome-firmware-repository-record
            role="listitem"
            .record=${record}
            .localize=${this._localize}
            .busy=${this._busy}
            @firmware-publish=${() => this._publish(record)}
            @firmware-delete=${() => this._requestDelete(record)}
            @copy-firmware-md5=${(event: CustomEvent<string>) => this._copyMd5(event.detail)}
            @download-firmware=${(event: CustomEvent<RepositoryDownloadDetail>) =>
              this._downloadFile(record, event.detail.file, event.detail.type)}
          ></esphome-firmware-repository-record>`
      )}
    </div>`;
  }

  private _cancelSave = (): void => {
    this._dialog.requestClose();
  };

  private _saveFirmware = async (): Promise<void> => {
    if (this._busy) return;
    this._error = "";

    const summary = this._summary.trim();
    if (!summary) {
      this._error = this._localize("firmware_repository.summary_required");
      return;
    }

    const releaseUrl = this._releaseUrl.trim();
    const metadata: FirmwareRepositorySaveMetadata = { summary };
    if (releaseUrl) metadata.release_url = releaseUrl;

    this._busy = true;
    try {
      const record = await this._api.firmwareRepositorySave(
        this._saveConfiguration,
        metadata
      );
      const displayName = firmwareDisplayName(record, this._displayNameFallback);
      notifySuccess(
        this._localize("firmware_repository.save_success", {
          device: displayName,
          version: record.version,
        })
      );
      this._saveMode = false;
      this._device = record.device;
      this._displayNameFallback = displayName;
      await this._load();
    } catch (error) {
      this._error =
        error instanceof ClientValidationError &&
        error.errorCode === "firmware_repository_summary_required"
          ? this._localize("firmware_repository.summary_required")
          : apiErrorDetails(error) || this._localize("firmware_repository.save_failed");
    } finally {
      this._busy = false;
    }
  };

  private _copyMd5 = async (md5: string): Promise<void> => {
    const copied = await copyToClipboard(md5);
    if (copied) {
      notifySuccess(this._localize("firmware.md5_copied"));
    } else {
      notifyError(this._localize("firmware.md5_copy_failed"));
    }
  };

  private _load = async (): Promise<void> => {
    if (this._loading) return;
    this._loading = true;
    this._error = "";
    try {
      this._records = (await this._api.firmwareRepositoryList())
        .filter((record) => record.device === this._device)
        .sort(compareFirmwareRecordsLatestFirst);
    } catch (error) {
      this._error =
        apiErrorDetails(error) || this._localize("firmware_repository.load_failed");
    } finally {
      this._loading = false;
    }
  };

  private _publish = async (record: FirmwareRepositoryRecord): Promise<void> => {
    if (this._busy) return;
    this._busy = true;
    try {
      await this._api.firmwareRepositoryPublish(record.device, record.version);
      notifySuccess(
        this._localize("firmware_repository.publish_success", {
          device: firmwareDisplayName(record, this._displayNameFallback),
          version: record.version,
        })
      );
      await this._load();
    } catch (error) {
      notifyError(
        apiErrorDetails(error) || this._localize("firmware_repository.publish_failed")
      );
    } finally {
      this._busy = false;
    }
  };

  private _requestDelete(record: FirmwareRepositoryRecord): void {
    this._pendingDelete = record;
    this._deleteConfirm.open();
  }

  private _downloadFile = async (
    record: FirmwareRepositoryRecord,
    file: FirmwareRepositoryFile,
    type?: FirmwareRepositoryArtifactType
  ): Promise<void> => {
    if (this._busy) return;
    this._busy = true;
    try {
      const { blob, filename } = type
        ? await this._api.firmwareRepositoryDownload(
            record.device,
            record.version,
            file,
            type
          )
        : await this._api.firmwareRepositoryDownload(record.device, record.version, file);
      const mimeType =
        file === "bin"
          ? "application/octet-stream"
          : file === "md5"
            ? "text/plain"
            : "text/yaml";
      downloadBlob(blob, filename, mimeType);
    } catch (error) {
      notifyError(
        apiErrorDetails(error) || this._localize("firmware_repository.download_failed")
      );
    } finally {
      this._busy = false;
    }
  };

  private _onDeleteConfirmed = async (): Promise<void> => {
    const record = this._pendingDelete;
    this._pendingDelete = null;
    if (!record || this._busy) return;
    this._busy = true;
    try {
      await this._api.firmwareRepositoryDelete(record.device, record.version);
      notifySuccess(
        this._localize("firmware_repository.delete_success", {
          device: firmwareDisplayName(record, this._displayNameFallback),
          version: record.version,
        })
      );
      await this._load();
    } catch (error) {
      notifyError(
        apiErrorDetails(error) || this._localize("firmware_repository.delete_failed")
      );
    } finally {
      this._busy = false;
    }
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "esphome-firmware-repository-dialog": ESPHomeFirmwareRepositoryDialog;
  }
}
