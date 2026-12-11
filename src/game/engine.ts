import {
  baseModRegistry,
  resolveTilePair,
  runStateTransactions,
  validateSetupConstraints,
  type MovementValidationContext,
  type MovementValidationHook,
  type ModRegistry,
  type TileType,
} from "./modding.ts";

export type { TileType } from "./modding.ts";
export type PlayerId = 1 | 2;
export type Position = { row: number; col: number };
export type Tile = { type: TileType };
export const MIN_BOARD_DIMENSION = 3;
export const MAX_BOARD_DIMENSION = 10;

export type PlayerState = {
  grid: Tile[][];
  exit: Position | null;
  position: Position | null;
  aura: number;
  cooldowns: Record<string, number>;
  turnCount: number;
  exitFound: boolean;
  exitFoundPosition: Position | null;
  exitAnnounced: boolean;
  revealed: Record<string, TileType>;
  statuses: Record<string, number>;
};

export type MatchPhase =
  | "setup"
  | "starting"
  | "playing"
  | "finished";

export type MatchState = {
  config: { rows: number; cols: number };
  phase: MatchPhase;
  setupPlayer: PlayerId;
  setupReady: Record<PlayerId, boolean>;
  activePlayer: PlayerId;
  turnNumber: number;
  actionTaken: boolean;
  winner: PlayerId | null;
  enabledMods: { id: string; version: string }[];
  modData: Record<string, unknown>;
  publicAnnouncements: { text: string; turn: number }[];
  players: Record<PlayerId, PlayerState>;
};

export type EngineResult =
  | { ok: true; state: MatchState; message: string }
  | { ok: false; state: MatchState; reason: string };

export type Action =
  | { type: "set-grid"; player: PlayerId; grid: Tile[][] }
  | { type: "set-exit"; player: PlayerId; exit: Position }
  | { type: "finish-setup"; player: PlayerId }
  | { type: "submit-setup"; player: PlayerId; grid: Tile[][]; exit: Position }
  | { type: "choose-start"; player: PlayerId; position: Position }
  | { type: "move"; player: PlayerId; to: Position; announcedTile?: TileType }
  | { type: "scan-exit"; player: PlayerId }
  | { type: "toggle-exit-announcement"; player: PlayerId }
  | { type: "end-turn"; player: PlayerId };

export function createGrid(rows: number, cols: number): Tile[][] {
  return Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => ({ type: "empty" as TileType }))
  );
}

function sameMods(
  expected: readonly { id: string; version: string }[],
  actual: ModRegistry
): boolean {
  return expected.length === actual.mods.length &&
    expected.every((mod, index) =>
      mod.id === actual.mods[index].id && mod.version === actual.mods[index].version
    );
}

export function createMatch(
  rows = 4,
  cols = 4,
  registry: ModRegistry = baseModRegistry
): MatchState {
  return {
    config: { rows, cols },
    phase: "setup",
    setupPlayer: 1,
    setupReady: { 1: false, 2: false },
    activePlayer: 1,
    turnNumber: 1,
    actionTaken: false,
    winner: null,
    enabledMods: registry.mods.map(mod => ({ ...mod })),
    modData: {},
    publicAnnouncements: [],
    players: {
      1: createPlayer(rows, cols),
      2: createPlayer(rows, cols),
    },
  };
}

function createPlayer(rows: number, cols: number): PlayerState {
  return {
    grid: createGrid(rows, cols),
    exit: null,
    position: null,
    aura: 0,
    cooldowns: {},
    turnCount: 1,
    exitFound: false,
    exitFoundPosition: null,
    exitAnnounced: false,
    revealed: {},
    statuses: {},
  };
}

function clone(state: MatchState): MatchState {
  return structuredClone(state);
}

function inBounds(state: MatchState, position: Position): boolean {
  return position.row >= 0 &&
    position.col >= 0 &&
    position.row < state.config.rows &&
    position.col < state.config.cols;
}

function samePosition(a: Position, b: Position): boolean {
  return a.row === b.row && a.col === b.col;
}

function key(position: Position): string {
  return `${position.row}:${position.col}`;
}

