import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubStorage } from "../_storage.js";
import {
  APIError,
  ClientValidationError,
  CommandTimeoutError,
} from "../../src/api/api-error.js";
import { ESPHomeAPI } from "../../src/api/esphome-api.js";
import {
  fireDocumentEvent,
  fireWindowEvent,
  installMockWebSocket,
  installMockWindow,
  MockWebSocket,
  setDocumentVisibility,
  uninstallMockWebSocket,
} from "./mock-websocket.js";

const serverInfo = {
  server_version: "1.0.0",
  esphome_version: "2025.1.0",
  port: 6052,
  ha_addon: false,
  requires_auth: false,
};

const serverInfoAuthRequired = {
  ...serverInfo,
  requires_auth: true,
};

const stubLocalStorage = (initial?: Record<string, string>) =>
  stubStorage("localStorage", initial);

// Every instance is tracked and disconnected after each test; a leaked
// heartbeat interval otherwise ticks into the gap where the mock
// WebSocket global is already gone.
const liveApis: ESPHomeAPI[] = [];

function makeApi(): ESPHomeAPI {
  const api = new ESPHomeAPI();
  liveApis.push(api);
  return api;
}

afterEach(() => {
  for (const api of liveApis) api.disconnect();
  liveApis.length = 0;
});

async function connect(api: ESPHomeAPI): Promise<MockWebSocket> {
  const pending = api.connect();
  const ws = MockWebSocket.latest();
  ws.open();
  ws.receive(serverInfo);
  await pending;
  return ws;
}

describe("ESPHomeAPI — connection", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("opens a ws:// URL from the page location", async () => {
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfo);
    await pending;
    expect(ws.url).toBe("ws://localhost:8000/ws");
  });

  it("upgrades to wss:// when the page is https", async () => {
    installMockWindow({ protocol: "https:", host: "example.test" });
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfo);
    await pending;
    expect(ws.url).toBe("wss://example.test/ws");
  });

  it("resolves with server info and fires onConnected", async () => {
    const api = makeApi();
    const onConnected = vi.fn();
    api.onConnected = onConnected;
    const ws = await connect(api);
    expect(api.connected).toBe(true);
    expect(api.serverInfo).toEqual(serverInfo);
    expect(onConnected).toHaveBeenCalledWith(serverInfo);
    expect(ws).toBeDefined();
  });

  it("returns the existing server info when already connected", async () => {
    const api = makeApi();
    await connect(api);
    const second = await api.connect();
    expect(second).toEqual(serverInfo);
  });

  it("rejects connect() on transport error", async () => {
    const api = makeApi();
    const pending = api.connect();
    MockWebSocket.latest().triggerError();
    await expect(pending).rejects.toThrow(/WebSocket connection failed/);
  });

  it("does not fire onDisconnected if connect never succeeded", async () => {
    const api = makeApi();
    const onDisconnected = vi.fn();
    api.onDisconnected = onDisconnected;
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.triggerError();
    await expect(pending).rejects.toThrow();
    ws.close();
    expect(onDisconnected).not.toHaveBeenCalled();
  });

  it("fires onDisconnected when an established connection closes", async () => {
    const api = makeApi();
    const onDisconnected = vi.fn();
    api.onDisconnected = onDisconnected;
    const ws = await connect(api);
    ws.close();
    expect(onDisconnected).toHaveBeenCalledTimes(1);
    expect(api.connected).toBe(false);
  });

  it("disconnect() runs the close cleanup for pending work", async () => {
    // The socket's own close event is async in real browsers and the
    // identity guard ignores it once _ws moved on, so disconnect()
    // must reject and notify everything itself.
    const api = makeApi();
    await connect(api);
    const pending = api.sendCommand("ping");
    const onConnectionLost = vi.fn();
    api.sendStreamCommand("devices/logs", {}, { onConnectionLost });
    api.disconnect();
    await expect(pending).rejects.toThrow(/WebSocket connection closed/);
    expect(onConnectionLost).toHaveBeenCalledTimes(1);
    expect(api.connected).toBe(false);
    expect(MockWebSocket.instances).toHaveLength(1);
  });
});

describe("ESPHomeAPI — sendCommand", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
    vi.useRealTimers();
  });

  it("sends a command with a message_id and resolves the result", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.sendCommand<{ ok: boolean }>("ping", { foo: "bar" });
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("ping");
    expect(sent.args).toEqual({ foo: "bar" });
    expect(sent.message_id).toBeTruthy();

    ws.receive({ message_id: sent.message_id, result: { ok: true } });
    await expect(pending).resolves.toEqual({ ok: true });
  });

  it("sends devices/troubleshoot keyed on configuration", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.troubleshootDevice("kitchen.yaml");
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("devices/troubleshoot");
    expect(sent.args).toEqual({ configuration: "kitchen.yaml" });

    ws.receive({
      message_id: sent.message_id,
      result: { configuration: "kitchen.yaml" },
    });
    await expect(pending).resolves.toEqual({ configuration: "kitchen.yaml" });
  });

  it("omits args when none are given", async () => {
    const api = makeApi();
    const ws = await connect(api);
    void api.sendCommand("ping").catch(() => {});
    const sent = ws.sentAs<{ args?: unknown }>(0);
    expect(sent.args).toBeUndefined();
  });

  it("rejects with an APIError carrying error_code + details", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.sendCommand("boom");
    const { message_id } = ws.sentAs<{ message_id: string }>(0);
    ws.receive({ message_id, error_code: "not_found", details: "no such cmd" });
    // Existing string-match contract preserved for log scrapers.
    await expect(pending).rejects.toThrow(/not_found.*no such cmd/);

    // Structured fields available on the error so callers can branch
    // on error_code without re-parsing the message.
    const second = api.sendCommand("boom2");
    const id2 = ws.sentAs<{ message_id: string }>(1).message_id;
    ws.receive({ message_id: id2, error_code: "not_found", details: "gone" });
    try {
      await second;
      throw new Error("should have rejected");
    } catch (err) {
      expect(err).toBeInstanceOf(APIError);
      expect((err as APIError).errorCode).toBe("not_found");
      expect((err as APIError).details).toBe("gone");
    }
  });

  it("rejects when no response arrives before the timeout", async () => {
    vi.useFakeTimers();
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfo);
    await pending;

    const cmd = api.sendCommand("slow", undefined, 500);
    vi.advanceTimersByTime(500);
    // The instance is what retry/probe callers branch on; the substring
    // is what the lenient-save paths string-match.
    await expect(cmd).rejects.toSatisfy(
      (err) =>
        err instanceof CommandTimeoutError && /timed out after 500ms/.test(err.message)
    );
  });

  it("throws when the socket is not open", async () => {
    const api = makeApi();
    await expect(api.sendCommand("ping")).rejects.toThrow(/not connected/);
  });

  it("assigns sequential message_ids", async () => {
    const api = makeApi();
    const ws = await connect(api);
    void api.sendCommand("a").catch(() => {});
    void api.sendCommand("b").catch(() => {});
    const id0 = ws.sentAs<{ message_id: string }>(0).message_id;
    const id1 = ws.sentAs<{ message_id: string }>(1).message_id;
    expect(Number(id1)).toBe(Number(id0) + 1);
  });

  it("rejects all pending requests when the socket closes", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.sendCommand("ping");
    ws.close();
    await expect(pending).rejects.toThrow(/WebSocket connection closed/);
  });
});

describe("ESPHomeAPI — getAvailableAutomations", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  const emptyResult = {
    triggers: [],
    actions: [],
    conditions: [],
    scripts: [],
    devices: [],
  };

  it("omits the yaml arg when the draft is empty so the backend reads disk (#1348)", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.getAvailableAutomations("device.yaml", "");
    const sent = ws.sentAs<{ command: string; message_id: string; args: unknown }>(0);
    expect(sent.command).toBe("automations/get_available");
    expect(sent.args).toEqual({ configuration: "device.yaml" });
    ws.receive({ message_id: sent.message_id, result: emptyResult });
    await pending;
  });

  it("forwards a non-empty draft so the backend scopes off it (#1348)", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const draft = "esphome:\n  name: d\n";
    const pending = api.getAvailableAutomations("device.yaml", draft);
    const sent = ws.sentAs<{ message_id: string; args: unknown }>(0);
    expect(sent.args).toEqual({ configuration: "device.yaml", yaml: draft });
    ws.receive({ message_id: sent.message_id, result: emptyResult });
    await pending;
  });
});

describe("ESPHomeAPI — cloneDevice", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("sends ``devices/clone`` with snake_case args and returns the new configuration", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.cloneDevice(
      "kitchen.yaml",
      "bedroom-bulb",
      "Bedroom Reading Lamp"
    );
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("devices/clone");
    expect(sent.args).toEqual({
      configuration: "kitchen.yaml",
      new_name: "bedroom-bulb",
      new_friendly_name: "Bedroom Reading Lamp",
    });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: { configuration: "bedroom-bulb.yaml" },
    });
    await expect(pending).resolves.toEqual({ configuration: "bedroom-bulb.yaml" });
  });

  it("omits ``new_friendly_name`` when the caller doesn't pass one", async () => {
    // The backend defaults to ``friendly_name_slugify(new_name)``
    // when the field is missing — sending an empty string instead
    // would tell the backend to leave the source's
    // ``friendly_name:`` line untouched, producing two list
    // entries with the same label. Pin that the helper omits the
    // key entirely on ``undefined`` so the default kicks in.
    const api = makeApi();
    const ws = await connect(api);

    void api.cloneDevice("kitchen.yaml", "bedroom-bulb").catch(() => {});
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);

    expect(sent.args).toEqual({
      configuration: "kitchen.yaml",
      new_name: "bedroom-bulb",
    });
    expect("new_friendly_name" in sent.args).toBe(false);
  });

  it("forwards an explicit empty friendly name so the source's label is preserved", async () => {
    // Edge case: a caller that *wants* the clone to share the
    // source's ``friendly_name:`` line (rare but supported)
    // passes ``""`` explicitly. Pin that the helper sends
    // ``new_friendly_name: ""`` on the wire so the backend's
    // ``if new_friendly_name:`` short-circuit fires and the
    // rewrite is skipped.
    const api = makeApi();
    const ws = await connect(api);

    void api.cloneDevice("kitchen.yaml", "bedroom-bulb", "").catch(() => {});
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);

    expect(sent.args).toEqual({
      configuration: "kitchen.yaml",
      new_name: "bedroom-bulb",
      new_friendly_name: "",
    });
  });
});

