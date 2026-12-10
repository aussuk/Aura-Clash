export type TileType = string;
export type PlayerId = 1 | 2;

export type TileDefinition = {
  type: TileType;
  aura: number;
  description?: string;
  display: {
    symbol?: string;
    backgroundColor?: string;
    textColor?: string;
    image?: string;
  };
};

export type RegisteredTileDefinition = Omit<TileDefinition, "display"> & {
  display: {
    symbol: string;
    backgroundColor: string;
    textColor: string;
    image?: string;
  };
};

export type StatusPresentation =
  | { kind: "symbols"; maxSymbols?: number }
  | { kind: "count" };

export type StatusDefinition = {
  id: string;
  name: string;
  symbol: string;
  visible?: boolean;
  style?: {
    backgroundColor?: string;
    color?: string;
  };
  description?: string;
  moveAnnouncement?: {
    prompt: string;
  };
  presentation?: StatusPresentation;
};

export type RegisteredStatusDefinition = Omit<StatusDefinition, "presentation"> & {
  presentation: StatusPresentation;
};

export type ModMetadata = {
  id: string;
  version: string;
};

export type SetupScope = "match" | "player";

export type SetupValidationContext = {
  match: unknown;
  player: PlayerId;
  grid: readonly (readonly RegisteredTileDefinition[])[];
  opponentGrid: readonly (readonly RegisteredTileDefinition[])[];
};

export type SetupValidationResult = {
  valid: boolean;
  message?: string;
};

export type TileCountSetupConstraint = {
  kind: "tile-count";
  id: string;
  name: string;
  scope: SetupScope;
  tileType: TileType;
  min?: number;
  max?: number;
  exact?: number;
};

export type CustomSetupConstraint = {
  kind: "custom";
  id: string;
  name: string;
  scope: SetupScope;
  validate(context: SetupValidationContext): SetupValidationResult | boolean;
};

export type SetupConstraint =
  | TileCountSetupConstraint
  | CustomSetupConstraint;

export type ModEventType =
  | "turn-start"
  | "turn-end"
  | "movement"
  | "tile-resolution"
  | "exit-scan"
  | "exit-discovery"
  | "game-completion"
  | string;

export type GameStateDraft = {
  [key: string]: unknown;
};

export type ModStateTransactionContext = {
  event: ModEventType;
  player: PlayerId;
  action: unknown;
  state: GameStateDraft;
  auraChange?: number;
  previousPosition?: unknown;
  position?: unknown;
  ownTile?: TileType;
  opponentTile?: TileType;
  announcements: (text: string) => void;
};

export type ActionValidationContext = {
  state: unknown;
  player: PlayerId;
  action: unknown;
};

export type ActionValidationResult =
  | { valid: true }
  | { valid: false; message: string };

export type ActionValidationHook = (
  context: ActionValidationContext
) => ActionValidationResult | Promise<ActionValidationResult>;

export type MovementValidationContext = {
  state: unknown;
  player: PlayerId;
  from: { row: number; col: number };
  to: { row: number; col: number };
  action: unknown;
};

export type MovementValidationHook = (
  context: MovementValidationContext
) => ActionValidationResult | void | Promise<ActionValidationResult | void>;

export type ModStateTransactionHook = (
  context: ModStateTransactionContext
) => void | Promise<void>;

export type TileResolutionContext = {
  player: PlayerId;
  tiles: readonly [TileType, TileType];
  statuses: Readonly<Record<string, number>>;
};

export type TileResolutionEffect = {
  auraDelta?: number;
  auraOverride?: number;
  statusDeltas?: Record<string, number>;
};

export type TileResolutionHook = (
  context: TileResolutionContext
) => TileResolutionEffect | void | Promise<TileResolutionEffect | void>;

export type TileResolutionHookRegistration = {
  hook: TileResolutionHook;
  priority: number;
};

export type GameMod = {
  id: string;
  version: string;
  name?: string;
  setup(api: ModRegistrationApi): void;
};

export type ModRegistrationApi = {
  registerTile(definition: TileDefinition): void;
  registerStatus(definition: StatusDefinition): void;
  onTileResolution(
    hook: TileResolutionHook,
    options?: { priority?: number }
  ): void;
  onStateTransaction(hook: ModStateTransactionHook): void;
  registerSetupConstraint(constraint: SetupConstraint): void;
  onActionValidation(hook: ActionValidationHook): void;
  onMovementValidation(hook: MovementValidationHook): void;
};

