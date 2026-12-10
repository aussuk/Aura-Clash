import type { GameMod } from "../modding.ts";

export const shieldsMod: GameMod = {
  id: "aura-clash.shields",
  version: "1.0.0",
  name: "Shields",
  setup(api) {
    api.registerStatus({
      id: "shield",
      name: "Shield",
      symbol: "🛡️",
      style: { backgroundColor: "#0172b4", color: "#ffffff" },
      description: "Blocks one trap before expiring.",
      presentation: { kind: "symbols", "maxSymbols": 5},
    });
    api.registerTile({
      type: "shield",
      aura: 0,
      description: "Grants a shield that blocks one trap before expiring.",
      display: {
        symbol: "⛨",
        backgroundColor: "#0172b4",
        textColor: "#ddd6fe",
      },
    });
    api.onTileResolution(({ tiles, statuses }) => {
      const previousShields = statuses.shield ?? 0;
      const gainedShields = tiles.filter(tile => tile === "shield").length;
      const traps = tiles.filter(tile => tile === "trap").length;
      const blockedTraps = Math.min(previousShields + gainedShields, traps);
      const remainingNewShields = Math.max(0, gainedShields - traps);

      return {
        auraDelta: blockedTraps,
        statusDeltas: { shield: remainingNewShields - previousShields },
      };
    }, { priority: 100 });
  },
};
