import type { ColumnVisibilityState, SortingState } from "@tanstack/lit-table";
import { html, type TemplateResult } from "lit";
import type {
  AdoptableDevice,
  ConfiguredDevice,
  Label,
} from "../../api/types/devices.js";
import type { ESPHomePageDashboard } from "../../pages/dashboard.js";
import { matchesDeviceSearch } from "../../util/device-filter.js";
import {
  DEVICE_SORT_COLLATOR,
  deviceSortKey,
  sortDevices,
} from "../../util/device-sort.js";
import { hasNoNetwork } from "../../util/device-status.js";
import { showPendingChanges, showUpdateAvailable } from "../../util/device-sync.js";
import { buildWebUiUrl } from "../../util/web-ui-url.js";
import { tourAnchor } from "../guided-tour/tour-anchor.js";
import { getActiveTourConfiguration } from "../guided-tour/tour-session.js";
import { downloadYaml, editDevice, editDeviceSection } from "./actions.js";
import { updateDevice } from "./install.js";
import { renderFacets } from "./render-facets.js";
import {
  renderAddDeviceCard,
  renderDeviceCountRow,
  renderNoResultsExtras,
  renderSearchInput,
  renderViewToggle,
} from "./render-toolbar.js";

function includeTourDevice(
  devices: ConfiguredDevice[],
  allDevices: ConfiguredDevice[]
): ConfiguredDevice[] {
  const configuration = getActiveTourConfiguration();
  if (
    !configuration ||
    devices.some((device) => device.configuration === configuration)
  ) {
    return devices;
  }
  const target = allDevices.find((device) => device.configuration === configuration);
  return target ? sortDevices([...devices, target]) : devices;
}

export function renderDiscoveredSection(
  host: ESPHomePageDashboard
): TemplateResult | string {
  if (host._importableDevices.length === 0) return "";
  // Non-ignored discoveries first, then ignored ones — both
  // alphabetical by friendly name (fallback hostname) within each
  // group. Ignored cards are already dimmed via [data-ignored];
  // pushing them to the bottom keeps active discoveries on top.
  const visible = [...host._visibleImportableDevices].sort((a, b) => {
    if (a.ignored !== b.ignored) return a.ignored ? 1 : -1;
    return DEVICE_SORT_COLLATOR.compare(deviceSortKey(a), deviceSortKey(b));
  });
  // Nothing to announce when every importable is ignored and the
  // user has opted to hide them — the header kebab's "Show ignored
  // discoveries" entry is the path back, not a "Discovered 0
  // devices" stub.
  if (visible.length === 0) return "";
  const ignoredCount = host._importableDevices.filter((d) => d.ignored).length;
  const expanded = host._showDiscovered;
  return html`
    <section class="discovered-section">
      <header class="discovered-section-header">
        <wa-icon library="mdi" name="clipboard-text-search-outline"></wa-icon>
        <span class="discovered-section-count"
          >${host._localize("dashboard.discovered_count", {
            count: visible.length,
          })}</span
        >
        <button
          class="discovered-section-toggle"
          type="button"
          aria-expanded=${expanded}
          aria-controls="discovered-grid"
          @click=${() => {
            host._showDiscovered = !host._showDiscovered;
          }}
        >
          ${host._localize(expanded ? "dashboard.hide" : "dashboard.show")}
        </button>
        ${
          ignoredCount > 0
            ? html`<button
                class="discovered-section-toggle discovered-section-toggle--ignored"
                type="button"
                aria-pressed=${host._showIgnored}
                @click=${host._toggleShowIgnored}
              >
                ${
                  host._showIgnored
                    ? host._localize("dashboard.hide_ignored")
                    : host._localize("dashboard.show_ignored", {
                        count: ignoredCount,
                      })
                }
              </button>`
            : ""
        }
      </header>
      <div id="discovered-grid" class="discovered-section-grid" ?hidden=${!expanded}>
        ${visible.map(
          (device: AdoptableDevice) => html`
            <esphome-discovered-device-card
              compact
              .device=${device}
              @adopt=${() => host._adoptDialog.open(device)}
              @toggle-ignore=${() => host._toggleIgnore(device)}
            ></esphome-discovered-device-card>
          `
        )}
      </div>
    </section>
  `;
}

