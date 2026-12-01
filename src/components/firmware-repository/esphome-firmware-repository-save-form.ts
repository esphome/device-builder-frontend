import { html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { LocalizeFunc } from "../../common/localize.js";
import { espHomeStyles } from "../../styles/shared.js";
import { fireEvent } from "../../util/fire-event.js";
import { firmwareRepositoryDialogStyles } from "./styles.js";

@customElement("esphome-firmware-repository-save-form")
export class ESPHomeFirmwareRepositorySaveForm extends LitElement {
  @property({ attribute: false }) localize: LocalizeFunc = (key) => key;
  @property() summary = "";
  @property({ attribute: false }) releaseUrl = "";
  @property({ type: Boolean }) busy = false;
  @property() error = "";

  static styles = [espHomeStyles, firmwareRepositoryDialogStyles];

  protected render() {
    return html`<form class="save-form" @submit=${this._onSubmit}>
      <label class="save-field" for="repository-summary">
        <span>${this.localize("firmware_repository.summary_label")}</span>
        <textarea
          id="repository-summary"
          rows="3"
          required
          .value=${this.summary}
          ?disabled=${this.busy}
          @input=${this._onSummaryInput}
        ></textarea>
      </label>
      <label class="save-field" for="repository-release-url">
        <span>${this.localize("firmware_repository.release_url_label")}</span>
        <input
          id="repository-release-url"
          type="url"
          .value=${this.releaseUrl}
          ?disabled=${this.busy}
          @input=${this._onReleaseUrlInput}
        />
      </label>
      ${this.error ? html`<div class="state state--error" role="alert">${this.error}</div>` : nothing}
      <div class="save-form-actions">
        <button
          type="button"
          class="action-btn"
          ?disabled=${this.busy}
          @click=${this._onCancel}
        >
          ${this.localize("layout.cancel")}
        </button>
        <button type="submit" class="action-btn save-submit-btn" ?disabled=${this.busy}>
          ${this.localize("firmware_repository.save_submit")}
        </button>
      </div>
    </form>`;
  }

  private _onSummaryInput = (event: Event): void => {
    fireEvent(
      this,
      "summary-changed",
      (event.currentTarget as HTMLTextAreaElement).value
    );
  };

  private _onReleaseUrlInput = (event: Event): void => {
    fireEvent(
      this,
      "release-url-changed",
      (event.currentTarget as HTMLInputElement).value
    );
  };

  private _onSubmit = (event: SubmitEvent): void => {
    event.preventDefault();
    fireEvent(this, "save-firmware");
  };

  private _onCancel = (): void => {
    fireEvent(this, "cancel-save");
  };
}
