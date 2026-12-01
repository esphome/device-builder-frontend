import type { FirmwareRepositoryRecord } from "../../api/types/firmware-repository.js";

const VERSION_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function compareFirmwareRecordsLatestFirst(
  first: FirmwareRepositoryRecord,
  second: FirmwareRepositoryRecord
): number {
  const firstCompiledAt = Date.parse(first.compiled_at ?? "");
  const secondCompiledAt = Date.parse(second.compiled_at ?? "");
  const firstHasCompileDate = Number.isFinite(firstCompiledAt);
  const secondHasCompileDate = Number.isFinite(secondCompiledAt);

  if (
    firstHasCompileDate &&
    secondHasCompileDate &&
    firstCompiledAt !== secondCompiledAt
  ) {
    return secondCompiledAt - firstCompiledAt;
  }
  if (firstHasCompileDate !== secondHasCompileDate) return firstHasCompileDate ? -1 : 1;
  return VERSION_COLLATOR.compare(second.version, first.version);
}

export function firmwareDisplayName(
  record: FirmwareRepositoryRecord,
  fallback = ""
): string {
  return record.friendly_name || record.esphome_name || fallback || record.device;
}
