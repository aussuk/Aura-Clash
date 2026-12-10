import {
  getQuickJS,
  type QuickJSContext,
  type QuickJSWASMModule,
} from "quickjs-emscripten";
import type {
  ActionValidationContext,
  ActionValidationResult,
  GameMod,
  ModRegistrationApi,
  MovementValidationContext,
  MovementValidationHook,
  ModStateTransactionContext,
  SetupValidationContext,
  TileResolutionContext,
  TileResolutionEffect,
} from "../../src/game/modding.ts";
import type { ModManifest } from "../../src/game/modPackages.ts";

const MOD_MEMORY_LIMIT_BYTES = 8 * 1024 * 1024;
const MOD_STACK_LIMIT_BYTES = 512 * 1024;
const MOD_SETUP_BUDGET_MS = 500;
const MOD_HOOK_BUDGET_MS = 100;
const MAX_HOOK_DATA_CHARS = 300_000;

export type UploadedOnlineMod = {
  manifest: ModManifest;
  archiveHash: string;
  archiveBase64: string;
  entrySource: string;
};

export type OnlineModRuntime = Omit<UploadedOnlineMod, "archiveBase64">;

export type IsolatedOnlineMod = {
  mod: GameMod;
  dispose(): void;
};

type ModDeclarations = {
  tiles: Parameters<ModRegistrationApi["registerTile"]>[0][];
  statuses: Parameters<ModRegistrationApi["registerStatus"]>[0][];
  constraints: Array<{
    kind: "tile-count" | "custom";
    id: string;
    name: string;
    scope: "match" | "player";
    tileType?: string;
    min?: number;
    max?: number;
    exact?: number;
  }>;
  hooks: {
    resolution: boolean;
    transaction: boolean;
    validation: boolean;
    movementValidation: boolean;
  };
};

let quickJSReady: Promise<QuickJSWASMModule> | null = null;

export function configureOnlineModRuntime(
  module: QuickJSWASMModule | Promise<QuickJSWASMModule>
): void {
  quickJSReady = Promise.resolve(module);
}