describe("ESPHomeAPI — getAvailableAutomations", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("backfills missing config_entries on triggers/actions/conditions", async () => {
    // Backend's slim ``*Index`` shapes drop ``config_entries`` from
    // the wire payload entirely. Renderers
    // (``automation-action-node._renderActionParams`` and similar)
    // read ``def.config_entries.length`` synchronously, so the
    // client must normalize undefined to ``[]`` before any consumer
    // touches the result. Pin the normalization at the client
    // boundary so every caller is safe by construction (avoids
    // duplicating the backfill in ``loadAndHydrateAvailable``,
    // ``api-action-editor``, ``script-editor``, etc.).
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getAvailableAutomations("device.yaml");
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      result: {
        // Wire shape: no ``config_entries`` field at all.
        triggers: [{ id: "on_boot", name: "On Boot" }],
        actions: [{ id: "delay", name: "Delay" }],
        conditions: [{ id: "lambda", name: "Lambda" }],
        scripts: [],
        devices: [],
      },
    });
    const result = await pending;

    expect(result.triggers[0].config_entries).toEqual([]);
    expect(result.actions[0].config_entries).toEqual([]);
    expect(result.conditions[0].config_entries).toEqual([]);
  });

  it("preserves config_entries when the wire payload already carries them", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getAvailableAutomations("device.yaml");
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      result: {
        triggers: [
          {
            id: "on_boot",
            name: "On Boot",
            config_entries: [{ key: "trigger_id" }],
          },
        ],
        actions: [],
        conditions: [],
        scripts: [],
        devices: [],
      },
    });
    const result = await pending;

    expect(result.triggers[0].config_entries).toEqual([{ key: "trigger_id" }]);
  });
});

describe("ESPHomeAPI — renameDevice", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("omits config_only and new_friendly_name unless given", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.renameDevice("kitchen.yaml", "livingroom");
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("devices/rename");
    expect(sent.args).toEqual({ configuration: "kitchen.yaml", new_name: "livingroom" });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: { configuration: "livingroom.yaml", job: null },
    });
    await expect(pending).resolves.toEqual({
      configuration: "livingroom.yaml",
      job: null,
    });
  });

  it("forwards new_friendly_name beside config_only", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.renameDevice("kitchen.yaml", "livingroom", {
      configOnly: true,
      newFriendlyName: "Living Room",
    });
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);

    expect(sent.args).toEqual({
      configuration: "kitchen.yaml",
      new_name: "livingroom",
      config_only: true,
      new_friendly_name: "Living Room",
    });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: { configuration: "livingroom.yaml", job: null },
    });
    await expect(pending).resolves.toEqual({
      configuration: "livingroom.yaml",
      job: null,
    });
  });
});

describe("ESPHomeAPI — editFriendlyName", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("sends ``devices/edit_friendly_name`` with snake_case args", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.editFriendlyName("kitchen.yaml", "Reading Lamp");
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("devices/edit_friendly_name");
    expect(sent.args).toEqual({
      configuration: "kitchen.yaml",
      new_friendly_name: "Reading Lamp",
    });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: { configuration: "kitchen.yaml", rewritten: true },
    });
    await expect(pending).resolves.toEqual({
      configuration: "kitchen.yaml",
      rewritten: true,
    });
  });

  it("propagates the rewritten=false signal for an idempotent edit", async () => {
    // The command is idempotent on the backend — submitting the
    // same value the leaf already has skips the write and returns
    // ``rewritten: false`` so the caller knows to skip the
    // follow-up install. Pin that the helper passes the flag
    // through unchanged so the dashboard handler can branch on it.
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.editFriendlyName("kitchen.yaml", "Kitchen");
    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: { configuration: "kitchen.yaml", rewritten: false },
    });
    await expect(pending).resolves.toEqual({
      configuration: "kitchen.yaml",
      rewritten: false,
    });
  });
});

describe("ESPHomeAPI — updateConfig", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("sends ``allow_wipe: true`` when allowWipe is set", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.updateConfig("secrets.yaml", "", { allowWipe: true });
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("devices/update_config");
    expect(sent.args).toEqual({
      configuration: "secrets.yaml",
      content: "",
      allow_wipe: true,
    });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: null,
    });
    await expect(pending).resolves.toBeUndefined();
  });

  it("omits ``allow_wipe`` when opts is unset", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.updateConfig("kitchen.yaml", "esphome:\n  name: kitchen\n");
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);

    expect(sent.args).toEqual({
      configuration: "kitchen.yaml",
      content: "esphome:\n  name: kitchen\n",
    });
    expect(sent.args).not.toHaveProperty("allow_wipe");

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: null,
    });
    await expect(pending).resolves.toBeUndefined();
  });

  it("omits ``allow_wipe`` when allowWipe is false", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.updateConfig("secrets.yaml", "wifi_ssid: home\n", {
      allowWipe: false,
    });
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);

    expect(sent.args).not.toHaveProperty("allow_wipe");

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: null,
    });
    await expect(pending).resolves.toBeUndefined();
  });
});

describe("ESPHomeAPI — streaming commands", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("delivers output events to onOutput", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const onOutput = vi.fn();
    const onResult = vi.fn();
    const messageId = api.sendStreamCommand(
      "devices/validate",
      { configuration: "foo.yaml" },
      { onOutput, onResult }
    );
    ws.receive({ message_id: messageId, event: "output", data: "line 1" });
    ws.receive({ message_id: messageId, event: "output", data: "line 2" });
    expect(onOutput).toHaveBeenNthCalledWith(1, "line 1");
    expect(onOutput).toHaveBeenNthCalledWith(2, "line 2");
    expect(onResult).not.toHaveBeenCalled();
  });

  it("delivers result events and stops listening afterwards", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const onOutput = vi.fn();
    const onResult = vi.fn();
    const messageId = api.sendStreamCommand(
      "devices/validate",
      { configuration: "foo.yaml" },
      { onOutput, onResult }
    );
    ws.receive({
      message_id: messageId,
      event: "result",
      data: { success: true, code: 0 },
    });
    expect(onResult).toHaveBeenCalledWith({ success: true, code: 0 });

    ws.receive({ message_id: messageId, event: "output", data: "ignored" });
    expect(onOutput).not.toHaveBeenCalled();
  });

  it("routes ErrorMessage to the stream's onError", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const onError = vi.fn();
    const messageId = api.sendStreamCommand(
      "devices/validate",
      { configuration: "foo.yaml" },
      { onError }
    );
    ws.receive({
      message_id: messageId,
      error_code: "internal_error",
      details: "kaboom",
    });
    expect(onError).toHaveBeenCalledWith("kaboom");
  });

  it("calls onError with connection-closed when the socket drops", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const onError = vi.fn();
    api.sendStreamCommand("devices/logs", { configuration: "foo.yaml" }, { onError });
    ws.close();
    expect(onError).toHaveBeenCalledWith("WebSocket connection closed");
  });

  it("prefers onConnectionLost over onError when the socket drops", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const onError = vi.fn();
    const onConnectionLost = vi.fn();
    api.sendStreamCommand(
      "devices/logs",
      { configuration: "foo.yaml" },
      { onError, onConnectionLost }
    );
    ws.close();
    expect(onConnectionLost).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it("prefers onConnectionLost over onError on a refused send", () => {
    const api = makeApi();
    const onError = vi.fn();
    const onConnectionLost = vi.fn();
    const id = api.sendStreamCommand("x", {}, { onError, onConnectionLost });
    expect(id).toBe("");
    expect(onConnectionLost).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it("stopStream sends devices/stop_stream with the stream id", async () => {
    const api = makeApi();
    const ws = await connect(api);

    // Start a streaming command so we have a message_id worth cancelling.
    const streamId = api.sendStreamCommand(
      "devices/logs",
      { configuration: "foo.yaml", port: "" },
      { onOutput: vi.fn(), onResult: vi.fn() }
    );

    const pending = api.stopStream(streamId);
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: { stream_id: string };
    }>(1);
    expect(sent.command).toBe("devices/stop_stream");
    expect(sent.args).toEqual({ stream_id: streamId });

    ws.receive({ message_id: sent.message_id, result: { cancelled: true } });
    await expect(pending).resolves.toEqual({ cancelled: true });
  });

  it("stopStream drops the local handler so further output events are ignored", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const onOutput = vi.fn();
    const onResult = vi.fn();

    const streamId = api.sendStreamCommand(
      "devices/logs",
      { configuration: "foo.yaml", port: "" },
      { onOutput, onResult }
    );

    // Pre-stop: events flow normally.
    ws.receive({ message_id: streamId, event: "output", data: "before-stop" });
    expect(onOutput).toHaveBeenCalledWith("before-stop");

    void api.stopStream(streamId).catch(() => {});

    // Anything that arrives after stop — whether genuinely racing or a
    // misbehaving backend that keeps sending — must not reach the caller.
    ws.receive({ message_id: streamId, event: "output", data: "after-stop" });
    ws.receive({
      message_id: streamId,
      event: "result",
      data: { success: false, code: -1 },
    });

    expect(onOutput).toHaveBeenCalledTimes(1);
    expect(onResult).not.toHaveBeenCalled();
  });

  it("signals an error via onError if send is attempted while disconnected", () => {
    const api = makeApi();
    const onError = vi.fn();
    const id = api.sendStreamCommand("x", {}, { onError });
    expect(id).toBe("");
    expect(onError).toHaveBeenCalledWith("WebSocket not connected");
  });
});

describe("ESPHomeAPI — event subscriptions", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("confirms the subscription via a result and then forwards events", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const received: Array<{ event: string; data: unknown }> = [];
    const subscribed = api.subscribeEvents((event, data) =>
      received.push({ event, data })
    );
    const msgId = ws.sentAs<{ message_id: string }>(0).message_id;
    ws.receive({ message_id: msgId, result: { subscribed: true } });
    await subscribed;

    ws.receive({
      message_id: msgId,
      event: "device_added",
      data: { configuration: "foo.yaml" },
    });
    expect(received).toEqual([
      { event: "device_added", data: { configuration: "foo.yaml" } },
    ]);
  });
});