export function renderCardGrid(
  host: ESPHomePageDashboard,
  filtered: ConfiguredDevice[]
): TemplateResult {
  const tourConfiguration = getActiveTourConfiguration();
  const visibleDevices = includeTourDevice(filtered, host._devices);
  return html`
    <div class="devices-grid devices-grid--configured">
      ${host._devices.length === 0 ? renderAddDeviceCard(host) : ""}
      ${visibleDevices.map((device) => {
        const webUrl = buildWebUiUrl(device);
        const rt = device.runtime_state;
        return html`
          <esphome-device-card
            ${tourAnchor(
              device.configuration === tourConfiguration ? "tour-device" : undefined
            )}
            data-configuration=${device.configuration}
            .name=${device.friendly_name || device.name}
            .configuration=${device.configuration}
            .comment=${device.comment ?? ""}
            .state=${rt.state}
            .labelIds=${device.labels ?? []}
            ?has-pending-changes=${device.has_pending_changes === true}
            ?show-modified=${showPendingChanges(device)}
            ?show-update=${showUpdateAvailable(device)}
            ?migration-available=${device.migration_available === true}
            .installedVersion=${rt.deployed_version}
            .availableVersion=${device.current_version}
            ?api-enabled=${device.api_enabled === true}
            ?name-add-mac-suffix=${device.name_add_mac_suffix === true}
            ?no-network=${hasNoNetwork(device.loaded_integrations)}
            ?api-encrypted=${device.api_encrypted === true}
            .apiEncryptionActive=${rt.api_encryption_active}
            .offlineSince=${rt.offline_since ?? null}
            ?queued-update=${rt.queued_update}
            ?busy=${host._activeJobs.has(device.configuration)}
            .activeJob=${host._activeJobs.get(device.configuration) ?? null}
            ?highlight=${host._recentlyAdopted === device.configuration}
            .recentJob=${host._recentJobs.get(device.configuration) ?? null}
            .webUrl=${webUrl}
            ?select-mode=${host._selectMode}
            ?selected=${host._selectedDevices.has(device.configuration)}
            @edit-device=${() => editDevice(device)}
            @open-config-migration=${() => editDevice(device, { reveal: true })}
            @open-encryption-settings=${() => editDeviceSection(device, "api", { reveal: true })}
            @install-device=${() => host._openInstallMethod(device)}
            @update-device=${() => updateDevice(host, device)}
            @open-logs=${() => host._openLogs(device)}
            @show-progress=${() => host._showJobProgress(device)}
            @card-click=${() => host._toggleDrawerForDevice(device)}
            @card-context-menu=${(e: CustomEvent) => {
              host._cardContextDevice = device;
              host._cardContextPosition = e.detail;
            }}
            @toggle-select=${() => host._toggleDevice(device.configuration)}
          ></esphome-device-card>
        `;
      })}
    </div>
    ${renderCardContextMenu(host)}
  `;
}

