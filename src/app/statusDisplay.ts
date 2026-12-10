import type { StatusDefinition } from "../game/modding";

export function getVisibleStatusEntries(
  statuses: Readonly<Record<string, number>>,
  definitions: ReadonlyMap<string, StatusDefinition>
): { definition: StatusDefinition; count: number }[] {
  return Object.entries(statuses).flatMap(([id, count]) => {
    const definition = definitions.get(id);
    if (!definition) throw new Error(`Missing registered status definition: ${id}.`);
    return definition.visible === false ? [] : [{ definition, count }];
  });
}

export function formatStatusDisplay(
  definition: StatusDefinition,
  count: number
): string {
  const presentation = definition.presentation ?? { kind: "symbols" as const };
  if (presentation.kind === "count") {
    return `${definition.symbol} ${count}`;
  }

  const maxSymbols = presentation.maxSymbols ?? count;
  const visibleCount = Math.min(count, maxSymbols);
  const remainder = count - visibleCount;
  return `${definition.symbol.repeat(visibleCount)}${remainder > 0 ? ` +${remainder}` : ""}`;
}