describe("ESPHomeAPI — typed command wrappers", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("getEncryptionKey sends devices/get_encryption_key and returns the key", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.getEncryptionKey("kitchen.yaml");
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("devices/get_encryption_key");
    expect(sent.args).toEqual({ configuration: "kitchen.yaml" });
    ws.receive({ message_id: sent.message_id, result: { key: "QUFB==" } });
    await expect(pending).resolves.toBe("QUFB==");
  });

  it("firmwareAnalyzeMemory sends firmware/analyze_memory and returns the job", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.firmwareAnalyzeMemory("kitchen.yaml");
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("firmware/analyze_memory");
    expect(sent.args).toEqual({ configuration: "kitchen.yaml" });
    const job = {
      job_id: "j1",
      job_type: "analyze_memory",
      configuration: "kitchen.yaml",
    };
    ws.receive({ message_id: sent.message_id, result: job });
    await expect(pending).resolves.toEqual(job);
  });

  it("firmwarePruneBuildEnv sends firmware/prune_build_env and returns the job", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.firmwarePruneBuildEnv();
    const sent = ws.sentAs<{ command: string; message_id: string }>(0);
    expect(sent.command).toBe("firmware/prune_build_env");
    const job = { job_id: "p1", job_type: "prune_build_env", configuration: "" };
    ws.receive({ message_id: sent.message_id, result: job });
    await expect(pending).resolves.toEqual(job);
  });

  it("getEncryptionKey returns an empty string for a non-string key", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.getEncryptionKey("kitchen.yaml");
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({ message_id: sent.message_id, result: { key: null } });
    await expect(pending).resolves.toBe("");
  });

  it("listDevices sends devices/list and unwraps the result", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const payload = { configured: [], importable: [] };
    const pending = api.listDevices();
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("devices/list");
    expect(sent.args).toBeUndefined();
    ws.receive({ message_id: sent.message_id, result: payload });
    await expect(pending).resolves.toEqual(payload);
  });

  it("desktopCheckUpdate sends desktop/check_update and unwraps the result", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const payload = {
      any_available: true,
      app: { available: true, installed: "0.14.0", latest: "0.15.0", error: null },
      esphome: {
        available: false,
        installed: "2026.6.4",
        latest: "2026.6.4",
        error: null,
      },
      device_builder: { available: false, installed: null, latest: null, error: null },
    };
    const pending = api.desktopCheckUpdate();
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("desktop/check_update");
    expect(sent.args).toBeUndefined();
    ws.receive({ message_id: sent.message_id, result: payload });
    await expect(pending).resolves.toEqual(payload);
  });

  it("desktopInstallUpdate sends desktop/update and unwraps the result", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.desktopInstallUpdate();
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("desktop/update");
    expect(sent.args).toBeUndefined();
    ws.receive({ message_id: sent.message_id, result: { started: true } });
    await expect(pending).resolves.toEqual({ started: true });
  });

  it("addComponent merges configuration into args", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.addComponent("foo.yaml", {
      component_id: "dht",
      fields: { pin: "GPIO4" },
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("devices/add_component");
    expect(sent.args).toEqual({
      configuration: "foo.yaml",
      component_id: "dht",
      fields: { pin: "GPIO4" },
    });
    ws.receive({ message_id: sent.message_id, result: { yaml: "..." } });
    await pending;
  });

  it("addComponent forwards the draft yaml when given", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.addComponent(
      "foo.yaml",
      { component_id: "i2c", fields: {} },
      "esphome:\n  name: foo\n"
    );
    const sent = ws.sentAs<{
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.args).toEqual({
      configuration: "foo.yaml",
      component_id: "i2c",
      fields: {},
      yaml: "esphome:\n  name: foo\n",
    });
    ws.receive({ message_id: sent.message_id, result: { yaml: "..." } });
    await pending;
  });

  it("firmwareInstall defaults port to OTA, force_local and bootloader to false", async () => {
    const api = makeApi();
    const ws = await connect(api);
    void api.firmwareInstall("foo.yaml").catch(() => {});
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);
    expect(sent.args).toEqual({
      configuration: "foo.yaml",
      port: "OTA",
      force_local: false,
      bootloader: false,
    });
  });

  it("firmwareInstall threads force_local through to the backend", async () => {
    const api = makeApi();
    const ws = await connect(api);
    void api.firmwareInstall("foo.yaml", "OTA", true).catch(() => {});
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);
    expect(sent.args).toEqual({
      configuration: "foo.yaml",
      port: "OTA",
      force_local: true,
      bootloader: false,
    });
  });

  it("firmwareInstall threads bootloader through to the backend", async () => {
    const api = makeApi();
    const ws = await connect(api);
    void api.firmwareInstall("foo.yaml", "OTA", false, true).catch(() => {});
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);
    expect(sent.args).toEqual({
      configuration: "foo.yaml",
      port: "OTA",
      force_local: false,
      bootloader: true,
    });
  });

  it("validate sends devices/validate through the stream API", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const id = api.validate("foo.yaml", { onOutput: () => {} });
    expect(id).toBeTruthy();
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);
    expect(sent.command).toBe("devices/validate");
    expect(sent.args).toEqual({ configuration: "foo.yaml" });
  });

  it("logs sends devices/logs without no_states by default", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const id = api.logs("foo.yaml", "OTA", { onOutput: () => {} });
    expect(id).toBeTruthy();
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);
    expect(sent.command).toBe("devices/logs");
    expect(sent.args).toEqual({ configuration: "foo.yaml", port: "OTA" });
  });

  it("logs forwards no_states=true when noStates is set", async () => {
    const api = makeApi();
    const ws = await connect(api);
    api.logs("foo.yaml", "OTA", { onOutput: () => {} }, { noStates: true });
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);
    expect(sent.args).toEqual({
      configuration: "foo.yaml",
      port: "OTA",
      no_states: true,
    });
  });

  it("logs omits no_states when noStates is false", async () => {
    const api = makeApi();
    const ws = await connect(api);
    api.logs("foo.yaml", "OTA", { onOutput: () => {} }, { noStates: false });
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);
    expect(sent.args).toEqual({ configuration: "foo.yaml", port: "OTA" });
  });

  it("updatePreferences passes the partial prefs as args", async () => {
    const api = makeApi();
    const ws = await connect(api);
    void api.updatePreferences({ theme: "dark" as never }).catch(() => {});
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);
    expect(sent.command).toBe("config/set_preferences");
    expect(sent.args).toEqual({ theme: "dark" });
  });

  it("detectChip sends config/detect_chip with the port arg and unwraps the chip info", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const payload = {
      chip_family: "ESP32-C3",
      variant: "esp32c3",
      platform: "esp32",
      board_id: "starter-kit",
    };
    const pending = api.detectChip("/dev/cu.usbserial-10");
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("config/detect_chip");
    expect(sent.args).toEqual({ port: "/dev/cu.usbserial-10" });
    ws.receive({ message_id: sent.message_id, result: payload });
    await expect(pending).resolves.toEqual(payload);
  });

  it("detectChip surfaces a backend error message to the caller", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.detectChip("/dev/cu.usbserial-10");
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      error_code: "unavailable",
      details: "Could not detect a chip on /dev/cu.usbserial-10",
    });
    await expect(pending).rejects.toThrow(
      /Could not detect a chip on \/dev\/cu\.usbserial-10/
    );
  });

  it("getRemoteBuildSettings sends remote_build/get_settings and unwraps the result", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const payload = { enabled: true, peers: [] };
    const pending = api.getRemoteBuildSettings();
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("remote_build/get_settings");
    expect(sent.args).toBeUndefined();
    ws.receive({ message_id: sent.message_id, result: payload });
    await expect(pending).resolves.toEqual(payload);
  });

  it("setRemoteBuildSettings sends remote_build/set_settings with the args and returns the result", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.setRemoteBuildSettings({ enabled: true });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/set_settings");
    expect(sent.args).toEqual({ enabled: true });
    const result = { enabled: true, peers: [] };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("getOffloaderRemoteBuildSettings sends remote_build/get_offloader_settings without args", async () => {
    // 7b — the bundle entry-point for the offloader Settings UI.
    // First paint reads the master ``remote_builds_enabled``
    // flag and the pairings list off the same round-trip; live
    // updates flow through the OFFLOADER_REMOTE_BUILDS_TOGGLED
    // / OFFLOADER_PAIRING_ENABLED_CHANGED events on subscribe.
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.getOffloaderRemoteBuildSettings();
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("remote_build/get_offloader_settings");
    expect(sent.args).toBeUndefined();
    const result = { remote_builds_enabled: true, pairings: [] };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("setOffloaderRemoteBuildSettings sends remote_build/set_offloader_settings with the master toggle", async () => {
    // The master kill-switch flip path: app-shell calls this
    // when the user clicks the "Auto-route installs to remote
    // build" switch. The backend round-trip carries strict
    // boolean validation (rejects truthy non-booleans); the
    // API helper passes the value through unchanged.
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.setOffloaderRemoteBuildSettings({
      remote_builds_enabled: false,
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/set_offloader_settings");
    expect(sent.args).toEqual({ remote_builds_enabled: false });
    const result = { remote_builds_enabled: false, pairings: [] };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("setOffloaderPairingEnabled sends remote_build/set_pairing_enabled keyed on pin_sha256", async () => {
    // The per-row enable flip path. Wire-canonical row id is
    // ``pin_sha256`` (4a-o part 6 re-keyed offloader state
    // from ``(host, port)`` to pin so receiver hostname
    // changes don't break the row identity); the API helper
    // matches.
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.setOffloaderPairingEnabled({
      pin_sha256: "a".repeat(64),
      enabled: false,
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/set_pairing_enabled");
    expect(sent.args).toEqual({
      pin_sha256: "a".repeat(64),
      enabled: false,
    });
    // Backend returns the patched ``PairingSummary``; the
    // helper passes it through unchanged so app-shell's
    // ``_patchOffloadPairing`` flow has the canonical row.
    const result = {
      receiver_hostname: "build.local",
      receiver_port: 6055,
      pin_sha256: "a".repeat(64),
      label: "desktop",
      paired_at: 1.0,
      status: "approved",
      connected: true,
      connecting: false,
      last_connect_error: "",
      esphome_version: "2026.5.0",
      enabled: false,
    };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("setOffloaderRemoteBuildSettings forwards version_match_policy", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.setOffloaderRemoteBuildSettings({
      version_match_policy: "exact_required",
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/set_offloader_settings");
    expect(sent.args).toEqual({ version_match_policy: "exact_required" });
    const result = {
      remote_builds_enabled: true,
      version_match_policy: "exact_required",
      pairings: [],
    };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("setOffloaderRemoteBuildSettings forwards include_local_in_pool on its own", async () => {
    // The advanced "include this machine in the build pool" toggle
    // flips this field alone; the helper must accept it without
    // requiring the other two settings.
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.setOffloaderRemoteBuildSettings({
      include_local_in_pool: true,
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/set_offloader_settings");
    expect(sent.args).toEqual({ include_local_in_pool: true });
    const result = {
      remote_builds_enabled: true,
      version_match_policy: "any",
      include_local_in_pool: true,
      pairings: [],
    };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  // No ``listRemoteBuildHosts`` / ``addRemoteBuildManualHost`` /
  // ``removeRemoteBuildManualHost`` tests — the wrappers were
  // deleted in lockstep with the backend rip-out. Discovered
  // hosts ship via ``subscribe_events`` initial-state +
  // ``REMOTE_BUILD_HOST_ADDED`` / ``REMOTE_BUILD_HOST_REMOVED``;
  // manual hosts went away as a UI surface (the pair dialog
  // accepts a typed hostname / port directly). Same shape as
  // the ``listRemoteBuildPeers`` deletion in #248.

  it("approveRemoteBuildPeer sends remote_build/approve_peer with dashboard_id", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.approveRemoteBuildPeer({ dashboard_id: "green" });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/approve_peer");
    expect(sent.args).toEqual({ dashboard_id: "green" });
    const result = { enabled: true, peers: [] };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("removeRemoteBuildPeer sends remote_build/remove_peer with dashboard_id", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.removeRemoteBuildPeer({ dashboard_id: "green" });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/remove_peer");
    expect(sent.args).toEqual({ dashboard_id: "green" });
    const result = { enabled: true, peers: [] };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("setRemoteBuildPairingWindow sends remote_build/set_pairing_window with open flag", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.setRemoteBuildPairingWindow({ open: true });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/set_pairing_window");
    expect(sent.args).toEqual({ open: true });
    const result = { open: true, expires_in_seconds: 300 };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("previewRemoteBuildPair sends remote_build/preview_pair and unwraps the pin", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.previewRemoteBuildPair({
      hostname: "build.local",
      port: 6055,
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/preview_pair");
    expect(sent.args).toEqual({ hostname: "build.local", port: 6055 });
    const result = { pin_sha256: "a".repeat(64) };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("requestRemoteBuildPair sends host + pin + both labels (TOCTOU + dual label)", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const args = {
      hostname: "build.local",
      port: 6055,
      pin_sha256: "a".repeat(64),
      receiver_label: "build server",
      offloader_label: "green",
    };
    const pending = api.requestRemoteBuildPair(args);
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/request_pair");
    // Pin the wire shape: both labels go through; the receiver
    // sees ``offloader_label`` and the local ``StoredPairing``
    // gets ``receiver_label``. Conflating them would let a
    // receiver-side rename retro-rewrite the offloader's row.
    expect(sent.args).toEqual(args);
    const result = {
      receiver_hostname: "build.local",
      receiver_port: 6055,
      pin_sha256: args.pin_sha256,
      label: "build server",
      paired_at: 1715212800,
      status: "pending",
    };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("remoteBuildResetPeerBuildEnv sends remote_build/reset_peer_build_env and returns the mirror job", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.remoteBuildResetPeerBuildEnv({
      pin_sha256: "a".repeat(64),
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/reset_peer_build_env");
    expect(sent.args).toEqual({ pin_sha256: "a".repeat(64) });
    const result = { job_id: "reset-1", job_type: "reset_build_env", status: "queued" };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("unpairRemoteBuild sends remote_build/unpair with pin_sha256", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.unpairRemoteBuild({
      pin_sha256: "a".repeat(64),
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/unpair");
    expect(sent.args).toEqual({ pin_sha256: "a".repeat(64) });
    const result = { removed: true };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("editRemoteBuildPairingEndpoint sends remote_build/edit_pairing_endpoint with pin + new coords", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.editRemoteBuildPairingEndpoint({
      pin_sha256: "a".repeat(64),
      hostname: "moved.example.com",
      port: 6058,
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("remote_build/edit_pairing_endpoint");
    expect(sent.args).toEqual({
      pin_sha256: "a".repeat(64),
      hostname: "moved.example.com",
      port: 6058,
    });
    // Backend mutates StoredPairing in place + returns the
    // updated PairingSummary projection. Frontend uses it
    // primarily as a "the rebind succeeded" signal — the
    // pairings-context subscriber on app-shell upserts the
    // row from the OFFLOADER_PAIR_ENDPOINT_REBOUND event.
    const result = {
      receiver_hostname: "moved.example.com",
      receiver_port: 6058,
      pin_sha256: "a".repeat(64),
      label: "desktop",
      paired_at: 1_700_000_000.0,
      status: "approved",
      connected: false,
      connecting: true,
      last_connect_error: "",
    };
    ws.receive({ message_id: sent.message_id, result });
    await expect(pending).resolves.toEqual(result);
  });

  it("getRemoteBuildIdentity sends remote_build/get_identity and unwraps the result", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const payload = {
      dashboard_id: "abc123",
      pin_sha256: "a".repeat(64),
      server_version: "1.2.3",
      esphome_version: "2026.5.0",
      listener_bound: true,
    };
    const pending = api.getRemoteBuildIdentity();
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("remote_build/get_identity");
    expect(sent.args).toBeUndefined();
    ws.receive({ message_id: sent.message_id, result: payload });
    await expect(pending).resolves.toEqual(payload);
  });

  it("rotateRemoteBuildIdentity sends remote_build/rotate_identity and unwraps the result", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const payload = {
      dashboard_id: "abc123",
      pin_sha256: "b".repeat(64),
      server_version: "1.2.3",
      esphome_version: "2026.5.0",
      listener_bound: true,
    };
    const pending = api.rotateRemoteBuildIdentity();
    const sent = ws.sentAs<{ command: string; message_id: string; args?: unknown }>(0);
    expect(sent.command).toBe("remote_build/rotate_identity");
    expect(sent.args).toBeUndefined();
    ws.receive({ message_id: sent.message_id, result: payload });
    await expect(pending).resolves.toEqual(payload);
  });
});

describe("ESPHomeAPI — auth", () => {
  beforeEach(() => {
    installMockWebSocket();
    stubLocalStorage();
  });
  afterEach(() => {
    uninstallMockWebSocket();
    vi.unstubAllGlobals();
  });

  it("ready resolves immediately when requires_auth is false", async () => {
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfo);
    await pending;
    // No login needed — the trusted-ingress / no-password case.
    await expect(api.ready).resolves.toBeUndefined();
  });

  it("fires onAuthRequired when requires_auth is true and no token is stored", async () => {
    const api = makeApi();
    const onAuthRequired = vi.fn();
    api.onAuthRequired = onAuthRequired;
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfoAuthRequired);
    await pending;
    expect(onAuthRequired).toHaveBeenCalledTimes(1);
  });

  it("auto-replays a stored token when requires_auth is true", async () => {
    stubLocalStorage({
      "esphome.auth-token": JSON.stringify({
        token: "stored-tok",
        expires_at: 1_700_000_000,
      }),
    });
    const api = makeApi();
    const onAuthRequired = vi.fn();
    api.onAuthRequired = onAuthRequired;

    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfoAuthRequired);
    await pending;

    // The auto-replay sends auth/login {token}.
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("auth/login");
    expect(sent.args).toEqual({ token: "stored-tok" });

    // Server accepts; ready resolves and onAuthRequired never fires.
    ws.receive({
      message_id: sent.message_id,
      result: { token: "fresh-tok", expires_at: 1_800_000_000 },
    });
    await expect(api.ready).resolves.toBeUndefined();
    expect(onAuthRequired).not.toHaveBeenCalled();

    // Fresh token persisted for the next reconnect.
    expect(localStorage.getItem("esphome.auth-token")).toBe(
      JSON.stringify({ token: "fresh-tok", expires_at: 1_800_000_000 })
    );
  });

  it("clears the stored token + fires onAuthRequired when the replay is rejected", async () => {
    stubLocalStorage({
      "esphome.auth-token": JSON.stringify({
        token: "stale-tok",
        expires_at: 1_700_000_000,
      }),
    });
    const api = makeApi();
    const onAuthRequired = vi.fn();
    api.onAuthRequired = onAuthRequired;

    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfoAuthRequired);
    await pending;

    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      error_code: "not_authenticated",
      details: "Invalid or expired token",
    });

    // The stored token is wiped — no point trying it again.
    await vi.waitFor(() => {
      expect(onAuthRequired).toHaveBeenCalledTimes(1);
    });
    expect(localStorage.getItem("esphome.auth-token")).toBeNull();
  });

  it("login(credentials) sends username/password and persists the token", async () => {
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfoAuthRequired);
    await pending;

    const loginPromise = api.login({ username: "admin", password: "hunter2" });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);
    expect(sent.command).toBe("auth/login");
    expect(sent.args).toEqual({ username: "admin", password: "hunter2" });

    ws.receive({
      message_id: sent.message_id,
      result: { token: "new-tok", expires_at: 1_900_000_000 },
    });

    await expect(loginPromise).resolves.toEqual({
      token: "new-tok",
      expires_at: 1_900_000_000,
    });
    await expect(api.ready).resolves.toBeUndefined();
    expect(localStorage.getItem("esphome.auth-token")).toBe(
      JSON.stringify({ token: "new-tok", expires_at: 1_900_000_000 })
    );
  });

  it("login surfaces APIError with not_authenticated for bad credentials", async () => {
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfoAuthRequired);
    await pending;

    const loginPromise = api.login({ username: "admin", password: "wrong" });
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      error_code: "not_authenticated",
      details: "Invalid credentials",
    });

    await expect(loginPromise).rejects.toBeInstanceOf(APIError);
    try {
      await loginPromise;
    } catch (err) {
      expect(err).toBeInstanceOf(APIError);
      expect((err as APIError).errorCode).toBe("not_authenticated");
      expect((err as APIError).details).toBe("Invalid credentials");
    }
  });

  it("login surfaces APIError with rate_limited including the details string", async () => {
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfoAuthRequired);
    await pending;

    const loginPromise = api.login({ username: "admin", password: "wrong" });
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      error_code: "rate_limited",
      details: "Too many failed attempts; try again in 42s",
    });

    try {
      await loginPromise;
      throw new Error("should have rejected");
    } catch (err) {
      expect(err).toBeInstanceOf(APIError);
      expect((err as APIError).errorCode).toBe("rate_limited");
      expect((err as APIError).details).toContain("42s");
    }
  });

  it("logout clears the stored token on success", async () => {
    stubLocalStorage({
      "esphome.auth-token": JSON.stringify({
        token: "tok",
        expires_at: 1_700_000_000,
      }),
    });
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfoAuthRequired);
    await pending;

    // Drain the auto-replay so the next sentAs call sees logout.
    const replay = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: replay.message_id,
      result: { token: "tok", expires_at: 1_800_000_000 },
    });
    await api.ready;

    const logoutPromise = api.logout();
    const sent = ws.sentAs<{ command: string; message_id: string }>(1);
    expect(sent.command).toBe("auth/logout");
    ws.receive({ message_id: sent.message_id, result: { logged_out: true } });
    await logoutPromise;

    expect(localStorage.getItem("esphome.auth-token")).toBeNull();
  });

  it("falls back to the in-memory token when localStorage writes silently fail", async () => {
    // Private-mode browsers / sandboxed iframes throw on every
    // localStorage access. ``login()`` still keeps a copy in
    // ``_authToken`` so reconnects within the same tab can replay it
    // without dropping the user back to the form.
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
      clear: () => {},
    });

    const api = makeApi();
    const onAuthRequired = vi.fn();
    api.onAuthRequired = onAuthRequired;

    // First connect: server requires auth, no stored token → form.
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfoAuthRequired);
    await pending;
    expect(onAuthRequired).toHaveBeenCalledTimes(1);

    // User signs in. setStoredToken throws but is swallowed; the API
    // client caches the token in memory.
    const loginPromise = api.login({ username: "admin", password: "hunter2" });
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      result: { token: "in-mem-tok", expires_at: 1_900_000_000 },
    });
    await loginPromise;

    // Socket drops, reconnect. The stored-token lookup misses (private
    // mode) but the in-memory cache carries the session forward.
    ws.close();

    const reconnect = api.connect();
    const ws2 = MockWebSocket.latest();
    ws2.open();
    ws2.receive(serverInfoAuthRequired);
    await reconnect;

    const replay = ws2.sentAs<{
      command: string;
      args: Record<string, unknown>;
      message_id: string;
    }>(0);
    expect(replay.command).toBe("auth/login");
    expect(replay.args).toEqual({ token: "in-mem-tok" });

    // No second prompt — onAuthRequired was only called for the first
    // (pre-login) connect.
    expect(onAuthRequired).toHaveBeenCalledTimes(1);
  });

  it("ready parks until the next successful connect+auth after a disconnect", async () => {
    // Without this contract, any caller that awaits ``api.ready``
    // during the reconnect-backoff window resumes against the closed
    // socket and immediately hits "WebSocket not connected".
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfo);
    await pending;
    await api.ready; // resolves immediately — no auth required.

    // Drop the socket. ``ready`` should now be a fresh pending
    // promise — anyone awaiting it parks until the reconnect lands.
    ws.close();

    let resolved = false;
    void api.ready.then(() => {
      resolved = true;
    });
    // Yield twice so any spurious resolution would have flushed.
    await Promise.resolve();
    await Promise.resolve();
    expect(resolved).toBe(false);

    // Reconnect; ``ready`` resolves only after the new serverinfo.
    const second = api.connect();
    const ws2 = MockWebSocket.latest();
    ws2.open();
    ws2.receive(serverInfo);
    await second;
    await api.ready;
    expect(resolved).toBe(true);
  });

  it("logout clears the stored token even when the request fails", async () => {
    // The intent of ``logout`` is "sign me out of this browser" — a
    // backend hiccup (network blip, internal_error) shouldn't strand
    // the token in localStorage where the next reconnect would
    // happily replay it. The ``finally`` block in ``logout()`` is the
    // contract we're pinning here.
    stubLocalStorage({
      "esphome.auth-token": JSON.stringify({
        token: "tok",
        expires_at: 1_700_000_000,
      }),
    });
    const api = makeApi();
    const pending = api.connect();
    const ws = MockWebSocket.latest();
    ws.open();
    ws.receive(serverInfoAuthRequired);
    await pending;

    const replay = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: replay.message_id,
      result: { token: "tok", expires_at: 1_800_000_000 },
    });
    await api.ready;

    const logoutPromise = api.logout();
    const sent = ws.sentAs<{ command: string; message_id: string }>(1);
    expect(sent.command).toBe("auth/logout");
    ws.receive({
      message_id: sent.message_id,
      error_code: "internal_error",
      details: "boom",
    });

    await expect(logoutPromise).rejects.toBeInstanceOf(APIError);
    // Local state cleared regardless of the rejection.
    expect(localStorage.getItem("esphome.auth-token")).toBeNull();
  });
});

describe("ESPHomeAPI — automations catalog", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("sends ``automations/get_triggers`` and returns the list as-is", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getAutomationTriggers();
    const sent = ws.sentAs<{ command: string; args?: Record<string, unknown> }>(0);

    expect(sent.command).toBe("automations/get_triggers");
    // ``sendCommand`` strips an empty args object from the wire
    // payload entirely (see esphome-api.ts: ``if (args &&
    // Object.keys(args).length > 0)``). Confirm no args are sent
    // so the backend's default platform / board path runs.
    expect("args" in sent).toBe(false);

    const triggers = [
      {
        id: "on_boot",
        name: "On Boot",
        description: "",
        docs_url: "",
        applies_to: [],
        is_device_level: true,
        config_entries: [],
      },
    ];
    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: triggers,
    });
    await expect(pending).resolves.toEqual(triggers);
  });

  it("forwards platform and board_id when provided so per-platform defaults are pre-resolved", async () => {
    // The backend uses ``platform`` / ``board_id`` to bake out any
    // ``cv.SplitDefault`` defaults on the trigger-parameter schemas
    // (same mechanism as ``getComponent``). The helper must forward
    // them as snake_case ``board_id`` on the wire — TypeScript camel
    // case at the call site, Python snake_case across the
    // protocol.
    const api = makeApi();
    const ws = await connect(api);

    void api.getAutomationTriggers("esp32", "esp32-s3-devkitc-1").catch(() => {});
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);
    expect(sent.args).toEqual({
      platform: "esp32",
      board_id: "esp32-s3-devkitc-1",
    });
  });

  it("sends ``automations/get_actions`` and returns the list", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getAutomationActions("esp32");
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);
    expect(sent.command).toBe("automations/get_actions");
    expect(sent.args).toEqual({ platform: "esp32" });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: [],
    });
    await expect(pending).resolves.toEqual([]);
  });

  it("sends ``automations/get_conditions`` and returns the list", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getAutomationConditions();
    const sent = ws.sentAs<{ command: string }>(0);
    expect(sent.command).toBe("automations/get_conditions");

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: [],
    });
    await expect(pending).resolves.toEqual([]);
  });

  it("sends ``automations/get_light_effects`` and returns the list", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getLightEffects();
    const sent = ws.sentAs<{ command: string }>(0);
    expect(sent.command).toBe("automations/get_light_effects");

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: [],
    });
    await expect(pending).resolves.toEqual([]);
  });

  it("sends ``automations/get_available`` with the YAML path and returns the context payload", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getAvailableAutomations("kitchen.yaml");
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("automations/get_available");
    expect(sent.args).toEqual({ configuration: "kitchen.yaml" });

    const payload = {
      triggers: [],
      actions: [],
      conditions: [],
      scripts: [{ id: "morning_alarm", parameters: [{ name: "hour", type: "int" }] }],
      devices: [
        { component_id: "switch.gpio", id: "kitchen_relay", name: "Kitchen Relay" },
      ],
    };
    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: payload,
    });
    await expect(pending).resolves.toEqual(payload);
  });
});