export function renderTable(host: ESPHomePageDashboard): TemplateResult {
  // Sorted input so the no-column-sort default matches the card grid's
  // collator order instead of the backend's path order (#1917); an active
  // column sort still re-sorts on top.
  const facetFiltered = host._applyFacetFilters(host._sortedDevices);
  const filteredDevices = includeTourDevice(facetFiltered, host._sortedDevices);
  // The table applies the text search itself (device-table.ts
  // _globalFilterFn), so the count row has to re-run the same predicate
  // over the facet list or it only reflects the facets (device-builder#2627).
  const q = host._search.trim().toLowerCase();
  const matchCount = q
    ? facetFiltered.filter((d) => matchesDeviceSearch(d, q, true)).length
    : facetFiltered.length;
  return html`
    <esphome-device-table
      .devices=${filteredDevices}
      .search=${host._search}
      .activeJobs=${host._activeJobs}
      .recentJobs=${host._recentJobs}
      .initialPageSize=${host._tablePageSize}
      .initialSorting=${host._tableSorting}
      .initialColumnVisibility=${host._tableColumnVisibility}
      ?select-mode=${host._selectMode}
      ?has-discovered=${host._visibleImportableDevices.length > 0}
      .selectedDevices=${host._selectedDevices}
      .highlightConfiguration=${host._recentlyAdopted}
      @table-sort-change=${(e: CustomEvent<SortingState>) => host._saveTablePreference(e)}
      @table-visibility-change=${(e: CustomEvent<ColumnVisibilityState>) =>
        host._saveTablePreference(e)}
      @table-page-size-change=${(e: CustomEvent<number>) => host._saveTablePreference(e)}
      @row-click=${(e: CustomEvent<ConfiguredDevice>) =>
        host._toggleDrawerForDevice(e.detail)}
      @show-progress=${(e: CustomEvent<ConfiguredDevice>) =>
        host._showJobProgress(e.detail)}
      @toggle-select=${(e: CustomEvent<string>) => host._toggleDevice(e.detail)}
      @select-all=${(e: CustomEvent<string[]>) => host._addToSelection(e.detail)}
      @deselect-all=${(e: CustomEvent<string[]>) => host._removeFromSelection(e.detail)}
      @edit-device=${(e: CustomEvent<ConfiguredDevice>) => editDevice(e.detail)}
      @open-config-migration=${(e: CustomEvent<ConfiguredDevice>) =>
        editDevice(e.detail, { reveal: true })}
      @open-encryption-settings=${(e: CustomEvent<ConfiguredDevice>) =>
        editDeviceSection(e.detail, "api", { reveal: true })}
      @update-device=${(e: CustomEvent<ConfiguredDevice>) => updateDevice(host, e.detail)}
      @open-logs=${(e: CustomEvent<ConfiguredDevice>) => host._openLogs(e.detail)}
      @validate-device=${(e: CustomEvent<ConfiguredDevice>) =>
        host._openCommand(e.detail, "validate")}
      @install-device=${(e: CustomEvent<ConfiguredDevice>) =>
        host._openInstallMethod(e.detail)}
      @show-encryption-key=${(e: CustomEvent<ConfiguredDevice>) => host._showEncryptionKey(e.detail)}
      @download-yaml=${(e: CustomEvent<ConfiguredDevice>) =>
        downloadYaml(e.detail, host._api, host._localize)}
      @show-dependencies=${(e: CustomEvent<ConfiguredDevice>) =>
        host._showDependencies(e.detail)}
      @rename-device=${(e: CustomEvent<ConfiguredDevice>) => host._openRename(e.detail)}
      @clone-device=${(e: CustomEvent<ConfiguredDevice>) => host._openClone(e.detail)}
      @clean-build=${(e: CustomEvent<ConfiguredDevice>) =>
        host._openCommand(e.detail, "clean")}
      @download=${(e: CustomEvent<ConfiguredDevice>) => host._downloadFirmware(e.detail)}
      @save-firmware-repository=${(e: CustomEvent<ConfiguredDevice>) =>
        host._saveFirmwareRepository(e.detail)}
      @open-firmware-repository=${host._openFirmwareRepository}
      @clear-queued-update=${(e: CustomEvent<ConfiguredDevice>) =>
        host._confirmClearQueuedUpdate(e.detail)}
      @archive-device=${(e: CustomEvent<ConfiguredDevice>) =>
        host._confirmArchive(e.detail)}
      @delete-device=${(e: CustomEvent<ConfiguredDevice>) =>
        host._confirmDeleteSingle(e.detail)}
      @enter-select-mode=${(e: CustomEvent<string>) => host._onEnterSelectMode(e.detail)}
    >
      <div slot="toolbar" class="toolbar-stack">
        <div class="toolbar-row">
          ${renderSearchInput(host)} ${renderViewToggle(host)} ${renderFacets(host)}
        </div>
      </div>
      <div slot="below-controls" class="table-device-count-row">
        ${renderDeviceCountRow(host, matchCount, host._devices.length)}
      </div>
      <button
        ${tourAnchor("create-device-fab")}
        slot="actions"
        class="table-create-btn"
        @click=${() => host._createDialog.open()}
      >
        <wa-icon library="mdi" name="plus"></wa-icon>
        <span class="label truncate">${host._localize("dashboard.create_device")}</span>
      </button>
      <div slot="no-results-extra" class="yaml-preview-banner">
        ${renderNoResultsExtras(host)}
      </div>
    </esphome-device-table>
  `;
}