export async function createIsolatedOnlineMod(
  uploaded: OnlineModRuntime
): Promise<IsolatedOnlineMod> {
  const QuickJS = await (quickJSReady ??= getQuickJS());
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(MOD_MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(MOD_STACK_LIMIT_BYTES);
  let deadline = Date.now() + MOD_SETUP_BUDGET_MS;
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const context = runtime.newContext();

  const dispose = () => {
    context.dispose();
    runtime.dispose();
  };

  try {
    const source = uploaded.entrySource
      .replace(/\bexport\s+default\s*/, "")
      .trim()
      .replace(/;\s*$/, "");
    if (/\bimport\s*(?:[\s\S]*?\s+from\s*)?["'`]|(?:^|\s)export\s/m.test(source)) {
      throw new Error("Online mod entries must be self-contained JavaScript with a default export.");
    }

    const bootstrap = `
      const __acStringify = JSON.stringify;
      const __acParse = JSON.parse;
      const __acSerialize = value => {
        const result = __acStringify(value);
        if (typeof result === "string" && result.length > ${MAX_HOOK_DATA_CHARS}) {
          throw new Error("The mod registration or result exceeds the data limit.");
        }
        return result;
      };
      globalThis.__acDeclarations = { tiles: [], statuses: [], constraints: [], hooks: {} };
      globalThis.__acHooks = {};
      globalThis.__acApi = {
        registerTile(value) {
          __acDeclarations.tiles.push(__acParse(__acSerialize(value)));
        },
        registerStatus(value) {
          __acDeclarations.statuses.push(__acParse(__acSerialize(value)));
        },
        onTileResolution(hook, options) {
          __acHooks.resolution = hook;
          __acHooks.resolutionPriority = options && options.priority;
        },
        onStateTransaction(hook) { __acHooks.transaction = hook; },
        registerSetupConstraint(value) {
          const definition = { ...value };
          if (definition.kind === "custom" && typeof definition.validate === "function") {
            __acHooks["constraint:" + definition.id] = definition.validate;
            delete definition.validate;
          }
          __acDeclarations.constraints.push(__acParse(__acSerialize(definition)));
        },
        onActionValidation(hook) { __acHooks.validation = hook; },
        onMovementValidation(hook) { __acHooks.movementValidation = hook; }
      };
      const __acMod = (${source});
      if (!__acMod || typeof __acMod.setup !== "function") {
        throw new Error("The default export must provide setup(api).");
      }
      __acMod.setup(__acApi);
      __acSerialize({
        tiles: __acDeclarations.tiles,
        statuses: __acDeclarations.statuses,
        constraints: __acDeclarations.constraints,
        hooks: {
          resolution: typeof __acHooks.resolution === "function",
          transaction: typeof __acHooks.transaction === "function",
          validation: typeof __acHooks.validation === "function",
          movementValidation: typeof __acHooks.movementValidation === "function"
        }
      });
    `;
    const declarations = evaluateJson<ModDeclarations>(context, bootstrap);
    if (!declarations || !Array.isArray(declarations.tiles) ||
        !Array.isArray(declarations.statuses) ||
        !Array.isArray(declarations.constraints)) {
      throw new Error("The mod setup returned invalid registrations.");
    }

    const mod: GameMod = {
      id: uploaded.manifest.id,
      version: uploaded.manifest.version,
      name: uploaded.manifest.name,
      setup(api) {
        for (const tile of declarations.tiles) api.registerTile(tile);
        for (const status of declarations.statuses) api.registerStatus(status);
        for (const constraint of declarations.constraints) {
          if (constraint.kind === "tile-count") {
            api.registerSetupConstraint({
              kind: "tile-count",
              id: constraint.id,
              name: constraint.name,
              scope: constraint.scope,
              tileType: constraint.tileType!,
              ...(constraint.min === undefined ? {} : { min: constraint.min }),
              ...(constraint.max === undefined ? {} : { max: constraint.max }),
              ...(constraint.exact === undefined ? {} : { exact: constraint.exact }),
            });
          } else {
            const hookName = `constraint:${constraint.id}`;
            api.registerSetupConstraint({
              kind: "custom",
              id: constraint.id,
              name: constraint.name,
              scope: constraint.scope,
              validate: setupContext =>
                invoke<SetupValidationContext, boolean | { valid: boolean; message?: string }>(
                  context,
                  () => deadline = Date.now() + MOD_HOOK_BUDGET_MS,
                  hookName,
                  setupContext
                ),
            });
          }
        }
        if (declarations.hooks.resolution) {
          const priority = evaluateJson<number | null>(
            context,
            "JSON.stringify(__acHooks.resolutionPriority ?? null)"
          );
          api.onTileResolution(
            tileContext => invoke<TileResolutionContext, TileResolutionEffect | void>(
              context,
              () => deadline = Date.now() + MOD_HOOK_BUDGET_MS,
              "resolution",
              tileContext
            ),
            { priority: typeof priority === "number" && Number.isFinite(priority) ? priority : 0 }
          );
        }
        if (declarations.hooks.transaction) {
          api.onStateTransaction(transactionContext => {
            const input = {
              ...transactionContext,
              announcements: undefined,
            };
            const result = invoke<
              typeof input,
              { state?: unknown; announcements?: unknown }
            >(
              context,
              () => deadline = Date.now() + MOD_HOOK_BUDGET_MS,
              "transaction",
              input
            );
            if (!result || typeof result !== "object" ||
                !result.state || typeof result.state !== "object" ||
                Array.isArray(result.state) ||
                !Array.isArray(result.announcements) ||
                result.announcements.some(text => typeof text !== "string")) {
              throw new Error("The mod returned an invalid state transaction.");
            }
            Object.assign(transactionContext.state, result.state);
            for (const announcement of result.announcements) {
              transactionContext.announcements(announcement as string);
            }
          });
        }
        if (declarations.hooks.validation) {
          api.onActionValidation(actionContext =>
            invoke<ActionValidationContext, ActionValidationResult>(
              context,
              () => deadline = Date.now() + MOD_HOOK_BUDGET_MS,
              "validation",
              actionContext
            )
          );
        }
        if (declarations.hooks.movementValidation) {
          api.onMovementValidation(movementContext => {
            const result = invoke<
              MovementValidationContext,
              Awaited<ReturnType<MovementValidationHook>> | null
            >(
              context,
              () => deadline = Date.now() + MOD_HOOK_BUDGET_MS,
              "movementValidation",
              movementContext
            );
            return result ?? undefined;
          });
        }
      },
    };

    return { mod, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

function evaluateJson<T>(context: QuickJSContext, code: string): T {
  const result = context.evalCode(code, "online-mod.js");
  if (result.error) {
    const error = context.dump(result.error) as { message?: unknown } | string;
    result.error.dispose();
    throw new Error(
      typeof error === "string"
        ? error
        : typeof error?.message === "string"
          ? error.message
          : "The online mod failed in its isolated runtime."
    );
  }

  const value = context.dump(result.value);
  result.value.dispose();
  if (typeof value !== "string") {
    throw new Error("The online mod returned a non-serializable value.");
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new Error("The online mod returned invalid JSON data.");
  }
}

function invoke<Input, Output>(
  context: QuickJSContext,
  resetDeadline: () => void,
  hookName: string,
  input: Input
): Output {
  resetDeadline();
  const serializedInput = JSON.stringify(input);
  if (serializedInput === undefined || serializedInput.length > MAX_HOOK_DATA_CHARS) {
    throw new Error("The game supplied an unserializable mod context.");
  }
  const inputValue = context.newString(serializedInput);
  context.setProp(context.global, "__acInput", inputValue);
  inputValue.dispose();

  const hookLiteral = JSON.stringify(hookName);
  const result = evaluateJson<Output>(
    context,
    `(() => {
      const hook = __acHooks[${hookLiteral}];
      if (typeof hook !== "function") throw new Error("The registered mod hook is missing.");
      const input = __acParse(__acInput);
      if (${hookLiteral} === "transaction") {
        const announcements = [];
        input.announcements = text => {
          if (typeof text !== "string") throw new Error("Public announcements must be strings.");
          announcements.push(text);
        };
        const returned = hook(input);
        if (returned && typeof returned.then === "function") {
          throw new Error("Online mod hooks must complete synchronously.");
        }
        return __acSerialize({ state: input.state, announcements });
      }
      const returned = hook(input);
      if (returned && typeof returned.then === "function") {
        throw new Error("Online mod hooks must complete synchronously.");
      }
      return __acSerialize(returned === undefined ? null : returned);
    })()`
  );
  return result;
}