describe("ESPHomeAPI — getComponentBodies", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("sends ``components/get_component_bodies`` with the requested ids", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getComponentBodies(["wifi", "api"]);
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("components/get_component_bodies");
    expect(sent.args).toEqual({ component_ids: ["wifi", "api"] });

    // Wire shape: a field holding its default is not sent, so a component
    // with no fields arrives without 'config_entries'.
    const entries = [{ key: "fast_connect", type: "boolean", label: "Fast Connect" }];
    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: {
        wifi: { id: "wifi", name: "Wi-Fi", config_entries: entries },
        api: { id: "api", name: "API" },
      },
    });
    await expect(pending).resolves.toEqual({
      wifi: { id: "wifi", name: "Wi-Fi", config_entries: entries },
      api: { id: "api", name: "API", config_entries: [] },
    });
  });

  it("forwards platform / board_id as snake_case when provided", async () => {
    const api = makeApi();
    const ws = await connect(api);

    void api.getComponentBodies(["wifi"], "esp32", "esp32-s3-devkitc-1").catch(() => {});
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);
    expect(sent.args).toEqual({
      component_ids: ["wifi"],
      platform: "esp32",
      board_id: "esp32-s3-devkitc-1",
    });
  });

  it("omits platform / board_id when not provided so the backend's default path runs", async () => {
    const api = makeApi();
    const ws = await connect(api);

    void api.getComponentBodies(["wifi"]).catch(() => {});
    const sent = ws.sentAs<{ args: Record<string, unknown> }>(0);
    expect(sent.args).toEqual({ component_ids: ["wifi"] });
    expect("platform" in sent.args).toBe(false);
    expect("board_id" in sent.args).toBe(false);
  });

  it("short-circuits on an empty id list without touching the socket", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const result = await api.getComponentBodies([]);
    expect(result).toEqual({});
    expect(ws.sent).toHaveLength(0);
  });
});

