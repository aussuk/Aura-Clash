import { describe, expect, it } from "vitest";
import {
  applyAction,
  createMatch,
  getValidMovePositions,
  type MatchState,
  type Tile,
} from "../src/game/engine";
import { createModRegistry, runStateTransactions } from "../src/game/modding";

const relicMod = {
  id: "example.relic",
  version: "1.0.0",
  setup(api: Parameters<Parameters<typeof createModRegistry>[0][number]["setup"]>[0]) {
    api.registerStatus({
      id: "focus",
      name: "Focus",
      symbol: "◎",
    });
    api.registerTile({
      type: "relic",
      aura: 2,
      display: { symbol: "✦", backgroundColor: "#553c9a", textColor: "#ede9fe" },
    });
    api.onTileResolution(({ tiles }) =>
      tiles.includes("relic") ? { statusDeltas: { focus: 1 } } : undefined
    );
  },
};

function act(
  state: MatchState,
  action: Parameters<typeof applyAction>[1],
  registry: ReturnType<typeof createModRegistry>
): MatchState {
  const result = applyAction(state, action, registry);
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

describe("modding foundation", () => {
  it("allows dynamic movement rules to replace the default adjacency rule", async () => {
    const registry = createModRegistry([{
      id: "example.knight-movement",
      version: "1.0.0",
      setup(api) {
        api.registerStatus({
          id: "knightMovement",
          name: "Knight movement",
          symbol: "♘",
        });
        api.onMovementValidation(({ state, player, from, to }) => {
          const match = state as MatchState;
          if (!match.players[player].statuses.knightMovement) return;
          const rows = Math.abs(to.row - from.row);
          const cols = Math.abs(to.col - from.col);
          return rows * cols === 2
            ? { valid: true }
            : { valid: false, message: "Move like a knight." };
        });
      },
    }]);
    const state = createMatch(4, 4, registry);
    state.phase = "playing";
    state.players[1].position = { row: 0, col: 0 };
    state.players[2].exit = { row: 3, col: 3 };

    const defaultMoves = await getValidMovePositions(state, 1, registry);
    expect(defaultMoves.map(position => `${position.row}:${position.col}`))
      .toEqual(["0:1", "1:0", "1:1"]);

    const defaultMove = await applyAction(
      state,
      { type: "move", player: 1, to: { row: 2, col: 1 } },
      registry
    );
    expect(defaultMove.ok).toBe(false);

    const knightState = structuredClone(state);
    knightState.players[1].statuses.knightMovement = 1;
    const knightMoves = await getValidMovePositions(knightState, 1, registry);
    expect(knightMoves.map(position => `${position.row}:${position.col}`))
      .toEqual(["1:2", "2:1"]);

    const knightMove = await applyAction(
      knightState,
      { type: "move", player: 1, to: { row: 2, col: 1 } },
      registry
    );
    expect(knightMove.ok).toBe(true);

    const rejectedMove = await applyAction(
      knightState,
      { type: "move", player: 1, to: { row: 0, col: 1 } },
      registry
    );
    expect(rejectedMove).toMatchObject({
      ok: false,
      reason: "Move like a knight.",
    });
  });

  it("runs direct state transactions on a cloned match state", async () => {
    const registry = createModRegistry([{
      id: "example.transaction",
      version: "1.0.0",
      setup(api) {
        api.registerStatus({
          id: "bonus",
          name: "Bonus",
          symbol: "★",
        });
        api.onStateTransaction(({ event, player, state }) => {
          if (event === "movement") {
            const draft = state as unknown as MatchState;
            draft.players[player].aura += 7;
          }
        });
      },
    }]);
    const state = createMatch(4, 4, registry);
    const result = runStateTransactions(
      registry,
      state,
      { event: "movement", player: 1, action: { type: "move" } }
    );
    const updated = result instanceof Promise ? await result : result;

    expect(updated.players[1].aura).toBe(7);
    expect(state.players[1].aura).toBe(0);
  });

  it("registers custom tiles and resolves their effects through the API", () => {
    const registry = createModRegistry([relicMod]);
    let state = createMatch(4, 4, registry);
    const emptyGrid: Tile[][] = Array.from({ length: 4 }, () =>
      Array.from({ length: 4 }, () => ({ type: "empty" }))
    );
    const playerTwoGrid = emptyGrid.map(row => row.map(tile => ({ ...tile })));
    playerTwoGrid[0][0] = { type: "relic" };

    state = act(state, { type: "set-grid", player: 1, grid: emptyGrid }, registry);
    state = act(state, { type: "set-exit", player: 1, exit: { row: 3, col: 3 } }, registry);
    state = act(state, { type: "finish-setup", player: 1 }, registry);
    state = act(state, { type: "set-grid", player: 2, grid: playerTwoGrid }, registry);
    state = act(state, { type: "set-exit", player: 2, exit: { row: 3, col: 3 } }, registry);
    state = act(state, { type: "finish-setup", player: 2 }, registry);
    state = act(state, { type: "choose-start", player: 1, position: { row: 0, col: 0 } }, registry);

    expect(state.players[1].aura).toBe(2);
    expect(state.players[1].statuses).toEqual({ focus: 1 });
    expect(state.enabledMods).toEqual([{ id: "example.relic", version: "1.0.0" }]);
  });

  it("rejects duplicate mod IDs and duplicate tile registrations", () => {
    expect(() => createModRegistry([relicMod, relicMod])).toThrow(/Duplicate mod id/);
    expect(() => createModRegistry([{
      id: "example.duplicate-tile",
      version: "1",
      setup(api) {
        api.registerTile({
          type: "trap",
          aura: 0,
          display: { symbol: "", backgroundColor: "#000", textColor: "#fff" },
        });
      },
    }])).toThrow(/Duplicate tile type/);
  });

  it("uses safe defaults when a tile only provides an image", () => {
    const registry = createModRegistry([{
      id: "example.image-only-tile",
      version: "1.0.0",
      setup(api) {
        api.registerTile({
          type: "image-only",
          aura: 0,
          display: { image: "assets/tile.webp" },
        });
      },
    }]);

    expect(registry.tiles.get("image-only")?.display).toEqual({
      symbol: "",
      backgroundColor: "rgba(255,255,255,.03)",
      textColor: "#94a3b8",
      image: "assets/tile.webp",
    });
  });

  it("preserves mod tile descriptions and describes built-in tiles", () => {
    const registry = createModRegistry([{
      id: "example.described-tile",
      version: "1.0.0",
      setup(api) {
        api.registerTile({
          type: "described",
          aura: 2,
          description: "Grants a shield.",
          display: { symbol: "◇" },
        });
      },
    }]);

    expect(registry.tiles.get("described")?.description).toBe("Grants a shield.");
    expect(registry.tiles.get("empty")?.description).toContain("no Aura");
    expect(registry.tiles.get("treasure")?.description).toContain("adds 1 Aura");
    expect(registry.tiles.get("trap")?.description).toContain("removes 1 Aura");
  });

  it("rejects non-string tile descriptions", () => {
    expect(() => createModRegistry([{
      id: "example.invalid-description",
      version: "1.0.0",
      setup(api) {
        // @ts-expect-error Validate malformed mod data at runtime.
        api.registerTile({
          type: "invalid-description",
          aura: 0,
          description: 5,
          display: {},
        });
      },
    }])).toThrow(/invalid tile/);
  });

  it("rejects actions when the runtime registry does not match the match", () => {
    const matchRegistry = createModRegistry([relicMod]);
    const wrongRegistry = createModRegistry();
    const state = createMatch(4, 4, matchRegistry);

    const result = applyAction(
      state,
      { type: "finish-setup", player: 1 },
      wrongRegistry
    );

    expect(result.ok).toBe(false);
  });
});
