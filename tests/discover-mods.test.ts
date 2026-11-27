import { describe, expect, it } from "vitest";
import { availableMods } from "../src/game/discoverMods";

describe("built-in mod discovery", () => {
  it("finds each mod module without an explicit app import", () => {
    expect(availableMods.map(mod => mod.id)).toEqual([
      "aura-clash.alchemist",
      "aura-clash.collector",
      "aura-clash.lucky",
      "aura-clash.shields",
    ]);
  });
});
