import { describe, expect, it } from "vitest";
import { formatStatusDisplay, getVisibleStatusEntries } from "../src/app/statusDisplay";
import type { StatusDefinition } from "../src/game/modding";

describe("status display formatting", () => {
  it("repeats a status symbol once per unit", () => {
    const essence: StatusDefinition = {
      id: "essence",
      name: "Essence",
      symbol: "🧪",
    };

    expect(formatStatusDisplay(essence, 2)).toBe("🧪🧪");
  });

  it("uses a remainder label after the configured symbol cap", () => {
    const shields: StatusDefinition = {
      id: "shield",
      name: "Shield",
      symbol: "🛡️",
      presentation: { kind: "symbols", maxSymbols: 3 },
    };

    expect(formatStatusDisplay(shields, 5)).toBe("🛡️🛡️🛡️ +2");
  });

  it("supports compact numeric presentation", () => {
    const charges: StatusDefinition = {
      id: "charge",
      name: "Charge",
      symbol: "⚡",
      presentation: { kind: "count" },
    };

    expect(formatStatusDisplay(charges, 3)).toBe("⚡ 3");
  });

  it("omits internal statuses from the visible status list", () => {
    const illuminated: StatusDefinition = {
      id: "illuminated",
      name: "Illuminated",
      symbol: "✨",
      presentation: { kind: "count" },
    };
    const internalCounter: StatusDefinition = {
      id: "halo_aura_used",
      name: "Halo aura used",
      symbol: "1",
      visible: false,
      presentation: { kind: "count" },
    };

    expect(
      getVisibleStatusEntries(
        { illuminated: 2, halo_aura_used: 1 },
        new Map([
          ["illuminated", illuminated],
          ["halo_aura_used", internalCounter],
        ])
      )
    ).toEqual([{ definition: illuminated, count: 2 }]);
  });
});
