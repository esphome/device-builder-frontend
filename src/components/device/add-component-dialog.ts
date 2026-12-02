import { consume } from "@lit/context";
import { mdiArrowLeft, mdiClose, mdiPackageVariantClosed } from "@mdi/js";
import { html, LitElement, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import type { ESPHomeAPI } from "../../api/index.js";
import type { BoardCatalogEntry, FeaturedBundle } from "../../api/types/boards.js";
import type {
  ComponentCatalogEntry,
  ComponentCatalogIndexEntry,
} from "../../api/types/components.js";
import type { LocalizeFunc } from "../../common/localize.js";
import {
  apiContext,
  localizeContext,
  resolvedComponentsContext,
  resolvedPlatformsContext,
} from "../../context/index.js";
import { primaryHeaderDialogStyles } from "../../styles/dialog-chrome.js";
import { fullscreenMobileDialog } from "../../styles/dialog-mobile.js";
import { espHomeStyles } from "../../styles/shared.js";
import { joinActionFieldPath } from "../../util/action-field-path.js";
import { exclusiveBusTarget } from "../../util/bus-availability.js";
import type { BusPrefill } from "../../util/bus-constraint-prefill.js";
import { collectExistingIds } from "../../util/default-component-id.js";
import { DialogOpenController } from "../../util/dialog-open-controller.js";
import {
  buildFeaturedId,
  featuredEntryForId,
  isFeaturedId,
  resolveFeaturedComponentId,
} from "../../util/featured-id.js";
import { fireEvent } from "../../util/fire-event.js";
import { formatApiError } from "../../util/format-api-error.js";
import { withMergedSourcePresence } from "../../util/merged-source-presence.js";
import { notifyError, notifySuccess } from "../../util/notify.js";
import { registerMdiIcons } from "../../util/register-icons.js";
import {
  getCachedCatalogIndex,
  loadCatalog,
} from "../../util/yaml-completion-catalog.js";
import { findAddedSection } from "../../util/yaml-sections.js";
import { parseTopLevelComponents } from "../../util/yaml-serialize.js";
import {
  classReferenceNeedsForm,
  findMissingDependencies,
  liveDependencies,
} from "./add-component-deps.js";
import { chooseExcludeCategories } from "./add-component-dialog-categories.js";
import {
  type DepNavHost,
  type DetourFrame,
  type DetourHost,
  matchesDepDomain,
  navigateToDep,
  popDetour,
} from "./add-component-dialog-dep-nav.js";
import {
  hydrateForSelection,
  type SelectionHost,
} from "./add-component-dialog-selection.js";
import { addComponentDialogStyles } from "./add-component-dialog.styles.js";
import { coerceFields } from "./add-component-form-coerce.js";
import { addFormNeedsUserInput } from "./add-component-form-filter.js";
import { buildInitialValues } from "./add-component-form-seed.js";
import { sectionKeyFromLocation } from "./automation-editor/serialise.js";
import { componentDialogTitle } from "./component-card-category-label.js";
import { resolveComponentId } from "./device-section-config/shortcut-target.js";
import { fireSectionEvent } from "./section-editor.js";

import "@home-assistant/webawesome/dist/components/icon/icon.js";
import "@home-assistant/webawesome/dist/components/spinner/spinner.js";
import "../base-dialog.js";
import "./add-component-form.js";
import type { ESPHomeAddComponentForm } from "./add-component-form.js";
import "./component-catalog.js";
import type { ESPHomeComponentCatalog } from "./component-catalog.js";

/** A block just merged into the YAML, for the post-add lookup. */
interface AddedBlock {
  /** The YAML the merge returned, pinned so a host re-binding `yaml` can't
   *  reorder what the lookup reads. */
  yaml: string;
  /** Catalog id, still in its raw `featured.<board>.<local>` form when the
   *  entry is board-curated; `_selectAndClose` resolves it. */
  componentId: string;
  instanceId?: string;
  /** Action-list field whose "Edit actions" submitted the add; lands on its editor. */
  actionField?: string[] | null;
}

registerMdiIcons({
  close: mdiClose,
  "arrow-left": mdiArrowLeft,
  "package-variant-closed": mdiPackageVariantClosed,
});

@customElement("esphome-add-component-dialog")
export class ESPHomeAddComponentDialog extends LitElement {
  @consume({ context: localizeContext, subscribe: true })
  @state()
  private _localize: LocalizeFunc = (key) => key;

  @consume({ context: apiContext })
  private _api!: ESPHomeAPI;

  @property()
  boardName = "";

  @property()
  configuration = "";

  /** Device's target platform — forwarded to the catalog for default resolution. */
  @property()
  platform = "";

  /** Board metadata. Forwarded to the form so the embedded shared
   * config-entry-form can render the GPIO pin selector with proper
   * filtering and conflict detection. */
  @property({ attribute: false })
  board: BoardCatalogEntry | null = null;

  /** Current device YAML. Forwarded to the form so it can resolve
   * `depends_on_component` predicates, the component-level
   * `dependencies` list, and ID-reference dropdowns. */
  @property()
  yaml = "";

  /** Backend-resolved components from the device page; forwarded to the
   *  catalog and form. See resolvedComponentsContext. */
  @consume({ context: resolvedComponentsContext, subscribe: true })
  @state()
  private _resolvedComponents: readonly string[] = [];

  /** Backend-resolved dotted `domain.platform` pairs; forwarded to the
   *  form. See resolvedPlatformsContext. */
  @consume({ context: resolvedPlatformsContext, subscribe: true })
  @state()
  private _resolvedPlatforms: readonly string[] = [];

  /** When non-empty, the dialog locks the catalog to those
   *  categories, hides the category sidebar, and switches its title
   *  to the core-config localization keys. The "Add core
   *  configuration" entry point sets `lockedCategories=CORE_CATEGORIES`
   *  so the same dialog handles both the regular and core flows.
   *
   *  When empty, the dialog tells the catalog to *exclude*
   *  `CORE_CATEGORIES` — those components belong to the dedicated
   *  core dialog, not the regular component selector. */
  @property({ attribute: false })
  lockedCategories: string[] = [];

  private readonly _dialog = new DialogOpenController(this);

  @query("esphome-component-catalog")
  private _catalog!: ESPHomeComponentCatalog;

  @query("esphome-add-component-form")
  private _form?: ESPHomeAddComponentForm;

  /** Values to seed the next form mount with, handed back by a popped detour
   *  frame. Null while a dep's own form is up, which must not inherit the
   *  values (and id) of the component that asked for it. */
  @state()
  private _returnValues: Record<string, unknown> | null = null;

  @state()
  private _selected: ComponentCatalogEntry | null = null;

  @state()
  private _submitting = false;

  @state()
  private _submitError = "";

  /**
   * Components suspended by a "+ Add <dep>" detour, innermost last. Each
   * finished dependency pops one frame and restores that component, so the
   * user doesn't re-navigate the catalog and re-fill what they had.
   *
   * Mutations replace the array; Lit compares by identity.
   */
  @state()
  private _detourStack: DetourFrame[] = [];

  /** Pre-fill payload handed to the restored form on its next mount.
   *  Cleared after the form mounts so it doesn't apply to subsequent
   *  selections. */
  @state()
  private _prefillReference: { domain: string; id: string } | null = null;

  /** Bus-form prefill + forced fields for the dep detour, derived from
   *  the requesting component's `bus_constraints`. */
  @state()
  private _depPrefill: BusPrefill | null = null;

  /**
   * Featured-component ids waiting to be added as part of the current
   * bundle, excluding the one currently in `_selected`. Each id is
   * already in the full `featured.<board>.<local>` shape so we can
   * fetch + send it without re-derivation. Empty when no bundle is in
   * flight.
   */
  @state()
  private _bundleQueue: string[] = [];

  /**
   * Progress shown in the form view while a bundle is being added.
   * `current` is the 1-based index of the component currently shown
   * in the form; `total` is the bundle's full length. Null when no
   * bundle is in flight.
   */
  @state()
  private _bundleProgress: {
    current: number;
    total: number;
    bundleName: string;
  } | null = null;

  /** Monotonic token guarding async selection against stale responses.
   *  Bumped by `_resetDetourState` and by `hydrateForSelection`; a
   *  hydrate whose captured token doesn't match `_selectionSeq` at
   *  resolve time discards its result. */
  private _selectionSeq = 0;

  // Full-screen on mobile (overrides base-dialog's centered default): the
  // catalog is a wide, content-heavy view that needs the whole viewport on a
  // phone rather than being boxed into a centered column.
  static styles = [
    espHomeStyles,
    fullscreenMobileDialog("esphome-base-dialog"),
    // Shared primary header + back button (also used by create-config) —
    // see dialog-chrome.ts.
    primaryHeaderDialogStyles,
    addComponentDialogStyles,
  ];

  public open() {
    this._resetDetourState();
    this._selected = null;
    this._submitError = "";
    this._submitting = false;
    this._dialog.open = true;
    void loadCatalog(this._api); // a selection awaits it; start early
    void this.updateComplete.then(() => this._catalog?.load());
  }

  /**
   * Open the dialog directly into the catalog filtered to a domain
   * (e.g. "output"). Used when the section editor's ID-reference
   * dropdown asks "+ Add new output" — we land the user one click
   * away from the right component instead of in the unfiltered
   * catalog.
   */
  public openWithSearch(domain: string) {
    this._resetDetourState();
    this._selected = null;
    this._submitError = "";
    this._submitting = false;
    this._dialog.open = true;
    // A selection awaits the catalog too; filterByDomain reads its domains.
    // The dep-nav token (bumped by reopen, dep nav and submit) drops a late filter.
    const seq = this._depNavSeq;
    void Promise.all([loadCatalog(this._api), this.updateComplete]).then(() => {
      if (seq !== this._depNavSeq || !this._dialog.open) return;
      this._catalog?.filterByDomain(domain);
    });
  }

  /** See ``navigateToDep`` for the seq-counter contract. */
  private _depNavSeq = 0;

  /** Null every in-flight dep-detour field. Shared with `_onBundleSelected`,
   *  which abandons the detour but must NOT bump the selection seqs (its
   *  hydrate already validated against the current token). */
  private _clearDetourFields() {
    this._detourStack = [];
    this._prefillReference = null;
    this._depPrefill = null;
    this._returnValues = null;
  }

  /** Drop queued bundle work and invalidate in-flight lookups. */
  private _cancelPendingWork() {
    this._bundleQueue = [];
    this._bundleProgress = null;
    this._depNavSeq++;
    // Bumping here couples bundle/detour teardown to the selection
    // token so an in-flight hydrate can't resurrect cleared state.
    this._selectionSeq++;
  }

  private _resetDetourState() {
    this._clearDetourFields();
    this._cancelPendingWork();
  }

  protected render() {
    const isForm = this._selected !== null;
    const returnTo = this._detourStack[this._detourStack.length - 1]?.component ?? null;
    // The same dialog drives both the regular catalog flow and the
    // "Add core configuration" flow — a non-empty
    // `lockedCategories` flips the title text and tells the catalog
    // to lock its filter to that set.
    const isCore = this.lockedCategories.length > 0;
    const headerKey = isCore
      ? this.boardName
        ? "device.add_config_dialog_title"
        : "device.add_config"
      : this.boardName
        ? "device.add_component_dialog_title"
        : "device.add_component";
    // Keep the catalog mounted permanently so its state (search query, scroll
    // position, expanded card) survives the round trip into the form view —
    // hide it with `hidden` rather than swapping it out of the DOM. The form
    // is fine to mount/unmount on demand since each selection starts fresh.
    const title = isForm
      ? componentDialogTitle(this._selected!.name, this._selected!.category, {
          core: isCore,
        })
      : this.boardName
        ? this._localize(headerKey, { name: this.boardName })
        : this._localize(headerKey);
    return html`
      <esphome-base-dialog
        class=${isForm ? "form-view" : ""}
        ?open=${this._dialog.open}
        ?busy=${this._submitting}
        .label=${title}
        .confirmOnEnter=${isForm ? this._onEnterSubmit : undefined}
        @request-close=${this._dialog.onRequestClose}
        @add-component=${this._onComponentSelected}
        @add-bundle=${this._onBundleSelected}
        @form-cancel=${this._onBack}
        @form-submit=${this._onFormSubmit}
        @navigate-to-dep=${this._onNavigateToDep}
        @request-add-component=${this._onNavigateToDep}
      >
        ${
          isForm
            ? html`<button
                slot="header-prefix"
                class="back-button"
                title=${this._localize("layout.back")}
                aria-label=${this._localize("layout.back")}
                @click=${this._onBack}
              >
                <wa-icon library="mdi" name="arrow-left"></wa-icon>
              </button>`
            : nothing
        }
        ${
          returnTo
            ? html`<div class="return-banner">
                ${this._localize("device.return_to_after_dep_prefix")}
                <strong>${returnTo.name}</strong>
                ${this._localize("device.return_to_after_dep_suffix")}
              </div>`
            : nothing
        }
        ${
          isForm && this._bundleProgress
            ? html`<div class="bundle-banner">
                <wa-icon library="mdi" name="package-variant-closed"></wa-icon>
                <span
                  >${this._localize("device.bundle_step_progress", {
                    current: this._bundleProgress.current,
                    total: this._bundleProgress.total,
                    name: this._bundleProgress.bundleName,
                  })}</span
                >
              </div>`
            : nothing
        }
        ${
          !isForm && this._submitError
            ? html`<div class="catalog-error" role="alert">${this._submitError}</div>`
            : nothing
        }
        <esphome-component-catalog
          ?hidden=${isForm}
          .platform=${this.platform}
          .boardId=${this.board?.id ?? ""}
          .board=${this.board}
          .yaml=${this.yaml}
          .resolvedComponents=${this._resolvedComponents}
          .lockedCategories=${this.lockedCategories}
          .excludeCategories=${chooseExcludeCategories({
            isCoreLocked: isCore,
            isInDepDetour: returnTo !== null,
          })}
        ></esphome-component-catalog>
        ${
          isForm
            ? html`<esphome-add-component-form
                .component=${this._selected!}
                .board=${this.board}
                .yaml=${this.yaml}
                .resolvedComponents=${this._resolvedComponents}
                .resolvedPlatforms=${this._resolvedPlatforms}
                .prefillReference=${this._prefillReference}
                .prefillFields=${this._depPrefill?.fields ?? null}
                .restoredValues=${this._returnValues}
                .extraRequired=${this._depPrefill?.required ?? null}
                .optionOverrides=${this._depPrefill?.optionOverrides ?? null}
                .submitting=${this._submitting}
                .submitError=${this._submitError}
              ></esphome-add-component-form>`
            : nothing
        }
      </esphome-base-dialog>
    `;
  }

  private async _onComponentSelected(
    e: CustomEvent<{ component: ComponentCatalogIndexEntry }>
  ) {
    e.stopPropagation();
    // The catalog list endpoint returns slim index entries (no
    // `config_entries`); the form needs the full body. Hydration
    // goes through `hydrateForSelection` so the cached + batched
    // fetch path runs and the helper's seq guard discards a
    // slower earlier click that returns after a faster later one.
    const result = await hydrateForSelection(
      this as unknown as SelectionHost,
      e.detail.component.id
    );
    if (result.kind === "stale") return;
    if (result.kind === "error") {
      this._submitError = result.message;
      return;
    }
    // A featured component can require hub(s)/a bus to exist first (a gpio pin
    // on a pcf8574 needs the pcf8574 + i2c). Add the missing prerequisites
    // ahead of it through the same sequential queue bundles use.
    const prereqs = this._missingRequiredPrereqs(result.entry);
    if (prereqs && prereqs.unresolved.length > 0) {
      // A declared prerequisite isn't in the catalog (a same-release catalog
      // bug). Refuse rather than add the component without its hub/bus and ship
      // the broken config this flow exists to prevent.
      this._submitError = this._localize("device.prereq_unresolved", {
        name: result.entry.name,
        ids: prereqs.unresolved.join(", "),
      });
      return;
    }
    if (prereqs && prereqs.missing.length > 0) {
      // The intermediate steps are the prerequisites (bus, hub), not the picked
      // component, so frame the banner as "Adding prerequisites for <name>".
      await this._startFeaturedSequence(
        [...prereqs.missing, result.entry.id],
        prereqs.boardId,
        this._localize("device.adding_prerequisites_for", { name: result.entry.name })
      );
      return;
    }
    this._selected = result.entry;
    this._submitError = "";
    const fields = this._fastPathFields(result.entry);
    if (fields) await this._submitComponent(fields, /* notify */ true);
  }

  /**
   * The featured prerequisites a just-selected featured component still needs:
   * its `requires` local ids (bus then hub), resolved to full featured ids,
   * keeping only those whose locked id isn't already in the YAML. Returns null
   * for a non-featured entry or one with no requires.
   *
   * Invariant: `requires` must be the fully-flattened, ordered prerequisite set
   * — only the selected component's direct `requires` is resolved here, and the
   * queued items (added via `_startFeaturedSequence`) do NOT re-resolve their
   * own `requires`. The backend (esphome/device-builder#1717) emits the complete
   * chain (e.g. a gpio lists `[bus, hub]`, not just the hub).
   */
  private _missingRequiredPrereqs(
    entry: ComponentCatalogEntry
  ): { boardId: string; missing: string[]; unresolved: string[] } | null {
    const board = this.board;
    if (!board) return null;
    const featured = board.featured_components ?? [];
    const fc = featuredEntryForId(entry.id, board);
    if (!fc?.requires?.length) return null;
    const existingIds = collectExistingIds(this.yaml);
    const missing: string[] = [];
    const unresolved: string[] = [];
    for (const reqLocal of fc.requires) {
      const prereq = featured.find((c) => c.id === reqLocal);
      if (!prereq) {
        // A requires id with no matching featured component is a catalog bug in
        // this same (lockstep) release, not version drift: adding the component
        // without its prereq ships the broken hub-referencing config this flow
        // exists to prevent. Record it so the caller refuses the add (and warn
        // with the precise id for a developer).
        console.warn(
          `Featured component '${entry.id}' requires '${reqLocal}', which is not in the board catalog.`
        );
        unresolved.push(reqLocal);
        continue;
      }
      const presetId = prereq.fields.id?.value;
      if (typeof presetId === "string" && existingIds.has(presetId)) continue;
      missing.push(buildFeaturedId(board.id, reqLocal));
    }
    return { boardId: board.id, missing, unresolved };
  }

  /**
   * Open the form on the first of *fullIds* and queue the rest, so the
   * dashboard adds a sequence of featured components one by one. Shared by the
   * bundle picker and the `requires` prerequisite flow.
   */
  private async _startFeaturedSequence(
    fullIds: string[],
    boardId: string,
    progressName: string
  ): Promise<boolean> {
    const [first, ...rest] = fullIds;
    const result = await hydrateForSelection(
      this as unknown as SelectionHost,
      first,
      boardId
    );
    if (result.kind === "stale") return false;
    if (result.kind === "error") {
      this._submitError = result.message;
      return false;
    }
    // Fresh sequence — abandon any in-flight dep-detour state, which for a
    // nested detour drops every suspended level, not just the innermost.
    this._clearDetourFields();
    this._bundleQueue = rest;
    this._bundleProgress = {
      current: 1,
      total: fullIds.length,
      bundleName: progressName,
    };
    this._selected = result.entry;
    this._submitError = "";
    return true;
  }

  /**
   * Coerced fields to add *entry* directly, skipping the form, or null when
   * the form should open. Fast-paths only when the add-form needs no input
   * (`addFormNeedsUserInput` reads the same `buildFormRenderPlan` `render()`
   * does, so the gate can't drift from what the user sees — a form whose only
   * fields are board-locked is a dead-end and gets skipped) and the
   * payload matches the form's Add. The payload is `buildInitialValues` +
   * `coerceFields`, exactly the form's seed/submit, so a seeded `id`/pin (and
   * a featured entry's `seedAll`-seeded locked presets) isn't dropped; the one
   * thing skipped is the form's `validateEntries` bail, so a contradictory
   * required+advanced+no-default schema (unfillable in the form anyway)
   * surfaces a backend-error toast instead of a client-side block.
   */
  private _fastPathFields(entry: ComponentCatalogEntry): Record<string, unknown> | null {
    // A prefilled/detour selection carries overlays the `{}`-seeded probe
    // can't predict; show the form. (Detour/restore set `_selected` directly
    // and bypass this handler, so this is null today — a forward guard.)
    if (this._prefillReference !== null || this._depPrefill !== null) return null;
    // The form owns the async bus-hostability verdict; a component
    // constrained on an exclusive-claim bus always gets the form so the
    // verdict can gate the add.
    if (exclusiveBusTarget(entry)) return null;
    // Widened to match the form's render (#1632).
    const present = withMergedSourcePresence(
      parseTopLevelComponents(this.yaml),
      this.yaml,
      this._resolvedComponents
    );
    const seeded = buildInitialValues({
      entries: entry.config_entries,
      component: entry,
      board: this.board,
      yaml: this.yaml,
      prefillReference: null,
      prefillFields: null,
      restoredValues: null,
      localize: this._localize,
      catalogById: getCachedCatalogIndex()?.byId,
    });
    const live = liveDependencies(entry, seeded);
    // `findMissingDependencies` (dotted deps, platform stems) over a plain
    // top-level-block check, so a stem-satisfied dep doesn't keep a blank
    // form. The form's async `provides` subtraction isn't replicated — this
    // stays stricter, only keeping the form a touch more often.
    const missing = findMissingDependencies(
      live,
      this.yaml,
      present,
      this._resolvedPlatforms
    );
    if (missing.length > 0) return null;
    if (classReferenceNeedsForm(entry.config_entries, live, seeded, this.yaml))
      return null;
    if (
      addFormNeedsUserInput(
        entry.config_entries,
        seeded,
        entry.required_groups ?? [],
        this.board,
        present
      )
    )
      return null;
    return coerceFields(entry.config_entries, seeded);
  }

  /**
   * Add a whole bundle in one shot: each member is merged with its board
   * presets and no form, threading the editor draft so unsaved edits survive.
   * The form only opens for a member needing input the presets don't cover —
   * from there the rest continues through the interactive queue, so a bundle
   * that can't be filled blind still completes. Already-added members are kept
   * on hand-off (no rollback, consistent with the regular flow).
   */
  private async _onBundleSelected(
    e: CustomEvent<{ bundle: FeaturedBundle; boardId: string }>
  ) {
    e.stopPropagation();
    if (this._submitting) return;
    const { bundle, boardId } = e.detail;
    if (!boardId || bundle.component_ids.length === 0 || !this.configuration) return;
    // Snapshot the target before the awaits: a router-level device
    // swap reassigns the prop from above, and a live re-read would
    // slip the merged draft past the page's identity guard.
    const configuration = this.configuration;
    const baseYaml = this.yaml;
    // Resolves each member's id below. A board that no longer matches the
    // one these ids were built from simply won't match in the resolver, so
    // a swap costs the navigation rather than aiming it somewhere wrong.
    const board = this.board;
    const fullIds = bundle.component_ids.map((localId) =>
      buildFeaturedId(boardId, localId)
    );

    // Fresh sequence — abandon any in-flight dep-detour state, and invalidate
    // any in-flight dep-nav lookup the way `_submitComponent` does.
    this._clearDetourFields();
    this._submitting = true;
    this._submitError = "";
    this._depNavSeq++;
    let draft = this.yaml || undefined;
    let lastAdded: { domain: string; id: string } | null = null;
    // The last member this run actually merged, for the closing select. One
    // skipped as already present isn't what the user just added, so it
    // deliberately doesn't count.
    let lastMerged: AddedBlock | null = null;
    let addedAny = false;
    // Every exit that merged anything publishes the same draft; the
    // per-exit comments explain why each one publishes.
    const publishDraft = () => {
      if (!addedAny) return;
      this._dispatchDraft({ configuration, yaml: this.yaml, basedOn: baseYaml });
    };
    // Publish the merged draft so far, then resume from member *idx* through the
    // interactive queue, carrying the just-added dependency's id into the opened
    // form's matching reference field (the chaining bundles rely on).
    const handOff = async (idx: number) => {
      publishDraft();
      // Keep `_submitting` set across the hydrate so the dialog can't be
      // dismissed or a new selection started mid-hand-off (which would make the
      // hydrate stale); release it once the form is up.
      const started = await this._startFeaturedSequence(
        fullIds.slice(idx),
        boardId,
        bundle.name
      );
      this._submitting = false;
      // A stale/errored sequence opened no form and left detour state alone;
      // don't clobber it (or a superseding selection's state).
      if (!started) return;
      if (lastAdded) this._prefillReference = lastAdded;
      // `_startFeaturedSequence` counts from 1 over the remaining slice; restate
      // the banner against the whole bundle so members already added silently
      // still count toward the step number.
      this._bundleProgress = {
        current: idx + 1,
        total: fullIds.length,
        bundleName: bundle.name,
      };
    };
    // Snapshot the ids already in the device once, then extend it as members
    // are added — so the per-member presence check stays O(1) instead of
    // re-scanning the whole YAML each step on a large config.
    const existingIds = collectExistingIds(this.yaml);
    try {
      for (let i = 0; i < fullIds.length; i++) {
        const result = await hydrateForSelection(
          this as unknown as SelectionHost,
          fullIds[i],
          boardId
        );
        if (result.kind === "stale") {
          // A newer selection superseded this batch; publish what merged so far
          // for symmetry with the throw/hand-off paths (the superseding flow
          // also threads `this.yaml`, but don't rely on it cancelling).
          publishDraft();
          return;
        }
        if (result.kind === "error") {
          // A body fetch failed; routing through hand-off would only re-fetch
          // the same member and drop this message. Surface it directly and keep
          // what merged so far.
          publishDraft();
          this._submitError = result.message;
          return;
        }
        const entry = result.entry;
        // A member needing input the presets don't cover opens the form.
        const fields = this._fastPathFields(entry);
        if (fields === null) {
          await handOff(i);
          return;
        }
        // Skip a member already in the device: a bundle re-applied after a
        // partial prior run (or with members overlapping existing config) must
        // not append a duplicate block. The preset id identifies the member in
        // the running YAML; still chain it so a later member's reference field
        // resolves to it. This guards the fast path only; a present member that
        // needs form input (``_fastPathFields`` null, handed off above) can
        // still be re-added — a rarer path, scoped out alongside the
        // create-wizard ``_applyFullSetup`` follow-up and backstopped by
        // ESPHome's global id uniqueness.
        const memberId = typeof fields["id"] === "string" ? fields["id"] : undefined;
        if (memberId && existingIds.has(memberId)) {
          lastAdded = this._chainReference(entry, fields);
          continue;
        }
        const { yaml } = await this._api.addComponent(
          configuration,
          { component_id: fullIds[i], fields },
          draft
        );
        draft = yaml;
        addedAny = true;
        lastMerged = { yaml, componentId: fullIds[i], instanceId: memberId };
        if (memberId) existingIds.add(memberId);
        // Keep `this.yaml` current so the next member's dep check + reference
        // dropdown see what this batch already added; the host draft is
        // published once at the end rather than churning the editor per member.
        this.yaml = yaml;
        lastAdded = this._chainReference(entry, fields);
      }
      publishDraft();
      // Land on the last member merged rather than wherever the user was.
      this._selectAndClose(lastMerged, board);
      // Every member already present is a no-op; don't claim we "Added" it.
      const message = addedAny
        ? this._localize("device.bundle_added", { name: bundle.name })
        : this._localize("device.bundle_already_present", { name: bundle.name });
      notifySuccess(message);
    } catch (err) {
      // A member failed mid-batch: publish what merged so far so the host keeps
      // the already-added members (the draft is otherwise only published on the
      // success or hand-off paths, not on a throw).
      publishDraft();
      this._submitError = formatApiError(
        err,
        this._localize,
        "device.add_component_error"
      );
      notifyError(this._submitError);
    } finally {
      this._submitting = false;
    }
  }

  /**
   * Land the editor on the block just added, then close. A board-curated
   * entry's catalog id is the synthetic `featured.<board>.<local>`, which
   * matches no section key, so it is resolved before the lookup. Selecting
   * before the close keeps the event in the tree; an unlocatable block
   * leaves the previous selection alone rather than navigating somewhere
   * wrong.
   */
  private _selectAndClose(added: AddedBlock | null, board: BoardCatalogEntry | null) {
    if (added) {
      const componentId = resolveFeaturedComponentId(added.componentId, board);
      // A featured id the board can't resolve is a catalog bug in this same
      // (lockstep) release: it can never match a section key, so the jump
      // below is skipped with nothing else to show for it.
      if (isFeaturedId(componentId)) {
        console.warn(
          `Board carries no featured entry for '${componentId}'; skipping the post-add jump.`
        );
      }
      const target = findAddedSection(added.yaml, componentId, added.instanceId);
      if (target) {
        const { sectionKey, fromLine, toLine } = target;
        const actionKey = this._actionSectionKey(added, sectionKey, fromLine);
        fireEvent(
          this,
          "section-select",
          actionKey ? { sectionKey: actionKey } : { sectionKey, fromLine }
        );
        // Both events, as a navigator click sends: `section-select` moves
        // the navigator and the form, and only `yaml-highlight` scrolls the
        // YAML pane to the block.
        fireEvent(this, "yaml-highlight", {
          range: { fromLine, toLine },
          scroll: true,
        });
      }
    }
    this._dialog.open = false;
    this._selected = null;
    this._resetDetourState();
  }

  /** Automation-editor key for the added instance's *actionField*, or null. */
  private _actionSectionKey(
    added: AddedBlock,
    sectionKey: string,
    fromLine: number
  ): string | null {
    if (!added.actionField) return null;
    const componentId = resolveComponentId(added.yaml, sectionKey, fromLine);
    if (componentId === null) return null;
    return sectionKeyFromLocation({
      kind: "component_action",
      component_id: componentId,
      field: joinActionFieldPath(added.actionField),
    });
  }

  /** Surface the merged YAML as an unsaved editor draft (host saves explicitly). */
  private _dispatchDraft(draft: {
    configuration: string;
    yaml: string;
    basedOn: string;
  }) {
    fireSectionEvent(this, "yaml-draft", { ...draft, node: this });
  }

  /**
   * The ``{domain, id}`` a just-added component hands to a later member's
   * matching reference field, or null when it has no id to chain.
   */
  private _chainReference(
    entry: ComponentCatalogEntry,
    fields: Record<string, unknown>
  ): { domain: string; id: string } | null {
    const id = fields["id"];
    return typeof id === "string" && entry.category
      ? { domain: entry.category, id }
      : null;
  }

  private _onBack() {
    if (this._submitting) return;
    // Back inside a "go add a dependency" detour cancels that one level:
    // drop the user at the component that asked for it, still filled in,
    // instead of sending them to the catalog and losing context.
    if (popDetour(this as unknown as DetourHost)) {
      this._prefillReference = null;
      this._cancelPendingWork();
      this._submitError = "";
      return;
    }
    // Returning to the catalog (mid-bundle cancel or otherwise) —
    // drop all detour state so a leftover `_prefillReference` from an
    // abandoned bundle step can't leak into the next component the
    // user selects. Already-added bundle components stay in the YAML;
    // we don't roll them back (consistent with the regular flow's
    // no-rollback behaviour on errors).
    this._resetDetourState();
    this._selected = null;
    this._submitError = "";
  }

  private _onNavigateToDep(e: CustomEvent<{ domain: string }>) {
    e.stopPropagation();
    // Read what the user has filled before `navigateToDep` swaps `_selected`
    // and unmounts the form, so the suspended frame carries it.
    const values = this._form?.currentValues ?? null;
    this._returnValues = null;
    return navigateToDep(this as unknown as DepNavHost, e.detail.domain, values);
  }

  private _onFormSubmit(
    e: CustomEvent<{ fields: Record<string, unknown>; actionField: string[] | null }>
  ) {
    e.stopPropagation();
    return this._submitComponent(e.detail.fields, false, e.detail.actionField);
  }

  // Armed only in the form view; the catalog has no selection for Enter
  // to act on. `e.repeat` guards the bundle-advance / detour-return
  // boundary, where a fresh form mounts with `_submitting` already
  // cleared while Enter is still held; `_submitting` guards the
  // in-flight window before the form sees the updated prop.
  private _onEnterSubmit = (e: KeyboardEvent) => {
    if (e.repeat || this._submitting) return;
    this._form?.requestSubmit();
  };

  /**
   * Add the selected component with ``fields`` and run the post-add
   * routing (dep-detour restore, bundle advance, or navigate-and-close).
   * Shared by the form-submit and configless direct-add paths.
   *
   * ``notify`` toasts on a successful close — the configless path has no
   * form Add-click to confirm the add otherwise.
   */
  private async _submitComponent(
    fields: Record<string, unknown>,
    notify = false,
    actionField: string[] | null = null
  ) {
    if (!this._selected || !this.configuration || this._submitting) return;
    // Same pre-await target and basis snapshot as the bundle flow. `board`
    // rides along: it resolves the added id below and is a host-owned prop
    // a device switch mid-round-trip would rebind.
    const configuration = this.configuration;
    const baseYaml = this.yaml;
    const board = this.board;
    this._submitting = true;
    this._submitError = "";
    // Invalidate any in-flight dep-nav lookup — a late resolve must
    // not retarget the form to a dep after the user submitted.
    this._depNavSeq++;
    try {
      // Merge into the editor's current draft so unsaved edits survive;
      // the backend returns the merged YAML without persisting (it saves
      // via the normal Save flow). Only send the draft when it's actually
      // loaded — `yaml` defaults to "" before the config arrives, and
      // merging into "" would drop the on-disk config, so an empty draft
      // omits the arg and the backend falls back to the on-disk YAML.
      const { yaml } = await this._api.addComponent(
        configuration,
        {
          component_id: this._selected.id,
          fields,
        },
        baseYaml || undefined
      );

      // Surface the merged YAML as an unsaved draft. We dispatch this
      // BEFORE deciding whether to close — when a detour frame pops
      // the dialog stays open, but the device still needs the new YAML
      // (so the dependency we just added shows up in the original
      // component's dropdown). `yaml-draft` advances only the working
      // buffer, leaving the dirty flag on so the user saves explicitly.
      this._dispatchDraft({ configuration, yaml, basedOn: baseYaml });

      // Read before the pop reassigns `_selected`.
      const added = this._selected;
      const frame = popDetour(this as unknown as DetourHost);
      if (frame) {
        // Just finished adding a dependency — restore the component that
        // asked for it so the user can continue where they left off. The
        // form re-mounts fresh and re-reads `this.yaml`, which now contains
        // the dep, so the ID-reference dropdown will be populated.
        //
        // This branch wins over the bundle-advance branch below: if
        // the user is mid-bundle and detours to add a missing dep,
        // submitting the dep should return them to the bundle step
        // they were on, not skip ahead to the next bundle component.
        // The bundle queue stays intact so the bundle step's own
        // submit (the next time around) will fall through to the
        // bundle-advance branch and continue.
        //
        // Pre-fill the restored form's reference field with the new
        // id when the just-added component matches what the dep-nav
        // asked for (defends against the user picking off-domain in
        // the catalog fallback).
        const newId = fields["id"];
        this._prefillReference =
          typeof newId === "string" && matchesDepDomain(added, frame.depDomain)
            ? { domain: frame.depDomain, id: newId }
            : null;
      } else if (this._bundleQueue.length > 0 && this._bundleProgress) {
        // Bundle in flight — pop the next featured id and refresh the
        // form for it. The just-updated `this.yaml` (carried in via
        // the `yaml-draft` event) is still authoritative for the
        // next step's ID-reference dropdown, since the host re-binds
        // it on re-render.
        const nextId = this._bundleQueue[0];
        const remaining = this._bundleQueue.slice(1);
        // The stale-return path is safe to leave the local
        // `remaining` snapshot dangling because
        // `_resetDetourState` bumps the seq AND wipes the queue
        // in one synchronous block.
        const nextResult = await hydrateForSelection(
          this as unknown as SelectionHost,
          nextId
        );
        if (nextResult.kind === "stale") return;
        if (nextResult.kind === "error") {
          this._submitError = nextResult.message;
          return;
        }
        const nextComponent = nextResult.entry;
        // Hand the just-added component's id to the next step's matching
        // `references_component` field. Bundles are designed to chain —
        // e.g. `Status LED (full setup)` adds an `output.gpio`, then a
        // `light.binary` whose `output:` field has to point at it — and
        // without this prefill the user has to re-pick the id they just
        // typed in the previous step from a dropdown.
        this._prefillReference = this._chainReference(this._selected, fields);
        this._bundleQueue = remaining;
        this._bundleProgress = {
          ...this._bundleProgress,
          current: this._bundleProgress.current + 1,
        };
        // The next bundle step is a fresh component; drop the snapshot from a
        // detour the prior step took so it can't bleed onto this one.
        this._returnValues = null;
        this._selected = nextComponent;
      } else {
        const componentName = this._selected.name;
        const newId = fields["id"];
        this._selectAndClose(
          {
            yaml,
            componentId: this._selected.id,
            instanceId: typeof newId === "string" ? newId : undefined,
            actionField,
          },
          board
        );
        // Configless add skipped the form, so the close is the only
        // signal the add happened — toast to confirm.
        if (notify) {
          notifySuccess(
            this._localize("device.component_added", { name: componentName })
          );
        }
      }
    } catch (err) {
      this._submitError = formatApiError(
        err,
        this._localize,
        "device.add_component_error"
      );
      // The configless path (notify) has no form fields, so `_submitError`
      // would land in an otherwise-empty form view where it's easy to
      // miss — toast it too so the failure can't read as a silent no-op.
      if (notify) {
        notifyError(this._submitError);
      }
    } finally {
      this._submitting = false;
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "esphome-add-component-dialog": ESPHomeAddComponentDialog;
  }
}
