import { describe, expect, it } from "vitest";
import {
  applyAction,
  createMatch,
  orthogonallyNearby,
  withinOneTile,
  type Action,
  type MatchState,
  type Tile,
} from "../src/game/engine";

function setupMatch(): MatchState {
  let state = createMatch(4, 4);
  const emptyGrid: Tile[][] = Array.from({ length: 4 }, () =>
    Array.from({ length: 4 }, () => ({ type: "empty" as const }))
  );

  state = applyAction(state, { type: "set-grid", player: 1, grid: emptyGrid }).state;
  state = applyAction(state, { type: "set-exit", player: 1, exit: { row: 3, col: 3 } }).state;
  state = applyAction(state, { type: "finish-setup", player: 1 }).state;
  state = applyAction(state, { type: "set-grid", player: 2, grid: emptyGrid }).state;
  state = applyAction(state, { type: "set-exit", player: 2, exit: { row: 3, col: 3 } }).state;
  state = applyAction(state, { type: "finish-setup", player: 2 }).state;
  state = applyAction(state, { type: "choose-start", player: 1, position: { row: 0, col: 0 } }).state;
  state = applyAction(state, { type: "choose-start", player: 2, position: { row: 0, col: 0 } }).state;
  return state;
}

function act(state: MatchState, action: Action): MatchState {
  const result = applyAction(state, action);
  if (result instanceof Promise) throw new Error("Unexpected asynchronous action.");
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

describe("base game engine", () => {
  it("accepts online setup submissions from either player before starting", () => {
    let state = createMatch(4, 4);
    const grid: Tile[][] = Array.from({ length: 4 }, () =>
      Array.from({ length: 4 }, () => ({ type: "empty" as const }))
    );

    state = act(state, {
      type: "submit-setup",
      player: 2,
      grid,
      exit: { row: 3, col: 3 },
    });
    expect(state.phase).toBe("setup");
    expect(state.setupReady).toEqual({ 1: false, 2: true });

    state = act(state, {
      type: "submit-setup",
      player: 1,
      grid,
      exit: { row: 0, col: 0 },
    });
    expect(state.phase).toBe("starting");
    expect(state.setupReady).toEqual({ 1: true, 2: true });
    expect(state.setupPlayer).toBe(1);
  });

  it("resolves both tiles on the first chosen starting square", () => {
    let state = createMatch(4, 4);
    const emptyGrid: Tile[][] = Array.from({ length: 4 }, () =>
      Array.from({ length: 4 }, () => ({ type: "empty" as const }))
    );
    const p1Grid = emptyGrid.map(row => row.map(tile => ({ ...tile })));
    p1Grid[0][0] = { type: "treasure" };
    const p2Grid = emptyGrid.map(row => row.map(tile => ({ ...tile })));
    p2Grid[0][0] = { type: "trap" };
    state = act(state, { type: "set-grid", player: 1, grid: p1Grid });
    state = act(state, { type: "set-exit", player: 1, exit: { row: 3, col: 3 } });
    state = act(state, { type: "finish-setup", player: 1 });
    state = act(state, { type: "set-grid", player: 2, grid: p2Grid });
    state = act(state, { type: "set-exit", player: 2, exit: { row: 3, col: 3 } });
    state = act(state, { type: "finish-setup", player: 2 });
    state = act(state, { type: "choose-start", player: 1, position: { row: 0, col: 0 } });
    expect(state.players[1].aura).toBe(0);
  });

  it("rejects leaving when the exit has not been found", () => {
    const state = setupMatch();
    const result = applyAction(state, { type: "toggle-exit-announcement", player: 1 });
    expect(result.ok).toBe(false);
  });

  it("allows adjacent king movement and combines treasure/trap aura", () => {
    let state = setupMatch();
    state.players[2].grid[0][1] = { type: "treasure" };

    state = act(state, { type: "move", player: 1, to: { row: 0, col: 1 } });
    expect(state.players[1].aura).toBe(1);
  });

  it("rejects moves that are not exactly adjacent", () => {
    const state = setupMatch();
    const result = applyAction(state, { type: "move", player: 1, to: { row: 2, col: 2 } });
    expect(result.ok).toBe(false);
  });

  it("cooldowns the starting tile after leaving it and clears it after a passed turn", () => {
    let state = setupMatch();
    expect(state.players[1].cooldowns).toEqual({});
    state = act(state, { type: "move", player: 1, to: { row: 0, col: 1 } });
    expect(state.players[1].cooldowns["0:0"]).toBe(2);
    state = act(state, { type: "end-turn", player: 1 });
    expect(state.players[1].turnCount).toBe(2);
    expect(state.players[1].cooldowns["0:0"]).toBe(2);
    state = act(state, { type: "scan-exit", player: 2 });
    state = act(state, { type: "end-turn", player: 2 });

    expect(applyAction(state, { type: "move", player: 1, to: { row: 0, col: 0 } }).ok).toBe(false);

    state = act(state, { type: "move", player: 1, to: { row: 1, col: 1 } });
    state = act(state, { type: "end-turn", player: 1 });
    expect(state.players[1].cooldowns["0:0"]).toBeUndefined();
    state = act(state, { type: "scan-exit", player: 2 });
    state = act(state, { type: "end-turn", player: 2 });

    state = act(state, { type: "move", player: 1, to: { row: 0, col: 0 } });
    expect(state.actionTaken).toBe(true);
  });

  it("allows exit scans on consecutive turns", () => {
    let state = setupMatch();
    state = act(state, { type: "scan-exit", player: 1 });
    state = act(state, { type: "end-turn", player: 1 });
    state = act(state, { type: "scan-exit", player: 2 });
    state = act(state, { type: "end-turn", player: 2 });
    state = act(state, { type: "scan-exit", player: 1 });
    expect(state.actionTaken).toBe(true);
  });

  it("allows announcing leaving on or diagonally adjacent to the exit", () => {
    for (const position of [
      { row: 2, col: 2 },
      { row: 1, col: 2 },
      { row: 1, col: 1 },
    ]) {
      const state = setupMatch();
      state.players[2].exit = { row: 2, col: 2 };
      state.players[1].position = position;
      state.players[1].exitFound = true;

      expect(applyAction(state, {
        type: "toggle-exit-announcement",
        player: 1,
      }).ok).toBe(true);
    }
  });

  it("increments the match round after both players end their turns", () => {
    let state = setupMatch();

    state = act(state, { type: "move", player: 1, to: { row: 0, col: 1 } });
    state = act(state, { type: "end-turn", player: 1 });
    expect(state.turnNumber).toBe(1);

    state = act(state, { type: "scan-exit", player: 2 });
    state = act(state, { type: "end-turn", player: 2 });
    expect(state.turnNumber).toBe(2);
    expect(state.players[1].turnCount).toBe(2);
    expect(state.players[2].turnCount).toBe(2);
  });

  it("ends with the player who left winning ties", () => {
    let state = setupMatch();
    state.players[2].exit = { row: 0, col: 1 };
    state.players[1].position = { row: 0, col: 0 };
    state.players[1].exitFound = true;
    state = act(state, { type: "toggle-exit-announcement", player: 1 });
    state = act(state, { type: "move", player: 1, to: { row: 0, col: 1 } });
    expect(state.phase).toBe("finished");
    expect(state.winner).toBe(1);
  });

  it("recognizes orthogonal and diagonal-exclusion for exit scans", () => {
    expect(orthogonallyNearby({ row: 1, col: 1 }, { row: 1, col: 2 })).toBe(true);
    expect(orthogonallyNearby({ row: 1, col: 1 }, { row: 2, col: 2 })).toBe(false);
    expect(withinOneTile({ row: 1, col: 1 }, { row: 2, col: 2 })).toBe(true);
    expect(withinOneTile({ row: 1, col: 1 }, { row: 3, col: 1 })).toBe(false);
  });
});
