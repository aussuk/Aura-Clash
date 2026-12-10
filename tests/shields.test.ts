import { describe, expect, it } from "vitest";
import { applyAction, createMatch, type MatchState, type Tile } from "../src/game/engine";
import { baseModRegistry, createModRegistry } from "../src/game/modding";
import { shieldsMod } from "../src/game/mods/shields";

const registry = createModRegistry([shieldsMod]);

function setupMatch(
  playerOneStart: Tile["type"] = "empty",
  playerTwoStart: Tile["type"] = "empty"
): MatchState {
  let state = createMatch(4, 4, registry);
  const firstGrid: Tile[][] = Array.from({ length: 4 }, () =>
    Array.from({ length: 4 }, () => ({ type: "empty" }))
  );
  const secondGrid = firstGrid.map(row => row.map(tile => ({ ...tile })));
  firstGrid[0][0] = { type: playerOneStart };
  secondGrid[0][0] = { type: playerTwoStart };

  state = act(state, { type: "set-grid", player: 1, grid: firstGrid });
  state = act(state, { type: "set-exit", player: 1, exit: { row: 3, col: 3 } });
  state = act(state, { type: "finish-setup", player: 1 });
  state = act(state, { type: "set-grid", player: 2, grid: secondGrid });
  state = act(state, { type: "set-exit", player: 2, exit: { row: 3, col: 3 } });
  state = act(state, { type: "finish-setup", player: 2 });
  state = act(state, { type: "choose-start", player: 1, position: { row: 0, col: 0 } });
  return act(state, { type: "choose-start", player: 2, position: { row: 3, col: 0 } });
}

function act(
  state: MatchState,
  action: Parameters<typeof applyAction>[1]
): MatchState {
  const result = applyAction(state, action, registry);
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

describe("Shields mod", () => {
  it("defines its own tile symbol and colors", () => {
    expect(registry.tiles.get("shield")?.display).toEqual({
      symbol: "⛨",
      backgroundColor: "#0172b4",
      textColor: "#ddd6fe",
    });
  });

  it("keeps the shield tile unavailable when the mod is disabled", () => {
    const state = createMatch();
    const invalidGrid: Tile[][] = Array.from({ length: 4 }, () =>
      Array.from({ length: 4 }, () => ({ type: "empty" }))
    );
    invalidGrid[0][0] = { type: "shield" };
    const result = applyAction(
      state,
      { type: "set-grid", player: 1, grid: invalidGrid },
      baseModRegistry
    );

    expect(result.ok).toBe(false);
  });

  it("uses a shield gained in the same resolution to block a trap", () => {
    const state = setupMatch("trap", "shield");
    expect(state.players[1].aura).toBe(0);
    expect(state.players[1].statuses.shield).toBeUndefined();
  });

  it("lets one shield block only one of two traps", () => {
    let state = setupMatch("empty", "shield");
    state.players[1].grid[0][1] = { type: "trap" };
    state.players[2].grid[0][1] = { type: "trap" };

    state = act(state, { type: "move", player: 1, to: { row: 0, col: 1 } });

    expect(state.players[1].aura).toBe(-1);
    expect(state.players[1].statuses.shield).toBeUndefined();
  });

  it("consumes a newly gained shield before an older shield", () => {
    let state = setupMatch("empty", "shield");
    state.players[1].grid[0][1] = { type: "trap" };
    state.players[2].grid[0][1] = { type: "shield" };

    state = act(state, { type: "move", player: 1, to: { row: 0, col: 1 } });

    expect(state.players[1].aura).toBe(0);
    expect(state.players[1].statuses.shield).toBeUndefined();
  });

  it("expires old shields after movement but retains newly gained shields", () => {
    let state = setupMatch("empty", "shield");
    state.players[2].grid[0][1] = { type: "shield" };

    state = act(state, { type: "move", player: 1, to: { row: 0, col: 1 } });
    expect(state.players[1].statuses.shield).toBe(1);

    state = act(state, { type: "end-turn", player: 1 });
    state = act(state, { type: "scan-exit", player: 2 });
    state = act(state, { type: "end-turn", player: 2 });
    state = act(state, { type: "move", player: 1, to: { row: 0, col: 2 } });
    expect(state.players[1].statuses.shield).toBeUndefined();
  });
});