export type ModRegistry = {
  readonly mods: readonly ModMetadata[];
  readonly tiles: ReadonlyMap<TileType, RegisteredTileDefinition>;
  readonly statuses: ReadonlyMap<string, RegisteredStatusDefinition>;
  readonly tileResolutionHooks: readonly TileResolutionHookRegistration[];
  readonly stateTransactionHooks: readonly ModStateTransactionHook[];
  readonly setupConstraints: readonly SetupConstraint[];
  readonly actionValidationHooks: readonly ActionValidationHook[];
  readonly movementValidationHooks: readonly MovementValidationHook[];
};

export type TileResolution = {
  auraChange: number;
  statuses: Record<string, number>;
};

const BASE_TILES: RegisteredTileDefinition[] = [
  {
    type: "empty",
    aura: 0,
    description: "This tile contributes no Aura when a move resolves on it.",
    display: { symbol: "", backgroundColor: "rgba(255,255,255,.03)", textColor: "#94a3b8" },
  },
  {
    type: "treasure",
    aura: 1,
    description: "This tile adds 1 Aura to the move's tile resolution.",
    display: { symbol: "+", backgroundColor: "#065f46", textColor: "#b7f5e9" },
  },
  {
    type: "trap",
    aura: -1,
    description: "This tile removes 1 Aura from the move's tile resolution.",
    display: { symbol: "×", backgroundColor: "#3b0f0f", textColor: "#ffd7d7" },
  },
];

