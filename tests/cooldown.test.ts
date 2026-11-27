import { describe, expect, it } from "vitest";
import { applyAction, createMatch, type MatchState, type Tile } from "../src/game/engine";

function setup(): MatchState {
  let state = createMatch(4, 4);
  const grid: Tile[][] = Array.from({ length: 4 }, () =>
    Array.from({ length: 4 }, () => ({ type: "empty" as const }))
  );
  state = applyAction(state, { type: "set-grid", player: 1, grid }).state;
  state = applyAction(state, { type: "set-exit", player: 1, exit: { row: 3, col: 3 } }).state;
  state = applyAction(state, { type: "finish-setup", player: 1 }).state;
  state = applyAction(state, { type: "set-grid", player: 2, grid }).state;
  state = applyAction(state, { type: "set-exit", player: 2, exit: { row: 3, col: 3 } }).state;
  state = applyAction(state, { type: "finish-setup", player: 2 }).state;
  state = applyAction(state, { type: "choose-start", player: 1, position: { row: 0, col: 0 } }).state;
  state = applyAction(state, { type: "choose-start", player: 2, position: { row: 0, col: 0 } }).state;
  return state;
}

function act(state: MatchState, action: Parameters<typeof applyAction>[1]): MatchState {
  const result = applyAction(state, action);
  if (result instanceof Promise) throw new Error("Unexpected asynchronous action.");
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

describe("tile cooldown", () => {
  it("cooldowns the previous tile and expires after the player's next turn", () => {
    let state = setup();
    state = act(state, { type: "move", player: 1, to: { row: 0, col: 1 } });
    expect(state.players[1].cooldowns["0:0"]).toBe(2);
    expect(state.players[1].turnCount).toBe(1);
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
});
