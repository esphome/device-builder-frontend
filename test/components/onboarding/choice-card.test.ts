/**
 * @vitest-environment happy-dom
 */
import { adoptStyles, html, render } from "lit";
import { expect, it } from "vitest";
import { choiceCardStyles } from "../../../src/components/onboarding/choice-card-styles.js";
import { renderChoiceCard } from "../../../src/components/onboarding/choice-card.js";

it("accents a card's border only while it is selected, badged or not", () => {
  const host = document.createElement("div");
  host.style.cssText =
    "--wa-border-width-s: 1px; --wa-color-surface-border: #cccccc; --esphome-primary: #0000ff";
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  adoptStyles(root, [choiceCardStyles]);
  const card = { title: "", description: "", tabbable: false, onSelect: () => {} };
  render(
    html`
      ${renderChoiceCard({ ...card, selected: true })}
      ${renderChoiceCard({ ...card, selected: true, badge: "Recommended" })}
      ${renderChoiceCard({ ...card, selected: false })}
      ${renderChoiceCard({ ...card, selected: false, badge: "Recommended" })}
    `,
    root
  );

  const borders = [...root.querySelectorAll(".choice-card")].map(
    (el) => getComputedStyle(el).borderTopColor
  );
  expect(borders).toEqual(["#0000ff", "#0000ff", "#cccccc", "#cccccc"]);
});