export function renderDrawer(host: ESPHomePageDashboard): TemplateResult {
  return html`
    <esphome-device-drawer
      ?open=${host._drawerOpen}
      .device=${host._drawerDevice}
      ?busy=${
        host._drawerDevice
          ? host._activeJobs.has(host._drawerDevice.configuration)
          : false
      }
      @drawer-close=${() => {
        host._drawerOpen = false;
      }}
      @open-troubleshoot=${() => {
        host._drawerOpen = false;
      }}
      @edit-device=${(e: CustomEvent) => {
        host._drawerOpen = false;
        editDevice(e.detail);
      }}
      @open-config-migration=${(e: CustomEvent<ConfiguredDevice>) => {
        host._drawerOpen = false;
        editDevice(e.detail, { reveal: true });
      }}
      @open-encryption-settings=${(e: CustomEvent<ConfiguredDevice>) => {
        host._drawerOpen = false;
        editDeviceSection(e.detail, "api", { reveal: true });
      }}
      @update-device=${(e: CustomEvent<ConfiguredDevice>) => {
        host._drawerOpen = false;
        updateDevice(host, e.detail);
      }}
      @install-device=${(e: CustomEvent<ConfiguredDevice>) => {
        host._drawerOpen = false;
        host._openInstallMethod(e.detail);
      }}
      @show-progress=${(e: CustomEvent<ConfiguredDevice>) => {
        host._drawerOpen = false;
        host._showJobProgress(e.detail);
      }}
      @open-logs=${(e: CustomEvent) => {
        host._drawerOpen = false;
        void host._openLogs(e.detail);
      }}
      @clean-build=${(e: CustomEvent<ConfiguredDevice>) => {
        host._drawerOpen = false;
        host._openCommand(e.detail, "clean");
      }}
      @request-delete-label=${(e: CustomEvent<Label>) => {
        host._openConfirm({ kind: "delete-label", label: e.detail });
      }}
    ></esphome-device-drawer>
  `;
}

export function renderCardContextMenu(host: ESPHomePageDashboard): TemplateResult {
  return html`
    <esphome-table-row-menu
      .device=${host._cardContextDevice}
      .position=${host._cardContextPosition}
      card-mode
      ?busy=${
        host._cardContextDevice
          ? host._activeJobs.has(host._cardContextDevice.configuration)
          : false
      }
      @menu-close=${() => {
        host._cardContextDevice = null;
        host._cardContextPosition = null;
      }}
      @edit-device=${(e: CustomEvent<ConfiguredDevice>) => editDevice(e.detail)}
      @update-device=${(e: CustomEvent<ConfiguredDevice>) => updateDevice(host, e.detail)}
      @open-logs=${(e: CustomEvent<ConfiguredDevice>) => host._openLogs(e.detail)}
      @validate-device=${(e: CustomEvent<ConfiguredDevice>) =>
        host._openCommand(e.detail, "validate")}
      @install-device=${(e: CustomEvent<ConfiguredDevice>) =>
        host._openInstallMethod(e.detail)}
      @show-progress=${(e: CustomEvent<ConfiguredDevice>) =>
        host._showJobProgress(e.detail)}
      @show-encryption-key=${(e: CustomEvent<ConfiguredDevice>) => host._showEncryptionKey(e.detail)}
      @download-yaml=${(e: CustomEvent<ConfiguredDevice>) =>
        downloadYaml(e.detail, host._api, host._localize)}
      @show-dependencies=${(e: CustomEvent<ConfiguredDevice>) =>
        host._showDependencies(e.detail)}
      @rename-device=${(e: CustomEvent<ConfiguredDevice>) => host._openRename(e.detail)}
      @clone-device=${(e: CustomEvent<ConfiguredDevice>) => host._openClone(e.detail)}
      @clean-build=${(e: CustomEvent<ConfiguredDevice>) =>
        host._openCommand(e.detail, "clean")}
      @download=${(e: CustomEvent<ConfiguredDevice>) => host._downloadFirmware(e.detail)}
      @save-firmware-repository=${(e: CustomEvent<ConfiguredDevice>) =>
        host._saveFirmwareRepository(e.detail)}
      @open-firmware-repository=${host._openFirmwareRepository}
      @clear-queued-update=${(e: CustomEvent<ConfiguredDevice>) =>
        host._confirmClearQueuedUpdate(e.detail)}
      @archive-device=${(e: CustomEvent<ConfiguredDevice>) =>
        host._confirmArchive(e.detail)}
      @delete-device=${(e: CustomEvent<ConfiguredDevice>) =>
        host._confirmDeleteSingle(e.detail)}
      @enter-select=${(e: CustomEvent<ConfiguredDevice>) =>
        host._onEnterSelectMode(e.detail.configuration)}
    ></esphome-table-row-menu>
  `;
}
