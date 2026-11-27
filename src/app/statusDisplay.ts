import type { StatusDefinition } from "../game/modding";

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
