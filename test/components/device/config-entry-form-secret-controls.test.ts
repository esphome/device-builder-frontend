/**
 * @vitest-environment happy-dom
 *
 * The form reads whether to offer the field secret controls from the device
 * page's context rather than its own ``configuration``, which the
 * add-component and automation forms never set: on a nested device every one
 * of them must drop the picker.
 */
import { ContextProvider } from "@lit/context";
import { describe, expect, it } from "vitest";

import { mountControlledForm } from "./_config-entry-form-host.js";

import { ConfigEntryType } from "../../../src/api/types/config-entries.js";
import { secretControlsContext } from "../../../src/context/index.js";
import { makeConfigEntry } from "../../util/_make-config-entry.js";

const password = [
  makeConfigEntry({
    key: "password",
    type: ConfigEntryType.SECURE_STRING,
    label: "Password",
  }),
];

async function mountUnder(secretControls: boolean | undefined) {
  const mounted = await mountControlledForm(password, {});
  mounted.form.sectionKey = "wifi";
  if (secretControls === undefined) return mounted;
  const page = document.createElement("div");
  new ContextProvider(page, {
    context: secretControlsContext,
    initialValue: secretControls,
  });
  document.body.appendChild(page);
  page.appendChild(mounted.form);
  await mounted.form.updateComplete;
  return mounted;
}

describe("config-entry-form secret controls", () => {
  it("offers them when no device page provides the context", async () => {
    const { form, ctx } = await mountUnder(undefined);
    expect(ctx().secretControls).toBe(true);
    expect(form.shadowRoot!.querySelector("esphome-secret-picker")).not.toBeNull();
  });

  it("offers them on a top-level device's page", async () => {
    const { ctx } = await mountUnder(true);
    expect(ctx().secretControls).toBe(true);
  });

  it("drops them on a nested device's page, whatever its configuration says", async () => {
    // The add-component form never sets `configuration`; the context still applies.
    const { form, ctx } = await mountUnder(false);
    expect(form.configuration).toBe("");
    expect(ctx().secretControls).toBe(false);
    expect(form.shadowRoot!.querySelector("esphome-secret-picker")).toBeNull();
  });
});
