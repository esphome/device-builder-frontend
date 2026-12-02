import { consume } from "@lit/context";
import {
  mdiArchiveOutline,
  mdiClose,
  mdiHandshake,
  mdiHandshakeOutline,
  mdiHarddisk,
  mdiPalette,
  mdiPaletteOutline,
  mdiSend,
  mdiSendOutline,
  mdiServerNetwork,
  mdiServerNetworkOutline,
  mdiTranslate,
} from "@mdi/js";
import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";

import type { OffloaderAlertSnapshotEntry } from "../api/types/remote-build-events.js";
import type { DiskUsage } from "../api/types/system.js";
import type { LocalizeFunc } from "../common/localize.js";
import {
  buildOffloadAlertsContext,
  diskUsageContext,
  localizeContext,
} from "../context/index.js";
import { primaryDialogHeaderStyles } from "../styles/dialog-header.js";
import { fullscreenMobileDialog } from "../styles/dialog-mobile.js";
import { espHomeStyles } from "../styles/shared.js";
import { isDiskSpaceLow } from "../util/disk-usage.js";
import { registerMdiIcons } from "../util/register-icons.js";
import { closeOpenDialogs } from "./base-dialog.js";
import {
  SETTINGS_DIALOG_BREAKPOINT,
  settingsRowStyles,
  settingsSharedStyles,
} from "./settings-dialog/shared-styles.js";
import { type Section, type SectionDef, SECTIONS } from "./settings-dialog/types.js";

import "@home-assistant/webawesome/dist/components/icon/icon.js";
import "./settings-dialog/appearance-section.js";
import "./settings-dialog/firmware-repository-section.js";
import "./settings-dialog/build-offload-section.js";
import "./settings-dialog/build-server-section.js";
import "./settings-dialog/language-section.js";
import "./settings-dialog/pairing-requests-section.js";
import "./settings-dialog/storage-section.js";

registerMdiIcons({
  "archive-outline": mdiArchiveOutline,
  close: mdiClose,
  handshake: mdiHandshake,
  harddisk: mdiHarddisk,
  "handshake-outline": mdiHandshakeOutline,
  palette: mdiPalette,
  "palette-outline": mdiPaletteOutline,
  send: mdiSend,
  "send-outline": mdiSendOutline,
  "server-network": mdiServerNetwork,
  "server-network-outline": mdiServerNetworkOutline,
  translate: mdiTranslate,
});

@customElement("esphome-settings-dialog")
export class ESPHomeSettingsDialog extends LitElement {
  @consume({ context: localizeContext, subscribe: true })
  @state()
  private _localize: LocalizeFunc = (key) => key;

  /** Offloader-side alerts (pin_mismatch / peer_revoked).
   *  Drives the notification dot on the 'Send builds' nav item
   *  so the operator sees there's an alert to act on without
   *  having to click into the section first. ``null`` until
   *  subscribe_events snapshot lands. The header-actions
   *  component owns the matching dot on the settings gear. */
  @consume({ context: buildOffloadAlertsContext, subscribe: true })
  @state()
  private _offloaderAlerts: Map<string, OffloaderAlertSnapshotEntry> | null = null;

  /** Drives the attention dot on the Storage nav item when space runs low. */
  @consume({ context: diskUsageContext, subscribe: true })
  @state()
  private _diskUsage: DiskUsage | null = null;

  @state()
  private _section: Section = "appearance";

  @state()
  private _open = false;

  static styles = [
    espHomeStyles,
    primaryDialogHeaderStyles,
    settingsSharedStyles,
    settingsRowStyles,
    // Full-screen as soon as the nav stacks (700px, not the 600px phone
    // cutoff) so the 600-700 band doesn't float as a half-collapsed centered
    // box; the layout fills the sheet (see shared-styles).
    fullscreenMobileDialog("esphome-base-dialog", SETTINGS_DIALOG_BREAKPOINT),
  ];

  open(section: Section = "appearance") {
    // Opening from inside another modal (a terminal's offload link, the
    // firmware-tasks list): dismiss open siblings or this one can paint
    // underneath them.
    closeOpenDialogs(this);
    this._section = section;
    this._open = true;
  }

