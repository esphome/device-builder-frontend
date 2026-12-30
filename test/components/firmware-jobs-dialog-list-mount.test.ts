/**
 * @vitest-environment happy-dom
 *
 * The history list is costly to render and invisible while the dialog is
 * closed, so it must only exist between open() and the end of the hide.
 */
import { describe, expect, it, vi } from "vitest";

import "../_mock-webawesome.js";
vi.mock("../../src/util/notify.js", () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
}));

import { mount } from "../_dom.js";
import { makeFirmwareJob } from "../_make-firmware-job.js";
import type { ConfiguredDevice } from "../../src/api/types/devices.js";
import { JobStatus, JobType } from "../../src/api/types/firmware-jobs.js";
import { ESPHomeFirmwareJobsDialog } from "../../src/components/firmware-jobs-dialog.js";

describe("firmware-jobs-dialog list mounting", () => {
  it("renders no rows while closed, rows while open and hiding, none after hide", async () => {
    const dialog = new ESPHomeFirmwareJobsDialog();
    dialog._jobs = new Map([
      ["a", makeFirmwareJob({ job_id: "a", status: JobStatus.COMPLETED })],
    ]);
    await mount(dialog);
    const rows = () => dialog.shadowRoot!.querySelectorAll("button.job").length;
    expect(rows()).toBe(0);

    dialog.open();
    await dialog.updateComplete;
    expect(rows()).toBe(1);

    dialog.close();
    await dialog.updateComplete;
    expect(rows()).toBe(1);

    dialog
      .shadowRoot!.querySelector("esphome-base-dialog")!
      .dispatchEvent(new CustomEvent("after-hide"));
    await dialog.updateComplete;
    expect(rows()).toBe(0);
  });
});

describe("firmware-jobs-dialog job names", () => {
  it("names a rename's compile after the device being renamed", async () => {
    const dialog = new ESPHomeFirmwareJobsDialog();
    dialog._devices = [
      { name: "desk", friendly_name: "Desk Lamp", configuration: "desk.yaml" },
    ] as ConfiguredDevice[];
    dialog._jobs = new Map([
      ["c1", makeFirmwareJob({ job_id: "c1", configuration: "lamp.yaml" })],
      [
        "r1",
        makeFirmwareJob({
          job_id: "r1",
          job_type: JobType.RENAME,
          configuration: "desk.yaml",
          new_name: "lamp",
          depends_on: "c1",
        }),
      ],
    ]);
    await mount(dialog);
    dialog.open();
    await dialog.updateComplete;

    const names = [...dialog.shadowRoot!.querySelectorAll(".job-name")].map((el) =>
      el.textContent?.trim()
    );
    expect(names.sort()).toEqual(["Desk Lamp", "Desk Lamp (desk → lamp)"]);
  });
});
