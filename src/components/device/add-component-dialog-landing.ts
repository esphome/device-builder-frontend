import type { BoardCatalogEntry } from "../../api/types/boards.js";
import { joinActionFieldPath } from "../../util/action-field-path.js";
import { isFeaturedId, resolveFeaturedComponentId } from "../../util/featured-id.js";
import { findAddedSection } from "../../util/yaml-sections.js";
import { sectionKeyFromLocation } from "./automation-editor/serialise.js";
import { resolveComponentId } from "./device-section-config/shortcut-target.js";

/** A block just merged into the YAML, for the post-add lookup. */
export interface AddedBlock {
  /** The YAML the merge returned, pinned so a host re-binding `yaml` can't
   *  reorder what the lookup reads. */
  yaml: string;
  /** Catalog id, still in its raw `featured.<board>.<local>` form when the
   *  entry is board-curated; `addedLanding` resolves it. */
  componentId: string;
  instanceId?: string;
  /** Action-list field whose "Edit actions" submitted the add; lands on its editor. */
  actionField?: string[] | null;
}

export interface AddedLanding {
  select: { sectionKey: string; fromLine?: number };
  range: { fromLine: number; toLine: number };
}

/**
 * Where the editor lands after *added*: its form section, or the automation
 * editor of its `actionField`. A board-curated id is resolved first; null
 * when the block can't be located.
 */
export function addedLanding(
  added: AddedBlock,
  board: BoardCatalogEntry | null
): AddedLanding | null {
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
  if (!target) return null;
  const { sectionKey, fromLine, toLine } = target;
  const range = { fromLine, toLine };
  const instanceId = added.actionField
    ? resolveComponentId(added.yaml, sectionKey, fromLine)
    : null;
  if (added.actionField && instanceId !== null) {
    const actionKey = sectionKeyFromLocation({
      kind: "component_action",
      component_id: instanceId,
      field: joinActionFieldPath(added.actionField),
    });
    return { select: { sectionKey: actionKey }, range };
  }
  return { select: { sectionKey, fromLine }, range };
}
