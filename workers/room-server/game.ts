import {
  applyAction,
  createMatch,
  type Action,
  type EngineResult,
  type MatchState,
  type PlayerId,
} from "../../src/game/engine.ts";
import {
  createModRegistry,
  type GameMod,
  type ModMetadata,
  type ModRegistry,
} from "../../src/game/modding.ts";
import { shieldsMod } from "../../src/game/mods/shields.ts";
import {
  createIsolatedOnlineMod,
  type OnlineModRuntime,
} from "./quickjsMods.ts";

const onlineMods: GameMod[] = [shieldsMod];
const onlineModById = new Map(onlineMods.map(mod => [mod.id, mod]));
const onlineRegistryDisposers = new WeakMap<ModRegistry, () => void>();

export function getOnlineMods(): ModMetadata[] {
  return onlineMods
    .map(({ id, version }) => ({ id, version }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function createOnlineRegistry(
  mods: unknown,
  uploadedMods: readonly OnlineModRuntime[] = []
): Promise<ModRegistry> {
  if (!Array.isArray(mods)) {
    throw new Error("The room mod list must be an array.");
  }

  const uploadedById = new Map<string, OnlineModRuntime>();
  for (const uploaded of uploadedMods) {
    if (uploadedById.has(uploaded.manifest.id)) {
      throw new Error(`The room contains mod ${uploaded.manifest.id} more than once.`);
    }
    uploadedById.set(uploaded.manifest.id, uploaded);
  }

  const selected: GameMod[] = [];
  const disposers: (() => void)[] = [];
  const seen = new Set<string>();
  try {
    for (const candidate of mods) {
      if (!candidate ||
          typeof candidate !== "object" ||
          typeof candidate.id !== "string" ||
          typeof candidate.version !== "string") {
        throw new Error("The room contains invalid mod metadata.");
      }

      const builtIn = onlineModById.get(candidate.id);
      if (builtIn) {
        if (uploadedById.has(candidate.id)) {
          throw new Error(`The room must not upload a package for built-in mod ${candidate.id}.`);
        }
        if (builtIn.version !== candidate.version) {
          throw new Error(`Mod ${candidate.id}@${candidate.version} is not available online.`);
        }
        selected.push(builtIn);
      } else {
        const uploaded = uploadedById.get(candidate.id);
        if (!uploaded || uploaded.manifest.version !== candidate.version) {
          throw new Error(`Upload the exact package for mod ${candidate.id}@${candidate.version}.`);
        }
        const isolated = await createIsolatedOnlineMod(uploaded);
        selected.push(isolated.mod);
        disposers.push(isolated.dispose);
      }
      if (seen.has(candidate.id)) {
        throw new Error(`The room lists mod ${candidate.id} more than once.`);
      }
      seen.add(candidate.id);
    }

    const registry = createModRegistry(selected);
    onlineRegistryDisposers.set(registry, () => {
      for (const dispose of disposers) dispose();
    });
    return registry;
  } catch (error) {
    for (const dispose of disposers) dispose();
    throw error;
  }
}

export function disposeOnlineRegistry(registry: ModRegistry): void {
  onlineRegistryDisposers.get(registry)?.();
  onlineRegistryDisposers.delete(registry);
}

export async function createOnlineMatch(
  mods: readonly ModMetadata[],
  uploadedMods: readonly OnlineModRuntime[] = []
): Promise<MatchState> {
  const registry = await createOnlineRegistry(mods, uploadedMods);
  try {
    return createMatch(4, 4, registry);
  } finally {
    disposeOnlineRegistry(registry);
  }
}

export async function applyOnlineTurn(
  state: MatchState,
  player: PlayerId,
  actions: readonly Action[],
  registry: ModRegistry
): Promise<EngineResult> {
  if (actions.length === 0 || actions.length > 16 ||
      actions.some(action =>
        action.player !== player ||
        (action.type !== "move" &&
          action.type !== "scan-exit" &&
          action.type !== "toggle-exit-announcement")
      )) {
    return { ok: false, state, reason: "The submitted turn contains invalid actions." };
  }

  let candidate = state;
  for (const action of actions) {
    const result = await applyAction(candidate, action, registry);
    if (!result.ok) {
      return { ok: false, state, reason: result.reason };
    }
    candidate = result.state;
  }

  if (candidate.phase === "playing") {
    const ended = await applyAction(candidate, { type: "end-turn", player }, registry);
    if (!ended.ok) {
      return { ok: false, state, reason: ended.reason };
    }
    candidate = ended.state;
  }

  return { ok: true, state: candidate, message: "Turn submitted." };
}

export async function applyOnlineAction(
  state: MatchState,
  player: PlayerId,
  action: Action,
  registry: ModRegistry
): Promise<EngineResult> {
  if (action.player !== player) {
    return { ok: false, state, reason: "You cannot act for the other player." };
  }
  if (state.phase === "playing" &&
      action.type !== "scan-exit" &&
      action.type !== "end-turn") {
    return {
      ok: false,
      state,
      reason: "Submit gameplay actions together with End Turn.",
    };
  }
  return await applyAction(state, action, registry);
}

export function createPlayerView(
  state: MatchState,
  player: PlayerId,
  registry: ModRegistry
): MatchState {
  const view = structuredClone(state);
  if (state.phase === "finished") return view;

  const opponentId: PlayerId = player === 1 ? 2 : 1;
  const ownState = view.players[player];
  const opponentState = view.players[opponentId];

  opponentState.grid = opponentState.grid.map((row, rowIndex) =>
    row.map((tile, colIndex) => ({
      type: ownState.revealed[`${rowIndex}:${colIndex}`] ?? "empty",
    }))
  );
  opponentState.exit = ownState.exitFoundPosition
    ? { ...ownState.exitFoundPosition }
    : null;
  opponentState.exitFound = false;
  opponentState.exitFoundPosition = null;
  opponentState.cooldowns = {};
  opponentState.revealed = {};
  opponentState.statuses = Object.fromEntries(
    Object.entries(opponentState.statuses).filter(([id]) =>
      registry.statuses.get(id)?.visible !== false
    )
  );
  view.modData = {};

  return view;
}

