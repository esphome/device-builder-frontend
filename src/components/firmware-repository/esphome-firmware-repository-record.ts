import "@home-assistant/webawesome/dist/components/button/button.js";
import "@home-assistant/webawesome/dist/components/button-group/button-group.js";
import "@home-assistant/webawesome/dist/components/dropdown/dropdown.js";
import "@home-assistant/webawesome/dist/components/dropdown-item/dropdown-item.js";
import "@home-assistant/webawesome/dist/components/icon/icon.js";
import {
  mdiCheckCircleOutline,
  mdiContentCopy,
  mdiDelete,
  mdiDotsVertical,
  mdiDownload,
  mdiOpenInNew,
} from "@mdi/js";
import { html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type {
  FirmwareRepositoryArtifactType,
  FirmwareRepositoryFile,
  FirmwareRepositoryRecord,
} from "../../api/types/firmware-repository.js";
import type { LocalizeFunc } from "../../common/localize.js";
import { espHomeStyles } from "../../styles/shared.js";
import { fireEvent } from "../../util/fire-event.js";
import { registerMdiIcons } from "../../util/register-icons.js";
import { safeWebUiUrl } from "../../util/web-ui-url.js";
import { firmwareRepositoryDialogStyles } from "./styles.js";

registerMdiIcons({
  "check-circle-outline": mdiCheckCircleOutline,
  "content-copy": mdiContentCopy,
  delete: mdiDelete,
  "dots-vertical": mdiDotsVertical,
  download: mdiDownload,
  "open-in-new": mdiOpenInNew,
});

export interface RepositoryDownloadDetail {
  file: FirmwareRepositoryFile;
  type?: FirmwareRepositoryArtifactType;
}

@customElement("esphome-firmware-repository-record")
export class ESPHomeFirmwareRepositoryRecord extends LitElement {
  @property({ attribute: false }) record!: FirmwareRepositoryRecord;
  @property({ attribute: false }) localize: LocalizeFunc = (key) => key;
  @property({ type: Boolean }) busy = false;

  static styles = [espHomeStyles, firmwareRepositoryDialogStyles];

  protected render() {
    return html`<article class="record">
      <div class="record-content">
        ${this._renderHeading()} ${this._renderMetadata()} ${this._renderDownloads()}
      </div>
    </article>`;
  }

  private _hasSpecificArtifacts(): boolean {
    const record = this.record;
    return (
      record.ota_bin !== undefined ||
      record.ota_md5 !== undefined ||
      record.factory_bin !== undefined ||
      record.factory_md5 !== undefined
    );
  }

  private _renderHeading() {
    const record = this.record;
    const releaseUrl = safeWebUiUrl(record.release_url ?? "");
    const artifactTypes: Array<FirmwareRepositoryArtifactType | "legacy"> = [];
    if (record.ota_bin || record.ota_md5) artifactTypes.push("ota");
    if (record.factory_bin || record.factory_md5) artifactTypes.push("factory");
    if (!this._hasSpecificArtifacts() && (record.bin || record.md5))
      artifactTypes.push("legacy");
    return html`<div class="record-heading">
      <h3>${record.version}</h3>
      ${
        record.esphome_version && record.esphome_version !== record.version
          ? html`<span class="esphome-version"
              >${this.localize("firmware_repository.esphome_version", { version: record.esphome_version })}</span
            >`
          : nothing
      }
      ${artifactTypes.map((type) => html`<span class="artifact-type artifact-type--${type}">${this.localize(`firmware_repository.artifact_${type}`)}</span>`)}
      <span class="status status--${record.status}"
        >${this.localize(`firmware_repository.status_${record.status}`)}</span
      >
      <wa-dropdown
        class="version-actions"
        placement="bottom-end"
        @wa-select=${this._onVersionSelect}
      >
        <wa-button
          slot="trigger"
          class="version-menu-btn"
          appearance="outlined"
          .disabled=${this.busy}
          title=${this.localize("firmware_repository.version_actions", { version: record.version })}
          aria-label=${this.localize("firmware_repository.version_actions", { version: record.version })}
        >
          <wa-icon library="mdi" name="dots-vertical"></wa-icon>
        </wa-button>
        ${
          record.status !== "published"
            ? html`<wa-dropdown-item value="publish" ?disabled=${this.busy}>
                <wa-icon slot="icon" library="mdi" name="check-circle-outline"></wa-icon
                >${this.localize("firmware_repository.publish")}
              </wa-dropdown-item>`
            : nothing
        }
        ${
          releaseUrl
            ? html`<wa-dropdown-item value="release-notes" ?disabled=${this.busy}>
                <wa-icon slot="icon" library="mdi" name="open-in-new"></wa-icon
                >${this.localize("layout.release_notes")}
              </wa-dropdown-item>`
            : nothing
        }
        <wa-dropdown-item class="menu-item--danger" value="delete" ?disabled=${this.busy}>
          <wa-icon slot="icon" library="mdi" name="delete"></wa-icon
          >${this.localize("firmware_repository.delete")}
        </wa-dropdown-item>
      </wa-dropdown>
    </div>`;
  }

  private _renderMetadata() {
    const record = this.record;
    return record.summary
      ? html`<details class="record-details">
          <summary>${this.localize("firmware_repository.summary_label")}</summary>
          <p class="record-summary">${record.summary}</p>
        </details>`
      : nothing;
  }

  private _renderDownloads() {
    const record = this.record;
    return html`<div class="artifact-download-row">
      <button
        type="button"
        class="action-btn compact-download-btn"
        title=${this.localize("firmware_repository.download_yaml")}
        aria-label=${this.localize("firmware_repository.download_yaml")}
        ?disabled=${this.busy}
        @click=${() => this._download("yaml")}
      >
        <wa-icon library="mdi" name="download"></wa-icon
        >${this.localize("firmware_repository.download_yaml")}
      </button>
      ${
        this._hasSpecificArtifacts()
          ? html`${this._renderArtifactActions("ota", record.ota_bin, record.ota_md5)}${this._renderArtifactActions("factory", record.factory_bin, record.factory_md5)}`
          : this._renderArtifactActions(undefined, record.bin, record.md5)
      }
    </div>`;
  }

  private _renderArtifactActions(
    type: FirmwareRepositoryArtifactType | undefined,
    binary: string | null | undefined,
    md5: string | null | undefined
  ) {
    if (!binary && !md5) return nothing;
    const label = this.localize(
      type
        ? `firmware_repository.artifact_${type}`
        : "firmware_repository.artifact_legacy"
    );
    const downloadKey = type
      ? `firmware_repository.download_${type}`
      : "firmware_repository.download_bin";
    return html`<wa-button-group class="artifact-split-btn" .label=${label}>
      ${
        binary
          ? html`<wa-button
              type="button"
              class="artifact-download-main"
              size="small"
              appearance="outlined"
              title=${this.localize(downloadKey)}
              .disabled=${this.busy}
              @click=${() => this._download("bin", type)}
            >
              <wa-icon slot="start" library="mdi" name="download"></wa-icon
              >${this.localize(downloadKey)}
            </wa-button>`
          : nothing
      }
      ${
        md5
          ? html`<wa-dropdown
              class="artifact-dropdown"
              placement="bottom-end"
              @wa-select=${(event: CustomEvent<{ item: Element }>) => this._onArtifactSelect(event, md5, type)}
            >
              <wa-button
                slot="trigger"
                class="artifact-menu-trigger"
                type="button"
                size="small"
                appearance="outlined"
                with-caret
                aria-label=${this.localize("firmware_repository.artifact_checksum_actions", { artifact: label, version: this.record.version })}
                .disabled=${this.busy}
              ></wa-button>
              <wa-dropdown-item value="copy-md5" size="small" ?disabled=${this.busy}
                ><wa-icon slot="icon" library="mdi" name="content-copy"></wa-icon
                >${this.localize("firmware.copy_md5")}</wa-dropdown-item
              >
              <wa-dropdown-item value="download-md5" size="small" ?disabled=${this.busy}
                ><wa-icon slot="icon" library="mdi" name="download"></wa-icon
                >${this.localize("firmware.download_md5")}</wa-dropdown-item
              >
            </wa-dropdown>`
          : nothing
      }
    </wa-button-group>`;
  }

  private _onVersionSelect = (event: CustomEvent<{ item: Element }>): void => {
    const action = event.detail.item.getAttribute("value");
    if (action === "publish" || action === "delete")
      fireEvent(this, `firmware-${action}`);
    if (action === "release-notes") {
      const releaseUrl = safeWebUiUrl(this.record.release_url ?? "");
      if (releaseUrl) window.open(releaseUrl, "_blank", "noopener,noreferrer");
    }
  };

  private _onArtifactSelect(
    event: CustomEvent<{ item: Element }>,
    md5: string,
    type?: FirmwareRepositoryArtifactType
  ): void {
    const action = event.detail.item.getAttribute("value");
    if (action === "copy-md5") fireEvent(this, "copy-firmware-md5", md5);
    if (action === "download-md5") this._download("md5", type);
  }

  private _download(
    file: FirmwareRepositoryFile,
    type?: FirmwareRepositoryArtifactType
  ): void {
    fireEvent(this, "download-firmware", {
      file,
      type,
    } satisfies RepositoryDownloadDetail);
  }
}