export function createModRegistry(mods: readonly GameMod[] = []): ModRegistry {
  const tiles = new Map<TileType, RegisteredTileDefinition>();
  const statuses = new Map<string, RegisteredStatusDefinition>();
  const hooks: TileResolutionHookRegistration[] = [];
  const stateTransactionHooks: ModStateTransactionHook[] = [];
  const setupConstraints: SetupConstraint[] = [];
  const actionValidationHooks: ActionValidationHook[] = [];
  const movementValidationHooks: MovementValidationHook[] = [];
  const metadata: ModMetadata[] = [];
  const modIds = new Set<string>();

  for (const tile of BASE_TILES) {
    tiles.set(tile.type, { ...tile });
  }

  for (const mod of [...mods].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!mod.id.trim() || !mod.version.trim()) {
      throw new Error("Every mod must have a non-empty id and version.");
    }
    if (modIds.has(mod.id)) {
      throw new Error(`Duplicate mod id: ${mod.id}.`);
    }
    modIds.add(mod.id);
    metadata.push({ id: mod.id, version: mod.version });

    mod.setup({
      registerTile(definition) {
        if (!definition || typeof definition !== "object") {
          throw new Error(`Mod ${mod.id} registered an invalid tile.`);
        }
        const display = definition?.display;
        const symbol = display?.symbol ?? "";
        const backgroundColor =
          display?.backgroundColor ?? "rgba(255,255,255,.03)";
        const textColor = display?.textColor ?? "#94a3b8";
        if (typeof definition.type !== "string" ||
            !definition.type.trim() ||
            !Number.isFinite(definition.aura) ||
        (definition.description !== undefined &&
          typeof definition.description !== "string") ||
            !display ||
            (display.symbol !== undefined && typeof display.symbol !== "string") ||
            typeof backgroundColor !== "string" ||
            !backgroundColor.trim() ||
            (display.backgroundColor !== undefined &&
              typeof display.backgroundColor !== "string") ||
            typeof textColor !== "string" ||
            !textColor.trim() ||
            (display.textColor !== undefined &&
              typeof display.textColor !== "string") ||
            (display.image !== undefined &&
              (typeof display.image !== "string" || !display.image.trim()))) {
          throw new Error(`Mod ${mod.id} registered an invalid tile.`);
        }
        if (tiles.has(definition.type)) {
          throw new Error(`Duplicate tile type: ${definition.type}.`);
        }
        tiles.set(definition.type, {
          type: definition.type,
          aura: definition.aura,
          ...(definition.description === undefined
            ? {}
            : { description: definition.description.trim() }),
          display: {
            symbol,
            backgroundColor,
            textColor,
            ...(display.image === undefined ? {} : { image: display.image }),
          },
        });
      },
      registerStatus(definition) {
        const presentation = definition.presentation ?? { kind: "symbols" };
        const invalidStyle =
          definition.style !== undefined &&
          (typeof definition.style !== "object" ||
            (definition.style.backgroundColor !== undefined &&
              (typeof definition.style.backgroundColor !== "string" ||
                !definition.style.backgroundColor.trim())) ||
            (definition.style.color !== undefined &&
              (typeof definition.style.color !== "string" ||
                !definition.style.color.trim())));
        const invalidPresentation =
          (presentation.kind !== "symbols" && presentation.kind !== "count") ||
          (presentation.kind === "symbols" &&
            presentation.maxSymbols !== undefined &&
            (!Number.isInteger(presentation.maxSymbols) || presentation.maxSymbols < 1));
        const invalidMoveAnnouncement =
          definition.moveAnnouncement !== undefined &&
          (typeof definition.moveAnnouncement !== "object" ||
            typeof definition.moveAnnouncement.prompt !== "string" ||
            !definition.moveAnnouncement.prompt.trim());
        if (typeof definition.id !== "string" ||
            !definition.id.trim() ||
            typeof definition.name !== "string" ||
            !definition.name.trim() ||
            typeof definition.symbol !== "string" ||
            !definition.symbol.trim() ||
            (definition.visible !== undefined && typeof definition.visible !== "boolean") ||
            (definition.description !== undefined && typeof definition.description !== "string") ||
            invalidStyle ||
            invalidPresentation ||
            invalidMoveAnnouncement) {
          throw new Error(`Mod ${mod.id} registered an invalid status.`);
        }
        if (statuses.has(definition.id)) {
          throw new Error(`Duplicate status id: ${definition.id}.`);
        }
        statuses.set(definition.id, {
          ...definition,
          style: definition.style ? { ...definition.style } : undefined,
          presentation: { ...presentation },
        });
      },
      onTileResolution(hook, options) {
        hooks.push({ hook, priority: options?.priority ?? 0 });
      },
      onStateTransaction(hook) {
        stateTransactionHooks.push(hook);
      },
      registerSetupConstraint(constraint) {
        if (!constraint.id.trim() ||
            !constraint.name.trim() ||
            (constraint.scope !== "match" && constraint.scope !== "player")) {
          throw new Error(`Mod ${mod.id} registered an invalid setup constraint.`);
        }
        if (setupConstraints.some(item => item.id === constraint.id)) {
          throw new Error(`Duplicate setup constraint id: ${constraint.id}.`);
        }
        if (constraint.kind === "tile-count") {
          if (!constraint.tileType.trim()) {
            throw new Error(`Mod ${mod.id} registered an invalid tile-count constraint.`);
          }
          const bounds = [constraint.min, constraint.max, constraint.exact].filter(
            value => value !== undefined
          );
          if (bounds.length === 0 ||
              bounds.some(value => !Number.isInteger(value) || value! < 0)) {
            throw new Error(`Mod ${mod.id} registered an invalid tile count.`);
          }
          if (constraint.exact !== undefined &&
              (constraint.min !== undefined || constraint.max !== undefined)) {
            throw new Error(`Mod ${mod.id} cannot combine exact and min/max tile counts.`);
          }
        } else if (typeof constraint.validate !== "function") {
          throw new Error(`Mod ${mod.id} registered an invalid custom setup constraint.`);
        }
        setupConstraints.push({ ...constraint });
      },
      onActionValidation(hook) {
        if (typeof hook !== "function") {
          throw new Error(`Mod ${mod.id} registered an invalid action validation hook.`);
        }
        actionValidationHooks.push(hook);
      },
      onMovementValidation(hook) {
        if (typeof hook !== "function") {
          throw new Error(`Mod ${mod.id} registered an invalid movement validation hook.`);
        }
        movementValidationHooks.push(hook);
      },
    });
  }

  return {
    mods: metadata,
    tiles,
    statuses,
    tileResolutionHooks: hooks,
    stateTransactionHooks,
    setupConstraints,
    actionValidationHooks,
    movementValidationHooks,
  };
}

export const baseModRegistry = createModRegistry();

export function runStateTransactions<T extends object>(
  registry: ModRegistry,
  state: T,
  context: Omit<ModStateTransactionContext, "state" | "announcements">
): T | Promise<T> {
  const draft = structuredClone(state) as T;
  const run = (index: number): T | Promise<T> => {
    if (index >= registry.stateTransactionHooks.length) return draft;
    const result = registry.stateTransactionHooks[index]({
      ...context,
      state: draft as unknown as GameStateDraft,
      announcements: text => {
        const target = draft as unknown as {
          publicAnnouncements?: { text: string; turn: number }[];
        };
        if (!target.publicAnnouncements) target.publicAnnouncements = [];
        target.publicAnnouncements.push({
          text,
          turn: (draft as unknown as { turnNumber?: number }).turnNumber ?? 1,
        });
      },
    });
    if (result instanceof Promise) {
      return result.then(() => run(index + 1));
    }
    return run(index + 1);
  };
  return run(0);
}