describe("ESPHomeAPI — getAvailableAutomations", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("backfills config_entries on rows and parameters on scripts the wire omitted", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getAvailableAutomations("kitchen.yaml");
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);
    expect(sent.command).toBe("automations/get_available");
    expect(sent.args).toEqual({ configuration: "kitchen.yaml" });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: {
        triggers: [{ id: "on_boot", name: "On Boot", description: "", docs_url: "" }],
        actions: [],
        conditions: [],
        scripts: [
          { id: "blink" },
          { id: "fade", parameters: [{ name: "ms", type: "int" }] },
        ],
        devices: [{ component_id: "wifi", id: "wifi" }],
      },
    });
    const result = await pending;
    expect(result.triggers[0].config_entries).toEqual([]);
    expect(result.scripts).toEqual([
      { id: "blink", parameters: [] },
      { id: "fade", parameters: [{ name: "ms", type: "int" }] },
    ]);
    expect(result.devices).toEqual([{ component_id: "wifi", id: "wifi" }]);
  });
});

describe("ESPHomeAPI — getAutomationBodies", () => {
  type Sent = { message_id: string; args: { refs: unknown[] } };
  const a = { type: "actions", id: "a" } as const;
  const b = { type: "actions", id: "b" } as const;

  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("backfills config_entries on a body the wire sent without one", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const refs = [
      { type: "actions" as const, id: "delay" },
      { type: "actions" as const, id: "logger.log" },
    ];
    const pending = api.getAutomationBodies(refs);
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);
    expect(sent.command).toBe("automations/get_bodies");
    expect(sent.args).toEqual({ refs });

    const entries = [{ key: "format", type: "string", label: "Format" }];
    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: {
        bodies: {
          "actions/delay": { id: "delay", name: "Delay", domain: "core" },
          "actions/logger.log": {
            id: "logger.log",
            name: "Log",
            config_entries: entries,
          },
        },
        remaining: [],
      },
    });
    await expect(pending).resolves.toEqual({
      "actions/delay": { id: "delay", name: "Delay", domain: "core", config_entries: [] },
      "actions/logger.log": { id: "logger.log", name: "Log", config_entries: entries },
    });
  });

  it("short-circuits on an empty ref list without touching the socket", async () => {
    const api = makeApi();
    const ws = await connect(api);

    expect(await api.getAutomationBodies([])).toEqual({});
    expect(ws.sent).toHaveLength(0);
  });

  it("re-requests ``remaining`` until every page is in", async () => {
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.getAutomationBodies([a, b]);
    const first = ws.sentAs<Sent>(0);
    expect(first.args.refs).toEqual([a, b]);
    ws.receive({
      message_id: first.message_id,
      result: { bodies: { "actions/a": { id: "a" } }, remaining: [b] },
    });
    await vi.waitFor(() => expect(ws.sent).toHaveLength(2));
    const second = ws.sentAs<Sent>(1);
    expect(second.args.refs).toEqual([b]);
    ws.receive({
      message_id: second.message_id,
      result: { bodies: { "actions/b": { id: "b" } }, remaining: [] },
    });
    expect(Object.keys(await pending)).toEqual(["actions/a", "actions/b"]);
  });

  it("stops and warns when a page makes no progress", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = makeApi();
    const ws = await connect(api);
    const pending = api.getAutomationBodies([a, b]);
    ws.receive({
      message_id: ws.sentAs<Sent>(0).message_id,
      result: { bodies: {}, remaining: [a, b] },
    });
    expect(await pending).toEqual({});
    expect(ws.sent).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("no progress"), [a, b]);
    warn.mockRestore();
  });
});