  close() {
    this._open = false;
  }

  protected render() {
    const current = SECTIONS.find((s) => s.id === this._section) ?? SECTIONS[0];
    return html`
      <esphome-base-dialog
        ?open=${this._open}
        .label="${this._localize("settings.title")} - ${this._localize(current.labelKey)}"
        @request-close=${this._onRequestClose}
        @after-hide=${this._onAfterHide}
      >
        <div class="layout">
          <aside class="sidebar">
            <nav class="nav">${this._renderNav()}</nav>
          </aside>
          <main class="content">
            <div class="content-body">
              ${this._open ? this._renderSection() : nothing}
            </div>
          </main>
        </div>
      </esphome-base-dialog>
    `;
  }

  private _renderNav() {
    // Pre-compute whether to render the alert dot on the
    // 'Send builds' (build_offload) entry. The dot's meaning is
    // 'something in this section needs your attention' -- driven
    // by the offloader-side alerts dict (pin_mismatch /
    // peer_revoked) -- and on 'Storage' when free disk space is
    // low. The sectionAlerted switch lets future sections (e.g.
    // pairing_requests with PENDING rows) attach the same dot
    // without rewriting the render loop.
    const offloadAlerted =
      this._offloaderAlerts !== null && this._offloaderAlerts.size > 0;
    const sectionAlerted = (id: Section): boolean => {
      switch (id) {
        case "build_offload":
          return offloadAlerted;
        case "storage":
          return isDiskSpaceLow(this._diskUsage);
        default:
          return false;
      }
    };
    const renderItem = (s: SectionDef) => {
      // The .nav-item-dot below is aria-hidden because it
      // carries no text content (purely visual chrome).
      // Without a parallel signal in the button's
      // accessible name, screen-reader users wouldn't be
      // told that this section needs attention. Inject
      // 'settings.nav_item_attention_suffix' into the
      // button's aria-label so the SR announcement reads
      // e.g. "Send builds, attention needed".
      const label = this._localize(s.labelKey);
      const ariaLabel = sectionAlerted(s.id)
        ? this._localize("settings.nav_item_attention_aria", { label })
        : label;
      // Swap to the filled MDI variant when this nav item is the
      // active section so the icon matches the bolded label.
      // Icons without an outline/filled pair (e.g. translate)
      // fall back to the same name.
      const isActive = s.id === this._section;
      const iconName = isActive && s.iconActive !== undefined ? s.iconActive : s.icon;
      return html`
        <button
          class="nav-item ${isActive ? "nav-item--active" : ""}"
          @click=${() => this._selectSection(s.id)}
          aria-label=${ariaLabel}
        >
          <wa-icon library="mdi" name=${iconName}></wa-icon>
          <span>${label}</span>
          ${
            sectionAlerted(s.id)
              ? html`<span class="nav-item-dot" aria-hidden="true"></span>`
              : nothing
          }
        </button>
      `;
    };
    return html`${SECTIONS.map(renderItem)}`;
  }

  private _renderSection() {
    switch (this._section) {
      case "appearance":
        return html`<esphome-settings-appearance></esphome-settings-appearance>`;
      case "firmware_repository":
        return html`<esphome-settings-firmware-repository></esphome-settings-firmware-repository>`;
      case "language":
        return html`<esphome-settings-language></esphome-settings-language>`;
      case "storage":
        return html`<esphome-settings-storage></esphome-settings-storage>`;
      case "build_server":
        return html`<esphome-settings-build-server></esphome-settings-build-server>`;
      case "pairing_requests":
        return html`<esphome-settings-pairing-requests></esphome-settings-pairing-requests>`;
      case "build_offload":
        return html`<esphome-settings-build-offload></esphome-settings-build-offload>`;
    }
  }

  private _selectSection(section: Section) {
    this._section = section;
  }

  private _onRequestClose = (): void => {
    // Flip the local flag on the initiating click so the 1Hz
    // pairing tick can't re-assert ?open=true mid-hide animation.
    this._open = false;
  };

  private _onAfterHide = () => {
    this._open = false;
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "esphome-settings-dialog": ESPHomeSettingsDialog;
  }
}
