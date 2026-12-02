import { describe, expect, it } from "vitest";

import { makeConfiguredDevice } from "../_make-configured-device.js";
import { DeviceState } from "../../src/api/types/devices.js";
import {
  deployedIdentityTrusted,
  showOtaUpdate,
  showPendingChanges,
  showUpdateAvailable,
} from "../../src/util/device-sync.js";

describe("device-sync mDNS gating", () => {
  it("trusts the deployed identity per api_enabled, live source, and identity evidence", () => {
    // Literal truth table (not the production expression) so a gate
    // regression can't hide behind a mirrored oracle. Two trusted
    // shapes only: the backend's first-party evidence flag, or an api
    // device under mdns ownership — a no-api device's mdns ownership
    // is a bare A-record resolve (reachability only) and earns nothing.
    const rows = [
      // [api_enabled, active_source, deployed_identity_live, trusted]
      [true, "mdns", true, true],
      [true, "mdns", false, true],
      [true, "ping", true, true],
      [true, "ping", false, false],
      [true, "mqtt", true, true],
      [true, "mqtt", false, false],
      [true, "unknown", true, true],
      [true, "unknown", false, false],
      [false, "mdns", true, true],
      [false, "mdns", false, false],
      [false, "ping", true, true],
      [false, "ping", false, false],
      [false, "mqtt", true, true],
      [false, "mqtt", false, false],
      [false, "unknown", true, true],
      [false, "unknown", false, false],
    ] as const;
    for (const [api_enabled, active_source, deployed_identity_live, trusted] of rows) {
      expect(
        deployedIdentityTrusted(
          makeConfiguredDevice({
            api_enabled,
            runtime_state: { active_source, deployed_identity_live },
          })
        )
      ).toBe(trusted);
    }
  });

  it("shows an api device's signals off Native-API evidence while mDNS is dark", () => {
    const probed = makeConfiguredDevice({
      api_enabled: true,
      runtime_state: { active_source: "ping", deployed_identity_live: true },
      has_pending_changes: true,
      pending_changes_via_hash: true,
      update_available: true,
    });
    expect(deployedIdentityTrusted(probed)).toBe(true);
    expect(showPendingChanges(probed)).toBe(true);
    expect(showUpdateAvailable(probed)).toBe(true);
  });

  it("hides an api device's hash-driven modified / update signals while mDNS is dark", () => {
    const dark = makeConfiguredDevice({
      api_enabled: true,
      runtime_state: { active_source: "ping", deployed_identity_live: false },
      has_pending_changes: true,
      pending_changes_via_hash: true,
      update_available: true,
    });
    expect(showPendingChanges(dark)).toBe(false);
    expect(showUpdateAvailable(dark)).toBe(false);
  });

  it("keeps an api device's local mtime-driven modified cue while mDNS is dark", () => {
    // pending_changes_via_hash absent / false ⇒ a local YAML edit, trustworthy
    // without mDNS, so the needs-install cue stays. update_available is still
    // mDNS-sourced, so it stays hidden.
    const dark = makeConfiguredDevice({
      api_enabled: true,
      runtime_state: { active_source: "ping", deployed_identity_live: false },
      has_pending_changes: true,
      update_available: true,
    });
    expect(showPendingChanges(dark)).toBe(true);
    expect(showUpdateAvailable(dark)).toBe(false);
  });

  it("shows the modified / update signals once mDNS is the live source", () => {
    const live = makeConfiguredDevice({
      api_enabled: true,
      runtime_state: { active_source: "mdns" },
      has_pending_changes: true,
      update_available: true,
    });
    expect(showPendingChanges(live)).toBe(true);
    expect(showUpdateAvailable(live)).toBe(true);
  });

  it("shows a no-api device's hash-driven modified / update signals without mDNS reachability", () => {
    const mqttOnly = makeConfiguredDevice({
      api_enabled: false,
      runtime_state: { active_source: "mqtt", deployed_identity_live: true },
      has_pending_changes: true,
      pending_changes_via_hash: true,
      update_available: true,
    });
    expect(showPendingChanges(mqttOnly)).toBe(true);
    expect(showUpdateAvailable(mqttOnly)).toBe(true);
  });

  it("hides a no-api device's hash-driven signals when the identity TXT went dark", () => {
    const dark = makeConfiguredDevice({
      api_enabled: false,
      runtime_state: { active_source: "mqtt", deployed_identity_live: false },
      has_pending_changes: true,
      pending_changes_via_hash: true,
      update_available: true,
    });
    expect(showPendingChanges(dark)).toBe(false);
    expect(showUpdateAvailable(dark)).toBe(false);
  });
});

describe("showOtaUpdate", () => {
  it("offers the one-click Update for a newer ESPHome or vouched-for pending changes", () => {
    const trusted = {
      state: DeviceState.ONLINE,
      active_source: "mdns",
      deployed_identity_live: true,
    } as const;
    // mDNS-dark: the identity flag stays up after the device goes offline.
    const offline = {
      state: DeviceState.OFFLINE,
      active_source: "ping",
      deployed_identity_live: true,
    } as const;
    const untrusted = {
      state: DeviceState.ONLINE,
      active_source: "ping",
      deployed_identity_live: false,
    } as const;
    const rows = [
      // [update_available, has_pending_changes, runtime_state, one-click]
      [true, false, trusted, true],
      [true, true, trusted, true],
      [false, true, trusted, true],
      [false, true, untrusted, false],
      [false, true, offline, false],
      [true, false, offline, true],
      [false, false, trusted, false],
      [true, false, untrusted, false],
    ] as const;
    for (const [update_available, has_pending_changes, runtime_state, oneClick] of rows) {
      expect(
        showOtaUpdate(
          makeConfiguredDevice({ update_available, has_pending_changes, runtime_state })
        )
      ).toBe(oneClick);
    }
  });
});