describe("ESPHomeAPI — getCompatibleBoards", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("sends ``boards/get_compatible_boards`` with board_id and hydrates the slim results", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getCompatibleBoards("generic-esp32c3");
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: Record<string, unknown>;
    }>(0);

    expect(sent.command).toBe("boards/get_compatible_boards");
    expect(sent.args).toEqual({ board_id: "generic-esp32c3" });

    // Same slim PagedBoardsResponse envelope as getBoards: the index
    // entries carry id/name/description/manufacturer/esphome/tags/images/
    // is_generic (what the picker renders), but omit the body-only fields
    // (hardware/pins/...) that hydrateBoard re-defaults.
    ws.receive({
      message_id: sent.message_id,
      result: {
        total: 2,
        offset: 0,
        limit: 2,
        boards: [
          {
            id: "seeed-xiao-esp32c3",
            name: "Seeed XIAO ESP32-C3",
            description: "Compact dev board",
            manufacturer: "Seeed",
            esphome: {
              platform: "esp32",
              board: "esp32-c3-devkitm-1",
              variant: "esp32c3",
            },
            tags: ["compact"],
            images: ["https://example.com/xiao.png"],
            is_generic: false,
          },
          {
            id: "generic-esp32c3",
            name: "Generic ESP32-C3",
            description: "Generic fallback",
            manufacturer: "Generic",
            esphome: {
              platform: "esp32",
              board: "esp32-c3-devkitm-1",
              variant: "esp32c3",
            },
            is_generic: true,
          },
        ],
      },
    });

    const boards = await pending;
    expect(boards.map((b) => b.id)).toEqual(["seeed-xiao-esp32c3", "generic-esp32c3"]);
    // Slim fields the picker renders survive hydration.
    expect(boards[0].manufacturer).toBe("Seeed");
    expect(boards[0].images).toEqual(["https://example.com/xiao.png"]);
    expect(boards[1].is_generic).toBe(true);
    // Body-only fields the slim entry omits hydrate to defaults.
    expect(boards[0].pins).toEqual([]);
    expect(boards[0].hardware.flash_size).toBeNull();
  });

  it("returns an empty list when the backend has no siblings", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.getCompatibleBoards("m5stack-cores3");
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      result: { total: 0, offset: 0, limit: 0, boards: [] },
    });

    await expect(pending).resolves.toEqual([]);
  });
});

describe("ESPHomeAPI — automations parse / upsert / delete", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("sends ``automations/parse`` and returns the structured ParsedAutomation list", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.parseDeviceAutomations("kitchen.yaml");
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("automations/parse");
    expect(sent.args).toEqual({ configuration: "kitchen.yaml" });

    const parsed = [
      {
        location: { kind: "device_on", trigger: "on_boot" },
        label: "On boot",
        automation: {
          trigger_id: "on_boot",
          trigger_params: {},
          actions: [{ action_id: "logger.log", params: { message: "hi" } }],
        },
        from_line: 2,
        to_line: 5,
        raw_yaml: "on_boot:\n  then:\n    - logger.log: hi\n",
      },
    ];
    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: parsed,
    });
    await expect(pending).resolves.toEqual(parsed);
  });

  it("sends ``automations/upsert`` with configuration / automation / location and returns a YamlDiff", async () => {
    // The whole tree + the location locator round-trip together so
    // the backend writer can produce a splice anchored at the right
    // YAML range. Pin that the helper preserves the tree's shape
    // verbatim (no key-mangling) so the structured editor's
    // representation lines up with the backend dataclass.
    const api = makeApi();
    const ws = await connect(api);

    const automation = {
      trigger_id: "on_press",
      trigger_params: {},
      actions: [{ action_id: "switch.toggle", params: { id: "my_switch" } }],
    };
    const location = {
      kind: "component_on" as const,
      component_id: "boot_button",
      trigger: "on_press",
    };

    const pending = api.upsertAutomation("kitchen.yaml", automation, location);
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("automations/upsert");
    expect(sent.args).toEqual({
      configuration: "kitchen.yaml",
      automation,
      location,
    });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: {
        yaml_diff: {
          fromLine: 12,
          toLine: 14,
          replacement: "on_press:\n  then:\n    - switch.toggle: my_switch\n",
        },
      },
    });
    await expect(pending).resolves.toEqual({
      yaml_diff: {
        fromLine: 12,
        toLine: 14,
        replacement: "on_press:\n  then:\n    - switch.toggle: my_switch\n",
      },
    });
  });

  it("sends ``automations/delete`` with the location locator", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const location = { kind: "script" as const, id: "morning_alarm" };
    const pending = api.deleteAutomation("kitchen.yaml", location);
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("automations/delete");
    expect(sent.args).toEqual({ configuration: "kitchen.yaml", location });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: { yaml_diff: { fromLine: 30, toLine: 38, replacement: "" } },
    });
    await expect(pending).resolves.toEqual({
      yaml_diff: { fromLine: 30, toLine: 38, replacement: "" },
    });
  });

  it("sends ``editor/migrate_config`` with the draft content", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.migrateConfig("api:\n  services: []\n");
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("editor/migrate_config");
    expect(sent.args).toEqual({ content: "api:\n  services: []\n" });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: { yaml_diff: null, changes: [] },
    });
    await expect(pending).resolves.toEqual({ yaml_diff: null, changes: [] });
  });

  it("propagates backend INVALID_ARGS as an APIError so the editor can surface a typed parse error", async () => {
    // Unknown action / condition ids inside an existing YAML are
    // a parse failure the editor must show as "this automation
    // has a non-catalog action — edit raw YAML" rather than
    // best-effort-rebuild. Pin that the typed APIError shape
    // round-trips.
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.parseDeviceAutomations("broken.yaml");
    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      error_code: "invalid_args",
      details: "unknown action: switch.not_a_real_action",
    });
    await expect(pending).rejects.toBeInstanceOf(APIError);
  });
});

describe("ESPHomeAPI — setDeviceLabelsBulk", () => {
  beforeEach(() => {
    installMockWebSocket();
  });
  afterEach(() => {
    uninstallMockWebSocket();
  });

  it("sends ``devices/set_labels_bulk`` and maps labelIds to label_ids", async () => {
    // Pin the camelCase → snake_case key transform inside
    // ``updates.map(...)``. A future refactor that drops the map
    // and spreads ``updates`` straight through would break the
    // backend contract silently because the dialog-side tests
    // only exercise ``computeUpdates()``'s in-memory shape.
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.setDeviceLabelsBulk([
      { configuration: "kitchen.yaml", labelIds: ["lbl-a"] },
      { configuration: "garage.yaml", labelIds: [] },
    ]);
    const sent = ws.sentAs<{ command: string; args: Record<string, unknown> }>(0);

    expect(sent.command).toBe("devices/set_labels_bulk");
    expect(sent.args).toEqual({
      updates: [
        { configuration: "kitchen.yaml", label_ids: ["lbl-a"] },
        { configuration: "garage.yaml", label_ids: [] },
      ],
    });

    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: [
        { configuration: "kitchen.yaml", success: true },
        { configuration: "garage.yaml", success: true },
      ],
    });
    await expect(pending).resolves.toEqual([
      { configuration: "kitchen.yaml", success: true },
      { configuration: "garage.yaml", success: true },
    ]);
  });

  it("forwards per-entry failures from the backend response", async () => {
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.setDeviceLabelsBulk([
      { configuration: "kitchen.yaml", labelIds: ["lbl-a"] },
    ]);
    ws.receive({
      message_id: ws.sentAs<{ message_id: string }>(0).message_id,
      result: [
        {
          configuration: "kitchen.yaml",
          success: false,
          error: "unknown label id: lbl-a",
        },
      ],
    });
    await expect(pending).resolves.toEqual([
      { configuration: "kitchen.yaml", success: false, error: "unknown label id: lbl-a" },
    ]);
  });
});

