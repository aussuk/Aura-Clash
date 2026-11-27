import type { GameMod } from "./modding";

const modules = import.meta.glob<Record<string, unknown>>("./mods/*.ts", {
  eager: true,
});

function isGameMod(value: unknown): value is GameMod {
  if (!value || typeof value !== "object") return false;
  const mod = value as Partial<GameMod>;
  return typeof mod.id === "string" &&
    typeof mod.version === "string" &&
    typeof mod.setup === "function";
}

export const availableMods = Array.from(
  new Set(
    Object.values(modules)
      .flatMap(module => Object.values(module))
      .filter(isGameMod)
  )
).sort((a, b) => a.id.localeCompare(b.id));