export function resolveTilePair(
  registry: ModRegistry,
  player: PlayerId,
  tiles: readonly [TileType, TileType],
  currentStatuses: Readonly<Record<string, number>>
): TileResolution | Promise<TileResolution> {
  let auraChange = 0;
  for (const type of tiles) {
    const definition = registry.tiles.get(type);
    if (!definition) {
      throw new Error(`Unregistered tile type: ${type}.`);
    }
    auraChange += definition.aura;
  }

  const statuses = { ...currentStatuses };
  const applyHook = (
    index: number
  ): TileResolution | Promise<TileResolution> => {
    if (index >= registry.tileResolutionHooks.length) {
      return { auraChange, statuses };
    }
    const orderedHooks = [...registry.tileResolutionHooks].sort(
      (a, b) => a.priority - b.priority
    );
    const hookResult = orderedHooks[index].hook({
      player,
      tiles,
      statuses: { ...statuses },
    });
    if (hookResult instanceof Promise) {
      return hookResult.then(effect =>
        applyEffect(effect, index)
      );
    }
    return applyEffect(hookResult, index);
  };

  const applyEffect = (
    effect: TileResolutionEffect | void,
    index: number
  ): TileResolution | Promise<TileResolution> => {
    if (!effect) return applyHook(index + 1);

    const auraDelta = effect.auraDelta ?? 0;
    if (!Number.isFinite(auraDelta)) {
      throw new Error("A tile-resolution hook returned an invalid aura delta.");
    }
    auraChange += auraDelta;
    if (effect.auraOverride !== undefined) {
      if (!Number.isFinite(effect.auraOverride)) {
        throw new Error("A tile-resolution hook returned an invalid aura override.");
      }
      auraChange = effect.auraOverride;
    }

    for (const [status, delta] of Object.entries(effect.statusDeltas ?? {})) {
      if (!status.trim() || !Number.isInteger(delta)) {
        throw new Error("A tile-resolution hook returned an invalid status change.");
      }
      if (!registry.statuses.has(status)) {
        throw new Error(`A tile-resolution hook used an unregistered status: ${status}.`);
      }
      const count = (statuses[status] ?? 0) + delta;
      if (count < 0) {
        throw new Error(`A tile-resolution hook removed unavailable status: ${status}.`);
      }
      if (count === 0) delete statuses[status];
      else statuses[status] = count;
    }
    return applyHook(index + 1);
  };

  return applyHook(0);
}

export function validateSetupConstraints(
  registry: ModRegistry,
  match: unknown,
  player: PlayerId,
  grid: readonly (readonly unknown[])[],
  opponentGrid: readonly (readonly unknown[])[]
): { valid: true } | { valid: false; message: string } {
  for (const constraint of registry.setupConstraints) {
    if (constraint.scope === "match" && constraint.id) {
      // Match constraints are evaluated once for each player's grid below,
      // while custom and tile-count constraints retain their own scope.
    }
    if (constraint.kind === "tile-count") {
      const tileCount = grid.flat().filter(tile =>
        typeof tile === "object" &&
        tile !== null &&
        "type" in tile &&
        (tile as { type: string }).type === constraint.tileType
      ).length;
      if (constraint.exact !== undefined && tileCount !== constraint.exact) {
        return {
          valid: false,
          message: `${constraint.name}: expected exactly ${constraint.exact} "${constraint.tileType}" tile(s); found ${tileCount}.`,
        };
      }
      if (constraint.min !== undefined && tileCount < constraint.min) {
        return {
          valid: false,
          message: `${constraint.name}: expected at least ${constraint.min} "${constraint.tileType}" tile(s); found ${tileCount}.`,
        };
      }
      if (constraint.max !== undefined && tileCount > constraint.max) {
        return {
          valid: false,
          message: `${constraint.name}: expected at most ${constraint.max} "${constraint.tileType}" tile(s); found ${tileCount}.`,
        };
      }
      continue;
    }

    const result = constraint.validate({
      match,
      player,
      grid: grid as readonly (readonly RegisteredTileDefinition[])[],
      opponentGrid: opponentGrid as readonly (readonly RegisteredTileDefinition[])[],
    });
    if (result === false) {
      return { valid: false, message: `${constraint.name}: grid is invalid.` };
    }
    if (typeof result === "object" && !result.valid) {
      return {
        valid: false,
        message: `${constraint.name}: ${result.message ?? "grid is invalid."}`,
      };
    }
  }
  return { valid: true };
}