describe("ESPHomeAPI — firmware download (HTTP)", () => {
  afterEach(() => {
    uninstallMockWebSocket();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("mints a download token over the WebSocket", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.firmwareDownloadToken("kitchen.yaml", "firmware.elf");
    const sent = ws.sentAs<{ command: string; message_id: string; args: unknown }>(0);
    expect(sent.command).toBe("firmware/download_token");
    expect(sent.args).toEqual({ configuration: "kitchen.yaml", file: "firmware.elf" });
    ws.receive({
      message_id: sent.message_id,
      result: { token: "tok-123", filename: "kitchen-firmware.elf" },
    });

    await expect(pending).resolves.toEqual({
      token: "tok-123",
      filename: "kitchen-firmware.elf",
    });
  });

  it("builds a base-path-aware, token-encoded URL and passes the filename through", async () => {
    const api = makeApi();
    vi.spyOn(api, "firmwareDownloadToken").mockResolvedValue({
      token: "a b/c+d",
      filename: "kitchen-firmware.elf",
    });

    const result = await api.firmwareDownloadUrl("kitchen.yaml", "firmware.elf");

    expect(api.firmwareDownloadToken).toHaveBeenCalledWith(
      "kitchen.yaml",
      "firmware.elf"
    );
    expect(result).toEqual({
      url: "/api/firmware/download?token=a%20b%2Fc%2Bd",
      filename: "kitchen-firmware.elf",
    });
  });

  it("passes the served file's md5 through with the download URL", async () => {
    const api = makeApi();
    vi.spyOn(api, "firmwareDownloadToken").mockResolvedValue({
      token: "t",
      filename: "kitchen-firmware.factory.bin",
      md5: "d41d8cd98f00b204e9800998ecf8427e",
    });

    const result = await api.firmwareDownloadUrl("kitchen.yaml", "firmware.factory.bin");

    expect(result.md5).toBe("d41d8cd98f00b204e9800998ecf8427e");
  });

  it("fetches the bytes for Web Serial flashing", async () => {
    const api = makeApi();
    vi.spyOn(api, "firmwareDownloadUrl").mockResolvedValue({
      url: "/api/firmware/download?token=t",
      filename: "kitchen-firmware.factory.bin",
    });
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const fetchFn = vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes }));
    vi.stubGlobal("fetch", fetchFn);

    const result = await api.firmwareDownloadBytes(
      "kitchen.yaml",
      "firmware.factory.bin"
    );

    expect(fetchFn).toHaveBeenCalledWith("/api/firmware/download?token=t");
    expect(result).toBe(bytes);
  });

  it("throws when the byte fetch responds non-ok", async () => {
    const api = makeApi();
    vi.spyOn(api, "firmwareDownloadUrl").mockResolvedValue({
      url: "/api/firmware/download?token=t",
      filename: "kitchen-missing.bin",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 404 }))
    );

    await expect(
      api.firmwareDownloadBytes("kitchen.yaml", "missing.bin")
    ).rejects.toThrow(/404/);
  });
});

describe("ESPHomeAPI — firmware repository", () => {
  afterEach(() => {
    uninstallMockWebSocket();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("downloads an authenticated repository attachment and honors its filename", async () => {
    const api = makeApi();
    Object.assign(api, { _authToken: "stored-session-token" });
    const blob = new Blob(["yaml content"], { type: "text/yaml" });
    const fetchFn = vi.fn(async () => ({
      ok: true,
      headers: { get: () => 'attachment; filename="kitchen-1.0.0.yaml"' },
      blob: async () => blob,
    }));
    vi.stubGlobal("fetch", fetchFn);

    const result = await api.firmwareRepositoryDownload("kitchen", "1.0.0", "yaml");

    expect(fetchFn).toHaveBeenCalledWith(
      "/api/firmware_repository/download?device=kitchen&version=1.0.0&file=yaml",
      { headers: { Authorization: "Bearer stored-session-token" } }
    );
    expect(result).toEqual({ blob, filename: "kitchen-1.0.0.yaml" });
  });

  it("uses the variant endpoint when downloading an OTA or factory file", async () => {
    const api = makeApi();
    Object.assign(api, { _authToken: "stored-session-token" });
    const blob = new Blob(["factory firmware"]);
    const fetchFn = vi.fn(async () => ({
      ok: true,
      headers: { get: () => 'attachment; filename="kitchen-1.0.0.factory"' },
      blob: async () => blob,
    }));
    vi.stubGlobal("fetch", fetchFn);

    const result = await api.firmwareRepositoryDownload(
      "kitchen",
      "1.0.0",
      "bin",
      "factory"
    );

    expect(fetchFn).toHaveBeenCalledWith(
      "/api/firmware_repository/download?device=kitchen&version=1.0.0&file=factory",
      { headers: { Authorization: "Bearer stored-session-token" } }
    );
    expect(result).toEqual({ blob, filename: "kitchen-1.0.0.factory" });
  });

  it("uses the variant checksum endpoint and filename", async () => {
    const api = makeApi();
    const blob = new Blob(["factory checksum"]);
    const fetchFn = vi.fn(async () => ({
      ok: true,
      headers: { get: () => null },
      blob: async () => blob,
    }));
    vi.stubGlobal("fetch", fetchFn);

    const result = await api.firmwareRepositoryDownload(
      "kitchen",
      "1.0.0",
      "md5",
      "factory"
    );

    expect(fetchFn).toHaveBeenCalledWith(
      "/api/firmware_repository/download?device=kitchen&version=1.0.0&file=factory-md5",
      undefined
    );
    expect(result).toEqual({ blob, filename: "kitchen-1.0.0-factory.md5" });
  });

  it("lists repository records", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.firmwareRepositoryList();
    const sent = ws.sentAs<{ command: string; message_id: string }>(0);
    expect(sent.command).toBe("firmware_repository/list");
    ws.receive({ message_id: sent.message_id, result: [] });

    await expect(pending).resolves.toEqual([]);
  });

  it("lists, creates, and deletes firmware repository access tokens", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);

    const listing = api.firmwareRepositoryAccessTokens();
    const listCommand = ws.sentAs<{ command: string; message_id: string }>(0);
    expect(listCommand.command).toBe("config/list_firmware_repository_tokens");
    const tokenInfo = {
      id: "token-id",
      name: "Kitchen",
      last_four: "a1b2",
      created_at: "2026-11-09T12:00:00Z",
    };
    ws.receive({ message_id: listCommand.message_id, result: [tokenInfo] });
    await expect(listing).resolves.toEqual([tokenInfo]);

    const creating = api.firmwareRepositoryAddAccessToken("Kitchen");
    const addCommand = ws.sentAs<{
      command: string;
      message_id: string;
      args: unknown;
    }>(1);
    expect(addCommand.command).toBe("config/add_firmware_repository_token");
    expect(addCommand.args).toEqual({ name: "Kitchen" });
    const created = { ...tokenInfo, token: "one-time-secret" };
    ws.receive({ message_id: addCommand.message_id, result: created });
    await expect(creating).resolves.toEqual(created);

    const deleting = api.firmwareRepositoryDeleteAccessToken("token-id");
    const deleteCommand = ws.sentAs<{
      command: string;
      message_id: string;
      args: unknown;
    }>(2);
    expect(deleteCommand.command).toBe("config/delete_firmware_repository_token");
    expect(deleteCommand.args).toEqual({ token_id: "token-id" });
    ws.receive({ message_id: deleteCommand.message_id, result: {} });
    await expect(deleting).resolves.toBeUndefined();
  });

  it("rejects a missing firmware repository summary with a validation code", async () => {
    const api = makeApi();

    await expect(
      api.firmwareRepositorySave("kitchen.yaml", { summary: "  " })
    ).rejects.toMatchObject({
      name: "ClientValidationError",
      errorCode: "firmware_repository_summary_required",
    } satisfies Partial<ClientValidationError>);
  });

  it("saves the compiled firmware for a configuration", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.firmwareRepositorySave("kitchen.yaml", {
      summary: "  Stable release  ",
      release_url: "  https://example.com/releases/1.0.0  ",
    });
    const sent = ws.sentAs<{
      command: string;
      message_id: string;
      args: unknown;
    }>(0);
    expect(sent.command).toBe("firmware_repository/save");
    expect(sent.args).toEqual({
      configuration: "kitchen.yaml",
      summary: "Stable release",
      release_url: "https://example.com/releases/1.0.0",
    });
    const record = {
      device: "kitchen",
      version: "1.0.0",
      status: "saved",
      yaml: "kitchen/1.0.0.yaml",
      bin: "kitchen/1.0.0.bin",
      md5: "0123456789abcdef0123456789abcdef",
      chip_family: "ESP32-C3",
      saved_at: "2026-11-08T00:00:00Z",
    };
    ws.receive({ message_id: sent.message_id, result: record });

    await expect(pending).resolves.toEqual(record);
  });

  it("publishes and deletes a selected version", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);

    const publishing = api.firmwareRepositoryPublish("kitchen", "1.0.0");
    const publishCommand = ws.sentAs<{
      command: string;
      message_id: string;
      args: unknown;
    }>(0);
    expect(publishCommand.command).toBe("firmware_repository/publish");
    expect(publishCommand.args).toEqual({ device: "kitchen", version: "1.0.0" });
    ws.receive({
      message_id: publishCommand.message_id,
      result: { device: "kitchen", version: "1.0.0", status: "published" },
    });
    await expect(publishing).resolves.toMatchObject({ status: "published" });

    const deleting = api.firmwareRepositoryDelete("kitchen", "1.0.0");
    const deleteCommand = ws.sentAs<{
      command: string;
      message_id: string;
      args: unknown;
    }>(1);
    expect(deleteCommand.command).toBe("firmware_repository/delete");
    expect(deleteCommand.args).toEqual({ device: "kitchen", version: "1.0.0" });
    ws.receive({ message_id: deleteCommand.message_id, result: null });
    await expect(deleting).resolves.toBeUndefined();
  });
});