function opponent(player: PlayerId): PlayerId {
  return player === 1 ? 2 : 1;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function validateMatchState(state: MatchState): string | null {
  if (!state.config ||
      !Number.isInteger(state.config.rows) ||
      !Number.isInteger(state.config.cols) ||
      state.config.rows < 1 ||
      state.config.cols < 1) {
    return "A mod returned invalid board dimensions.";
  }
  for (const player of [1, 2] as const) {
    const playerState = state.players[player];
    if (!playerState ||
        !Number.isInteger(playerState.aura) ||
        !Array.isArray(playerState.grid) ||
        typeof playerState.statuses !== "object" ||
        typeof playerState.cooldowns !== "object") {
      return "A mod returned an invalid player state.";
    }
  }
  return null;
}

function runModStateTransaction(
  state: MatchState,
  registry: ModRegistry,
  event: string,
  player: PlayerId,
  action: unknown,
  auraChange?: number
): MatchState | Promise<MatchState> {
  const result = runStateTransactions(registry, state, {
    event,
    player,
    action,
    auraChange,
  });
  const validate = (draft: MatchState) => {
    const error = validateMatchState(draft);
    if (error) throw new Error(error);
    return draft;
  };
  return result instanceof Promise ? result.then(validate) : validate(result);
}

export function applyAction(
  state: MatchState,
  action: Action,
  registry: ModRegistry = baseModRegistry,
  skipActionValidation = false
): EngineResult | Promise<EngineResult> {
  if (!sameMods(state.enabledMods, registry)) {
    return {
      ok: false,
      state,
      reason: "The active mod registry does not match this match's configuration.",
    };
  }
  const next = clone(state);

  if (next.phase === "finished") {
    return { ok: false, state, reason: "The match has finished." };
  }

  if (!skipActionValidation && registry.actionValidationHooks.length > 0) {
    const player = action.player;
    const validateOne = (index: number): EngineResult | Promise<EngineResult> => {
      if (index >= registry.actionValidationHooks.length) {
        return applyAction(next, action, registry, true);
      }
      const validation = registry.actionValidationHooks[index]({
        state: next,
        player,
        action,
      });
      if (validation instanceof Promise) {
        return validation.then(result =>
          result.valid
            ? validateOne(index + 1)
            : ({ ok: false as const, state, reason: result.message })
        );
      }
      if (!validation.valid) {
        return { ok: false, state, reason: validation.message };
      }
      return validateOne(index + 1);
    };
    return validateOne(0);
  }

  switch (action.type) {
    case "set-grid": {
      if (next.phase !== "setup" || next.setupPlayer !== action.player) {
        return { ok: false, state, reason: "It is not this player's setup turn." };
      }
      if (action.grid.length !== next.config.rows ||
          action.grid.some(row => row.length !== next.config.cols)) {
        return { ok: false, state, reason: "Grid dimensions do not match the match." };
      }
      if (action.grid.some(row => row.some(tile => !registry.tiles.has(tile.type)))) {
        return { ok: false, state, reason: "Grid contains an unregistered tile type." };
      }
      const proposedGrid = action.grid.map(row => row.map(tile => ({ ...tile })));
      next.players[action.player].grid = proposedGrid;
      return { ok: true, state: next, message: "Grid updated." };
    }
    case "set-exit": {
      if (next.phase !== "setup" || next.setupPlayer !== action.player ||
          !inBounds(next, action.exit)) {
        return { ok: false, state, reason: "The exit is invalid." };
      }
      next.players[action.player].exit = { ...action.exit };
      return { ok: true, state: next, message: "Exit selected." };
    }
    case "finish-setup": {
      if (next.phase !== "setup" || next.setupPlayer !== action.player) {
        return { ok: false, state, reason: "It is not this player's setup turn." };
      }
      if (!next.players[action.player].exit) {
        return { ok: false, state, reason: "Select exactly one exit first." };
      }
      const opponentPlayer = next.players[opponent(action.player)];
      const validation = validateSetupConstraints(
        registry,
        next,
        action.player,
        next.players[action.player].grid,
        opponentPlayer.grid
      );
      if (!validation.valid) {
        return { ok: false, state, reason: validation.message };
      }
      if (action.player === 1) {
        next.setupPlayer = 2;
      } else {
        next.phase = "starting";
        next.setupPlayer = 1;
      }
      return { ok: true, state: next, message: "Setup complete." };
    }
    case "submit-setup": {
      if (next.phase !== "setup" || next.setupReady[action.player]) {
        return { ok: false, state, reason: "This player has already submitted their setup." };
      }
      if (action.grid.length !== next.config.rows ||
          action.grid.some(row => row.length !== next.config.cols)) {
        return { ok: false, state, reason: "Grid dimensions do not match the match." };
      }
      if (action.grid.some(row => row.some(tile => !registry.tiles.has(tile.type)))) {
        return { ok: false, state, reason: "Grid contains an unregistered tile type." };
      }
      if (!inBounds(next, action.exit)) {
        return { ok: false, state, reason: "The exit is invalid." };
      }

      const proposedGrid = action.grid.map(row => row.map(tile => ({ ...tile })));
      next.players[action.player].grid = proposedGrid;
      next.players[action.player].exit = { ...action.exit };
      const validation = validateSetupConstraints(
        registry,
        next,
        action.player,
        proposedGrid,
        next.players[opponent(action.player)].grid
      );
      if (!validation.valid) {
        return { ok: false, state, reason: validation.message };
      }

      next.setupReady[action.player] = true;
      if (next.setupReady[1] && next.setupReady[2]) {
        next.phase = "starting";
        next.setupPlayer = 1;
      }
      return { ok: true, state: next, message: "Setup submitted." };
    }
    case "choose-start": {
      if (next.phase !== "starting" || next.setupPlayer !== action.player ||
          !inBounds(next, action.position)) {
        return { ok: false, state, reason: "The starting square is invalid." };
      }
      next.players[action.player].position = { ...action.position };
      const player = next.players[action.player];
      const other = next.players[opponent(action.player)];
      const ownTile = player.grid[action.position.row][action.position.col];
      const opponentTile = other.grid[action.position.row][action.position.col];
      player.revealed[key(action.position)] = opponentTile.type;
      const resolutionResult = resolveTilePair(
        registry,
        action.player,
        [ownTile.type, opponentTile.type],
        player.statuses
      );
      const applyResolution = (resolution: { auraChange: number; statuses: Record<string, number> }) => {
        player.aura += resolution.auraChange;
        player.statuses = resolution.statuses;
        // Starting a player on a square is not an entered movement.
        if (action.player === 1) {
          next.setupPlayer = 2;
        } else {
          next.phase = "playing";
          next.activePlayer = 1;
        }
        try {
          const transaction = runModStateTransaction(
            next,
            registry,
            "movement",
            action.player,
            action,
            resolution.auraChange
          );
          const finish = (draft: MatchState): EngineResult => ({
            ok: true,
            state: draft,
            message: "Starting square selected.",
          });
          if (transaction instanceof Promise) {
            return transaction.then(finish).catch(error =>
              ({ ok: false as const, state, reason: toError(error).message })
            );
          }
          return finish(transaction);
        } catch (error) {
          return { ok: false as const, state, reason: toError(error).message };
        }
      };
      if (resolutionResult instanceof Promise) {
        return resolutionResult.then(applyResolution);
      }
      return applyResolution(resolutionResult);
    }
    case "toggle-exit-announcement": {
      if (next.phase !== "playing" || next.activePlayer !== action.player) {
        return { ok: false, state, reason: "It is not this player's turn." };
      }
      const player = next.players[action.player];
      if (player.exitAnnounced) {
        player.exitAnnounced = false;
        return { ok: true, state: next, message: "You cancelled the leaving announcement." };
      }
      if (!next.players[action.player].exitFound) {
        return { ok: false, state, reason: "The exit must be found before it can be announced." };
      }
      const playerExitOwner = opponent(action.player);
      const opponentExit = next.players[playerExitOwner].exit;
      if (!player.position || !opponentExit ||
          !withinOneTile(player.position, opponentExit)) {
        return {
          ok: false,
          state,
          reason: "You must be on or next to the exit to announce leaving.",
        };
      }
      next.players[action.player].exitAnnounced = !next.players[action.player].exitAnnounced;
      return {
        ok: true as const,
        state: next,
        message: next.players[action.player].exitAnnounced
          ? "You announced that you are leaving."
          : "You cancelled the leaving announcement.",
      };
    }
    case "scan-exit": {
      if (next.phase !== "playing" || next.activePlayer !== action.player) {
        return { ok: false, state, reason: "It is not this player's turn." };
      }
      if (next.actionTaken) {
        return { ok: false, state, reason: "This player has already acted this turn." };
      }
      const player = next.players[action.player];
      const opponentState = next.players[opponent(action.player)];
      if (!player.position || !opponentState.exit) {
        return { ok: false, state, reason: "The player or exit is not initialized." };
      }
      const found = orthogonallyNearby(player.position, opponentState.exit);
      if (found) {
        player.exitFound = true;
        player.exitFoundPosition = { ...opponentState.exit };
      } else {
        player.exitFound = false;
        player.exitFoundPosition = null;
      }
      next.actionTaken = true;
      const finish = (draft: MatchState): EngineResult => ({
        ok: true,
        state: draft,
        message: found ? "Exit scan: yes." : "Exit scan: no.",
      });
      try {
        const transaction = runModStateTransaction(
          next,
          registry,
          found ? "exit-discovery" : "exit-scan",
          action.player,
          action
        );
        return transaction instanceof Promise
          ? transaction.then(finish).catch(error =>
              ({ ok: false as const, state, reason: toError(error).message })
            )
          : finish(transaction);
      } catch (error) {
        return { ok: false as const, state, reason: toError(error).message };
      }
    }
    case "move": {
      if (next.phase !== "playing" || next.activePlayer !== action.player) {
        return { ok: false, state, reason: "It is not this player's turn." };
      }
      if (next.actionTaken) {
        return { ok: false, state, reason: "This player has already acted this turn." };
      }
      if (!inBounds(next, action.to)) {
        return { ok: false, state, reason: "The destination is outside the board." };
      }
      const player = next.players[action.player];
      if (!player.position) {
        return { ok: false, state, reason: "Choose a starting square first." };
      }
      const from = { ...player.position };
      const leavingFromCurrentSquare =
        player.exitAnnounced &&
        player.exitFound &&
        samePosition(from, action.to);
      const cooldownExpiresBefore = player.cooldowns[key(action.to)];
      if (cooldownExpiresBefore && cooldownExpiresBefore >= player.turnCount) {
        return { ok: false, state, reason: "That square is on cooldown." };
      }

      const movementValidation = leavingFromCurrentSquare
        ? { valid: true as const }
        : runMovementValidationHooks(registry, {
            state: next,
            player: action.player,
            from,
            to: { ...action.to },
            action,
          }, from, action.to);
      const applyMovement = (
        validation: { valid: true } | { valid: false; reason: string }
      ): EngineResult | Promise<EngineResult> => {
        if (!validation.valid) {
          return { ok: false, state, reason: validation.reason };
        }

        player.cooldowns[key(from)] = player.turnCount + 1;
        player.position = { ...action.to };

        const opponentState = next.players[opponent(action.player)];
        const ownTile = player.grid[action.to.row][action.to.col];
        const opponentTile = opponentState.grid[action.to.row][action.to.col];
        player.revealed[key(action.to)] = opponentTile.type;
        const resolutionResult = resolveTilePair(
          registry,
          action.player,
          [ownTile.type, opponentTile.type],
          player.statuses
        );
        const applyResolution = (resolution: { auraChange: number; statuses: Record<string, number> }) => {
          const auraChange = resolution.auraChange;
          player.aura += auraChange;
          player.statuses = resolution.statuses;
          next.actionTaken = true;
          try {
            const transaction = runModStateTransaction(
              next,
              registry,
              "movement",
              action.player,
              action,
              auraChange
            );
            const finish = (draft: MatchState): EngineResult => {
              const movedPlayer = draft.players[action.player];
              if (movedPlayer.exitAnnounced && movedPlayer.exitFound &&
                  draft.players[opponent(action.player)].exit &&
                  samePosition(draft.players[opponent(action.player)].exit!, action.to)) {
                draft.phase = "finished";
                draft.actionTaken = true;
                const movedOpponent = draft.players[opponent(action.player)];
                if (movedPlayer.aura > movedOpponent.aura) draft.winner = action.player;
                else if (movedOpponent.aura > movedPlayer.aura) draft.winner = opponent(action.player);
                else draft.winner = action.player;
                return {
                  ok: true,
                  state: draft,
                  message: `You left the board. Aura change: ${auraChange}.`,
                };
              }
              return {
                ok: true,
                state: draft,
                message: `Moved. Aura change: ${auraChange}.`,
              };
            };
            if (transaction instanceof Promise) {
              return transaction.then(finish).catch(error =>
                ({ ok: false as const, state, reason: toError(error).message })
              );
            }
            return finish(transaction);
          } catch (error) {
            return { ok: false as const, state, reason: toError(error).message };
          }
        };
        if (resolutionResult instanceof Promise) {
          return resolutionResult.then(applyResolution);
        }
        return applyResolution(resolutionResult);
      };
      return movementValidation instanceof Promise
        ? movementValidation.then(applyMovement)
        : applyMovement(movementValidation);
    }
    case "end-turn": {
      if (next.phase !== "playing" || next.activePlayer !== action.player) {
        return { ok: false, state, reason: "It is not this player's turn." };
      }
      if (!next.actionTaken) {
        return { ok: false, state, reason: "Take an action before ending the turn." };
      }
      next.activePlayer = opponent(action.player);
      const endingPlayer = next.players[action.player];
      endingPlayer.turnCount += 1;
      for (const [position, expiresAtTurn] of Object.entries(endingPlayer.cooldowns)) {
        if (expiresAtTurn < endingPlayer.turnCount) {
          delete endingPlayer.cooldowns[position];
        }
      }
      if (action.player === 2) next.turnNumber += 1;
      next.actionTaken = false;
      const finishingState = next;
      try {
        const transaction = runModStateTransaction(
          finishingState,
          registry,
          "turn-end",
          action.player,
          action
        );
        const finish = (draft: MatchState): EngineResult | Promise<EngineResult> => {
          try {
            const nextTurn = runModStateTransaction(
              draft,
              registry,
              "turn-start",
              draft.activePlayer,
              action
            );
            const done = (started: MatchState): EngineResult => ({
              ok: true,
              state: started,
              message: "Turn ended.",
            });
            if (nextTurn instanceof Promise) {
              return nextTurn.then(done).catch(error =>
                ({ ok: false as const, state, reason: toError(error).message })
              );
            }
            return done(nextTurn);
          } catch (error) {
            return { ok: false as const, state, reason: toError(error).message };
          }
        };
        if (transaction instanceof Promise) {
          return transaction.then(finish).catch(error =>
            ({ ok: false, state, reason: toError(error).message })
          );
        }
        return finish(transaction);
      } catch (error) {
        return { ok: false, state, reason: toError(error).message };
      }
    }
  }
}

export async function getValidMovePositions(
  state: MatchState,
  playerId: PlayerId,
  registry: ModRegistry = baseModRegistry
): Promise<Position[]> {
  if (!sameMods(state.enabledMods, registry)) {
    throw new Error("The active mod registry does not match this match's configuration.");
  }
  if (state.phase !== "playing" ||
      state.activePlayer !== playerId ||
      state.actionTaken) {
    return [];
  }

  const player = state.players[playerId];
  if (!player.position) return [];

  const from = { ...player.position };
  const positions: Position[] = [];
  for (let row = 0; row < state.config.rows; row++) {
    for (let col = 0; col < state.config.cols; col++) {
      const to = { row, col };
      const cooldownExpiresBefore = player.cooldowns[key(to)];
      if (cooldownExpiresBefore && cooldownExpiresBefore >= player.turnCount) {
        continue;
      }

      const leavingFromCurrentSquare =
        player.exitAnnounced &&
        player.exitFound &&
        samePosition(from, to);
      const validation = leavingFromCurrentSquare
        ? { valid: true as const }
        : await runMovementValidationHooks(
            registry,
            {
              state,
              player: playerId,
              from,
              to,
              action: { type: "move", player: playerId, to },
            },
            from,
            to
          );
      if (validation.valid) positions.push(to);
    }
  }
  return positions;
}

export function orthogonallyNearby(a: Position, b: Position): boolean {
  return samePosition(a, b) ||
    (Math.abs(a.row - b.row) === 1 && a.col === b.col) ||
    (Math.abs(a.col - b.col) === 1 && a.row === b.row);
}

export function withinOneTile(a: Position, b: Position): boolean {
  return Math.abs(a.row - b.row) <= 1 &&
    Math.abs(a.col - b.col) <= 1;
}

function runMovementValidationHooks(
  registry: ModRegistry,
  context: MovementValidationContext,
  from: Position,
  to: Position
): { valid: true } | { valid: false; reason: string } |
  Promise<{ valid: true } | { valid: false; reason: string }> {
  const validate = (
    index: number
  ): { valid: true } | { valid: false; reason: string } |
    Promise<{ valid: true } | { valid: false; reason: string }> => {
    if (index >= registry.movementValidationHooks.length) {
      return adjacentKingMove(from, to)
        ? { valid: true }
        : { valid: false, reason: "Move exactly one adjacent square." };
    }

    let result: ReturnType<MovementValidationHook>;
    try {
      result = registry.movementValidationHooks[index]({
        ...context,
        state: structuredClone(context.state),
      });
    } catch (error) {
      return { valid: false, reason: toError(error).message };
    }

    const handleResult = (validation: Awaited<typeof result>) => {
      if (validation === undefined) return validate(index + 1);
      if (!validation || typeof validation !== "object" ||
          typeof validation.valid !== "boolean") {
        return {
          valid: false as const,
          reason: "A mod returned an invalid movement validation result.",
        };
      }
      return validation.valid
        ? { valid: true as const }
        : {
            valid: false as const,
            reason: typeof validation.message === "string" && validation.message
              ? validation.message
              : "The movement rule rejected this move.",
          };
    };

    if (result instanceof Promise) {
      return result
        .then(handleResult)
        .catch(error => ({ valid: false as const, reason: toError(error).message }));
    }
    return handleResult(result);
  };

  return validate(0);
}

export function adjacentKingMove(a: Position, b: Position): boolean {
  return Math.abs(a.row - b.row) <= 1 &&
    Math.abs(a.col - b.col) <= 1 &&
    !samePosition(a, b);
}