describe("ESPHomeAPI — import bundle upload (HTTP)", () => {
  const IMPORTED = {
    status: "imported",
    configuration: "device.yaml",
    conflicts: [],
    written: ["device.yaml"],
    kept: [],
    has_secrets: false,
    esphome_version: "2026.6.0",
  };

  afterEach(() => {
    uninstallMockWebSocket();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Mint the upload token the inlined WS command expects, so the POST proceeds.
  async function upload(
    api: ESPHomeAPI,
    ws: MockWebSocket,
    file: Blob,
    overwrite?: string[]
  ): ReturnType<ESPHomeAPI["importBundleUpload"]> {
    const pending = api.importBundleUpload(file, overwrite);
    const sent = ws.sentAs<{ command: string; message_id: string }>(0);
    expect(sent.command).toBe("devices/import_bundle_token");
    ws.receive({ message_id: sent.message_id, result: { token: "a b/c" } });
    return pending;
  }

  it("mints a token over the WS then POSTs the file (detect pass)", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => IMPORTED }));
    vi.stubGlobal("fetch", fetchFn);
    const file = new File([new Uint8Array([1, 2, 3])], "device.esphomebundle.tar.gz");

    const result = await upload(api, ws, file);

    expect(result).toEqual(IMPORTED);
    // token is URL-encoded and no mode/overwrite params on the detect pass.
    expect(fetchFn).toHaveBeenCalledWith("/api/devices/import_bundle?token=a+b%2Fc", {
      method: "POST",
      body: file,
    });
  });

  it("adds mode=resolve and a repeated overwrite param per path", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => IMPORTED }));
    vi.stubGlobal("fetch", fetchFn);
    const file = new File([new Uint8Array([1])], "device.esphomebundle.tar.gz");

    await upload(api, ws, file, ["device.yaml", "common/wifi.yaml"]);

    expect(fetchFn).toHaveBeenCalledWith(
      "/api/devices/import_bundle?token=a+b%2Fc&mode=resolve&overwrite=device.yaml&overwrite=common%2Fwifi.yaml",
      { method: "POST", body: file }
    );
  });

  it("emits mode=resolve with no overwrite params for an empty resolve (keep all)", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => IMPORTED }));
    vi.stubGlobal("fetch", fetchFn);
    const file = new File([new Uint8Array([1])], "device.esphomebundle.tar.gz");

    await upload(api, ws, file, []);

    expect(fetchFn).toHaveBeenCalledWith(
      "/api/devices/import_bundle?token=a+b%2Fc&mode=resolve",
      { method: "POST", body: file }
    );
  });

  it("surfaces the server's {error_code, details} on a non-OK JSON response", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 400,
        statusText: "Bad Request",
        json: async () => ({
          error_code: "invalid_args",
          details: "Not a valid ESPHome bundle",
        }),
      }))
    );
    const file = new File([new Uint8Array([1])], "device.esphomebundle.tar.gz");

    await expect(upload(api, ws, file)).rejects.toThrow("Not a valid ESPHome bundle");
  });

  it("falls back to status + statusText when the error body isn't JSON (e.g. a 413)", async () => {
    installMockWebSocket();
    const api = makeApi();
    const ws = await connect(api);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 413,
        statusText: "Request Entity Too Large",
        json: async () => {
          throw new Error("not json");
        },
      }))
    );
    const file = new File([new Uint8Array([1])], "device.esphomebundle.tar.gz");

    await expect(upload(api, ws, file)).rejects.toThrow(/413 Request Entity Too Large/);
  });
});

describe("ESPHomeAPI — console-debug redaction", () => {
  beforeEach(() => {
    installMockWebSocket();
    stubLocalStorage();
  });
  afterEach(() => {
    uninstallMockWebSocket();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const debugText = (spy: ReturnType<typeof vi.spyOn>): string =>
    spy.mock.calls.map((c) => JSON.stringify(c)).join("\n");

  it("redacts the password in a logged auth/login frame", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.login({ username: "admin", password: "hunter2" });
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      result: { token: "t", expires_at: 1 },
    });
    await pending;

    const text = debugText(debugSpy);
    expect(text).not.toContain("hunter2");
    expect(text).toContain("<redacted>");
  });

  it("redacts the fresh token in a received auth/login result", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.login({ token: "old-token" });
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      result: { token: "fresh-secret-token", expires_at: 9999 },
    });
    await pending;

    // The result-bearing response has no ``command`` field, so the
    // redactor must spot the nested ``result.token``.
    const text = debugText(debugSpy);
    expect(text).not.toContain("fresh-secret-token");
    expect(text).toContain("<redacted>");
  });

  it("leaves non-auth command traffic untouched", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.sendCommand("ping", { foo: "bar" });
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({ message_id: sent.message_id, result: { ok: true } });
    await pending;

    const text = debugText(debugSpy);
    expect(text).toContain("bar");
    expect(text).not.toContain("<redacted>");
  });

  it("redacts the value of a config/set_secret frame (but sends it on the wire)", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.setSecret("api_key", "topsecretvalue", false);
    const sent = ws.sentAs<{ args: { value: string }; message_id: string }>(0);
    ws.receive({ message_id: sent.message_id, result: { created: true } });
    await pending;

    // The real value must reach the backend on the wire...
    expect(sent.args.value).toBe("topsecretvalue");
    // ...but never appear in the debug log.
    const text = debugText(debugSpy);
    expect(text).not.toContain("topsecretvalue");
    expect(text).toContain("<redacted>");
  });

  it("redacts the pairing_key of a request_pair frame (but sends it on the wire)", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const api = makeApi();
    const ws = await connect(api);

    const pending = api.requestRemoteBuildPair({
      hostname: "buildbox.local",
      port: 6055,
      pin_sha256: "abc123",
      receiver_label: "buildbox",
      offloader_label: "ha-green",
      pairing_key: "ABCD-EFGH-JKMN-PQRS",
    });
    const sent = ws.sentAs<{ args: { pairing_key: string }; message_id: string }>(0);
    ws.receive({ message_id: sent.message_id, result: { pin_sha256: "abc123" } });
    await pending;

    // The key must reach the backend on the wire...
    expect(sent.args.pairing_key).toBe("ABCD-EFGH-JKMN-PQRS");
    // ...but never appear in the debug log.
    const text = debugText(debugSpy);
    expect(text).not.toContain("ABCD-EFGH-JKMN-PQRS");
    expect(text).toContain("<redacted>");
  });
});

describe("ESPHomeAPI — liveness (heartbeat + network events)", () => {
  beforeEach(() => {
    installMockWebSocket();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    uninstallMockWebSocket();
  });

  it("sends a ping after an idle interval", async () => {
    const api = makeApi();
    const ws = await connect(api);
    await vi.advanceTimersByTimeAsync(15000);
    const sent = ws.sentAs<{ command: string }>(0);
    expect(sent.command).toBe("ping");
  });

  it("suppresses the ping when a frame arrived within the interval", async () => {
    const api = makeApi();
    const ws = await connect(api);
    await vi.advanceTimersByTimeAsync(10000);
    // Any received frame counts as liveness, even an unroutable one.
    ws.receive({ message_id: "nope", event: "output", data: "x" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(ws.sent).toHaveLength(0);
  });

  it("closes the socket and disconnects when the ping gets no reply", async () => {
    const api = makeApi();
    const onDisconnected = vi.fn();
    api.onDisconnected = onDisconnected;
    const ws = await connect(api);
    await vi.advanceTimersByTimeAsync(15000);
    expect(ws.sentAs<{ command: string }>(0).command).toBe("ping");
    await vi.advanceTimersByTimeAsync(15000);
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    expect(api.connected).toBe(false);
    expect(onDisconnected).toHaveBeenCalledTimes(1);
  });

  it("keeps the socket open when the ping is answered", async () => {
    const api = makeApi();
    const ws = await connect(api);
    await vi.advanceTimersByTimeAsync(15000);
    const sent = ws.sentAs<{ command: string; message_id: string }>(0);
    ws.receive({ message_id: sent.message_id, result: { pong: true } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(ws.readyState).toBe(MockWebSocket.OPEN);
    expect(api.connected).toBe(true);
  });

  it("keeps the socket open when the ping is rejected by the auth gate", async () => {
    // An error frame is still a reply; the link is alive, and only
    // silence may force-close the socket.
    const api = makeApi();
    const ws = await connect(api);
    await vi.advanceTimersByTimeAsync(15000);
    const sent = ws.sentAs<{ message_id: string }>(0);
    ws.receive({
      message_id: sent.message_id,
      error_code: "not_authenticated",
      details: "auth required",
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(ws.readyState).toBe(MockWebSocket.OPEN);
    expect(api.connected).toBe(true);
  });

  it("closes the socket on the window offline event", async () => {
    const api = makeApi();
    const onDisconnected = vi.fn();
    api.onDisconnected = onDisconnected;
    const ws = await connect(api);
    fireWindowEvent("offline");
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    expect(onDisconnected).toHaveBeenCalledTimes(1);
  });

  it("reconnects immediately on the window online event", async () => {
    const api = makeApi();
    const ws = await connect(api);
    ws.close();
    // The backoff timer is pending; online preempts it.
    expect(MockWebSocket.instances).toHaveLength(1);
    fireWindowEvent("online");
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it("removes the network listeners on intentional disconnect", async () => {
    const api = makeApi();
    await connect(api);
    api.disconnect();
    expect(() => fireWindowEvent("online")).toThrow(/no window listeners/);
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it("ignores the online event while already connected", async () => {
    const api = makeApi();
    await connect(api);
    fireWindowEvent("online");
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it("online abandons a connect attempt stalled in CONNECTING", async () => {
    const api = makeApi();
    const ws = await connect(api);
    ws.close();
    await vi.advanceTimersByTimeAsync(1000);
    // The retry fired and its handshake is stalling.
    expect(MockWebSocket.instances).toHaveLength(2);
    const stalled = MockWebSocket.latest();
    expect(stalled.readyState).toBe(MockWebSocket.CONNECTING);
    fireWindowEvent("online");
    expect(stalled.readyState).toBe(MockWebSocket.CLOSED);
    expect(MockWebSocket.instances).toHaveLength(3);
  });

  it("holds retries at the backoff ceiling while the browser reports offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const api = makeApi();
    const ws = await connect(api);
    fireWindowEvent("offline");
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    // No 1s retry storm, but no full suspension either: a
    // false-negative onLine costs one slow cycle, not the loop.
    await vi.advanceTimersByTimeAsync(29000);
    expect(MockWebSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it("skips the heartbeat while the tab is hidden and catches up on the visibility edge", async () => {
    const api = makeApi();
    const ws = await connect(api);
    setDocumentVisibility("hidden");
    await vi.advanceTimersByTimeAsync(60000);
    expect(ws.sent).toHaveLength(0);
    setDocumentVisibility("visible");
    fireDocumentEvent("visibilitychange");
    expect(ws.sentAs<{ command: string }>(0).command).toBe("ping");
  });

  it("parks ready across a drop until the next connection authenticates", async () => {
    // The app shell clears the reconnect indicator from the ready
    // continuation; if this parking regressed, the clear would revert
    // to socket-open timing.
    const api = makeApi();
    const ws = await connect(api);
    await api.ready;

    ws.close();
    let resolved = false;
    void api.ready.then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(resolved).toBe(false);

    // The backoff retry fires at 1s; complete its handshake.
    await vi.advanceTimersByTimeAsync(1);
    const ws2 = MockWebSocket.latest();
    expect(ws2).not.toBe(ws);
    ws2.open();
    ws2.receive(serverInfo);
    await api.ready;
    expect(resolved).toBe(true);
  });

  it("times out a handshake that stalls in CONNECTING", async () => {
    const api = makeApi();
    void api.connect().catch(() => {});
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws = MockWebSocket.latest();
    // No open/ServerInfo ever arrives; the connect timeout force-closes
    // the attempt so the backoff loop keeps going.
    await vi.advanceTimersByTimeAsync(30000);
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    await vi.advanceTimersByTimeAsync(1000);
    expect(MockWebSocket.instances).toHaveLength(2);
  });
});
