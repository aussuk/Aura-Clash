import type {
  GameMod,
  StatusDefinition,
  TileDefinition,
  ModRegistrationApi,
  TileResolutionContext,
  TileResolutionEffect,
  ModStateTransactionContext,
  SetupConstraint,
  ActionValidationContext,
  ActionValidationResult,
  MovementValidationContext,
  MovementValidationHook,
} from "./modding";
import type { ModManifest, PackageImageAsset } from "./modPackages";

type PackageMovementValidationResult = Awaited<ReturnType<MovementValidationHook>>;

export type PackageRegistrationResult = {
  mod: GameMod;
  tiles: TileDefinition[];
  statuses: StatusDefinition[];
  warnings: string[];
  runtime: PackageRuntime;
  setupConstraints: SetupConstraint[];
};

export type PackageRuntime = {
  resolveTile(context: TileResolutionContext): Promise<TileResolutionEffect | void>;
  runTransaction(context: ModStateTransactionContext): Promise<PackageTransactionResult>;
  validateAction(context: ActionValidationContext): Promise<ActionValidationResult>;
  validateMovement(
    context: MovementValidationContext
  ): Promise<PackageMovementValidationResult>;
  dispose(): void;
};

export type PackageTransactionResult = {
  state: unknown;
  announcements: string[];
};

export function resolvePackageTileImage(
  image: string,
  assetUrls: ReadonlyMap<string, string>
): string {
  const bundledUrl = assetUrls.get(image);
  if (bundledUrl) return bundledUrl;

  let url: URL;
  try {
    url = new URL(image);
  } catch {
    throw new Error(`Tile image asset is missing from the package: ${image}.`);
  }
  if (url.protocol !== "https:" ||
      !url.hostname ||
      url.username ||
      url.password ||
      !/\.(?:png|jpe?g|webp)$/i.test(url.pathname)) {
    throw new Error(
      "Tile image URLs must use HTTPS and end in .png, .jpg, .jpeg, or .webp."
    );
  }
  return url.href;
}

export function applyPackageTransactionResult(
  context: ModStateTransactionContext,
  result: PackageTransactionResult
): void {
  if (!result.state ||
      typeof result.state !== "object" ||
      Array.isArray(result.state) ||
      !Array.isArray(result.announcements) ||
      result.announcements.some(text => typeof text !== "string")) {
    throw new Error("The package returned an invalid state transaction result.");
  }

  Object.assign(context.state, result.state);
  const state = context.state as unknown as {
    turnNumber?: number;
    publicAnnouncements?: { text: string; turn: number }[];
  };
  if (!state.publicAnnouncements) state.publicAnnouncements = [];
  for (const text of result.announcements) {
    state.publicAnnouncements.push({
      text,
      turn: state.turnNumber ?? 1,
    });
  }
}

export async function executePackageSetup(
  manifest: ModManifest,
  entrySource: string,
  assets: readonly PackageImageAsset[] = [],
  timeoutMs = 3000
): Promise<PackageRegistrationResult> {
  if (/\bimport\s*(?:[\s\S]*?\s+from\s*)?[("'`]|export\s+(?!default\b)/.test(entrySource)) {
    throw new Error("The entry point uses unsupported module syntax. Export only a default mod object.");
  }
  if (!/\bexport\s+default\b/.test(entrySource)) {
    throw new Error("The entry point must export a default mod object.");
  }
  if (/\b(?:eval|Function|Worker|SharedWorker|WebSocket|fetch|XMLHttpRequest)\b/.test(entrySource) ||
      /\b(?:indexedDB|localStorage|sessionStorage)\b/.test(entrySource) ||
      /\b(?:window|document|parent|top|globalThis)\b/.test(entrySource)) {
    throw new Error("The entry point uses browser or application APIs outside the mod API.");
  }

  const sourceWithoutExport = entrySource.replace(/\bexport\s+default\s*/, "modDefinition = ");
  const channel = "aura-clash-package-runtime";
  const nonce = crypto.randomUUID();
  const encodedSource = bytesToBase64(new TextEncoder().encode(sourceWithoutExport));

  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.sandbox.value = "allow-scripts";
  iframe.setAttribute("referrerpolicy", "no-referrer");

  const runner = `<!doctype html><html><head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; media-src 'none'; frame-src 'none'; worker-src 'none';">
  </head><body><script>
    "use strict";
    var modDefinition = null;
    var resolutionHookUsed = false;
    var tileResolutionHook = null;
    var stateTransactionHook = null;
    var actionValidationHook = null;
    var movementValidationHook = null;
    var setupConstraints = [];
    var channel = ${JSON.stringify(channel)};
    var nonce = ${JSON.stringify(nonce)};
    function send(type, data) {
      parent.postMessage({ channel: channel, nonce: nonce, type: type, data: data }, "*");
    }
    var api = {
      registerTile: function(definition) {
        send("tile", definition);
      },
      registerStatus: function(definition) {
        send("status", definition);
      },
      onTileResolution: function(hook) {
        resolutionHookUsed = true;
        tileResolutionHook = hook;
      },
      onStateTransaction: function(hook) {
        stateTransactionHook = hook;
      },
      registerSetupConstraint: function(constraint) {
        setupConstraints.push(constraint);
        send("setup-constraint", constraint);
      },
      onActionValidation: function(hook) {
        actionValidationHook = hook;
      },
      onMovementValidation: function(hook) {
        movementValidationHook = hook;
      }
    };
    window.addEventListener("message", function(event) {
      var message = event.data;
      if (!message || message.channel !== channel || message.nonce !== nonce) return;
      if (message.type === "action-validation") {
        if (typeof actionValidationHook !== "function") {
          send("action-validation-result", { requestId: message.requestId, result: { valid: true } });
          return;
        }
        Promise.resolve(actionValidationHook(message.context)).then(function(result) {
          send("action-validation-result", { requestId: message.requestId, result: result });
        }, function(error) {
          send("action-validation-error", {
            requestId: message.requestId,
            message: error && error.message ? error.message : String(error)
          });
        });
        return;
      }
      if (message.type === "movement-validation") {
        if (typeof movementValidationHook !== "function") {
          send("movement-validation-result", { requestId: message.requestId, result: null });
          return;
        }
        Promise.resolve(movementValidationHook(message.context)).then(function(result) {
          send("movement-validation-result", { requestId: message.requestId, result: result });
        }, function(error) {
          send("movement-validation-error", {
            requestId: message.requestId,
            message: error && error.message ? error.message : String(error)
          });
        });
        return;
      }
      if (message.type === "transaction") {
        var announcementMessages = [];
        var transactionContext = Object.assign({}, message.context, {
          announcements: function(text) {
            if (typeof text !== "string") {
              throw new Error("Public announcements must be strings.");
            }
            announcementMessages.push(text);
          }
        });
        if (typeof stateTransactionHook !== "function") {
          send("transaction-result", {
            requestId: message.requestId,
            state: message.context.state,
            announcements: announcementMessages
          });
          return;
        }
        Promise.resolve(stateTransactionHook(transactionContext)).then(function() {
          send("transaction-result", {
            requestId: message.requestId,
            state: transactionContext.state,
            announcements: announcementMessages
          });
        }, function(error) {
          send("transaction-error", {
            requestId: message.requestId,
            message: error && error.message ? error.message : String(error)
          });
        });
        return;
      }
      if (message.type !== "resolve") return;
      if (typeof tileResolutionHook !== "function") {
        send("resolve-result", { requestId: message.requestId, effect: null });
        return;
      }
      Promise.resolve(tileResolutionHook(message.context)).then(function(effect) {
        send("resolve-result", { requestId: message.requestId, effect: effect || null });
      }, function(error) {
        send("resolve-error", {
          requestId: message.requestId,
          message: error && error.message ? error.message : String(error)
        });
      });
    });
    try {
      var encodedBytes = atob(${JSON.stringify(encodedSource)});
      var sourceBytes = Uint8Array.from(encodedBytes, function(character) {
        return character.charCodeAt(0);
      });
      var source = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
      var modScript = document.createElement("script");
      modScript.text = "try {\\n" + source + "\\nif (!modDefinition || typeof modDefinition.setup !== 'function') throw new Error('The default export must provide setup(api).');\\nmodDefinition.setup(api);\\n} catch (error) { send('error', error && error.message ? error.message : String(error)); }";
      document.body.appendChild(modScript);
      send("ready", {
        resolutionHookUsed: resolutionHookUsed,
        stateTransactionHookUsed: typeof stateTransactionHook === "function",
        actionValidationHookUsed: typeof actionValidationHook === "function",
        movementValidationHookUsed: typeof movementValidationHook === "function",
        setupConstraintCount: setupConstraints.length
      });
    } catch (error) {
      send("error", error && error.message ? error.message : String(error));
    }
  </script></body></html>`;
  iframe.srcdoc = runner;

  const assetUrls = new Map<string, string>();
  try {
    for (const asset of assets) {
      const bytes = asset.bytes.slice();
      const url = URL.createObjectURL(new Blob([bytes], { type: asset.mimeType }));
      assetUrls.set(asset.path, url);
    }
  } catch (error) {
    for (const url of assetUrls.values()) URL.revokeObjectURL(url);
    throw error instanceof Error ? error : new Error(String(error));
  }

  return new Promise((resolve, reject) => {
    const tiles: TileDefinition[] = [];
    const statuses: StatusDefinition[] = [];
    const setupConstraints: SetupConstraint[] = [];
    let actionValidationHookRegistered = false;
    let movementValidationHookRegistered = false;
    const warnings: string[] = [];
    let settled = false;
    let resolutionHookRegistered = false;
    let stateTransactionHookRegistered = false;
    const resolutionRequests = new Map<
      string,
      { resolve: (effect: TileResolutionEffect | void) => void; reject: (error: Error) => void }
    >();
    const transactionRequests = new Map<
      string,
      {
        resolve: (result: PackageTransactionResult) => void;
        reject: (error: Error) => void;
      }
    >();
    const actionValidationRequests = new Map<
      string,
      { resolve: (result: ActionValidationResult) => void; reject: (error: Error) => void }
    >();
    const movementValidationRequests = new Map<
      string,
      {
        resolve: (result: PackageMovementValidationResult) => void;
        reject: (error: Error) => void;
      }
    >();

    const cleanup = () => {
      clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      iframe.remove();
      for (const url of assetUrls.values()) URL.revokeObjectURL(url);
      assetUrls.clear();
      for (const request of resolutionRequests.values()) {
        request.reject(new Error("The package runtime is no longer available."));
      }
      resolutionRequests.clear();
      for (const request of transactionRequests.values()) {
        request.reject(new Error("The package runtime is no longer available."));
      }
      transactionRequests.clear();
      for (const request of actionValidationRequests.values()) {
        request.reject(new Error("The package runtime is no longer available."));
      }
      actionValidationRequests.clear();
      for (const request of movementValidationRequests.values()) {
        request.reject(new Error("The package runtime is no longer available."));
      }
      movementValidationRequests.clear();
    };
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };
    const timeout = window.setTimeout(
      () => fail("The package did not finish setup within 3 seconds."),
      timeoutMs
    );

    function onMessage(event: MessageEvent) {
      if (event.source !== iframe.contentWindow) return;
      const message = event.data as
        | { channel?: string; nonce?: string; type?: string; data?: unknown }
        | null;
      if (!message ||
          message.channel !== channel ||
          message.nonce !== nonce) return;

      if (message.type === "tile") {
        const definition = message.data as TileDefinition;
        const imagePath = definition.display?.image;
        if (imagePath !== undefined) {
          let imageUrl: string;
          try {
            imageUrl = resolvePackageTileImage(imagePath, assetUrls);
          } catch (error) {
            fail(error instanceof Error ? error.message : String(error));
            return;
          }
          tiles.push({
            ...definition,
            display: { ...definition.display, image: imageUrl },
          });
        } else {
          tiles.push(definition);
        }
      } else if (message.type === "status") {
        statuses.push(message.data as StatusDefinition);
      } else if (message.type === "setup-constraint") {
        setupConstraints.push(message.data as SetupConstraint);
      } else if (message.type === "action-validation-result") {
        const data = message.data as { requestId?: string; result?: ActionValidationResult };
        if (!data.requestId) return;
        const request = actionValidationRequests.get(data.requestId);
        if (!request) return;
        actionValidationRequests.delete(data.requestId);
        request.resolve(data.result ?? { valid: true });
      } else if (message.type === "action-validation-error") {
        const data = message.data as { requestId?: string; message?: string };
        if (!data.requestId) return;
        const request = actionValidationRequests.get(data.requestId);
        if (!request) return;
        actionValidationRequests.delete(data.requestId);
        request.reject(new Error(data.message || "The package action validation failed."));
      } else if (message.type === "movement-validation-result") {
        const data = message.data as {
          requestId?: string;
          result?: PackageMovementValidationResult | null;
        };
        if (!data.requestId) return;
        const request = movementValidationRequests.get(data.requestId);
        if (!request) return;
        movementValidationRequests.delete(data.requestId);
        request.resolve(data.result ?? undefined);
      } else if (message.type === "movement-validation-error") {
        const data = message.data as { requestId?: string; message?: string };
        if (!data.requestId) return;
        const request = movementValidationRequests.get(data.requestId);
        if (!request) return;
        movementValidationRequests.delete(data.requestId);
        request.reject(new Error(data.message || "The package movement validation failed."));
      } else if (message.type === "resolve-result") {
        const data = message.data as { requestId?: string; effect?: TileResolutionEffect | null };
        if (!data.requestId) return;
        const request = resolutionRequests.get(data.requestId);
        if (!request) return;
        resolutionRequests.delete(data.requestId);
        request.resolve(data.effect ?? undefined);
      } else if (message.type === "resolve-error") {
        const data = message.data as { requestId?: string; message?: string };
        if (!data.requestId) return;
        const request = resolutionRequests.get(data.requestId);
        if (!request) return;
        resolutionRequests.delete(data.requestId);
        request.reject(new Error(data.message || "The package hook failed."));
      } else if (message.type === "transaction-result") {
        const data = message.data as {
          requestId?: string;
          state?: unknown;
          announcements?: string[];
        };
        if (!data.requestId) return;
        const request = transactionRequests.get(data.requestId);
        if (!request) return;
        transactionRequests.delete(data.requestId);
        request.resolve({
          state: data.state,
          announcements: data.announcements ?? [],
        });
      } else if (message.type === "transaction-error") {
        const data = message.data as { requestId?: string; message?: string };
        if (!data.requestId) return;
        const request = transactionRequests.get(data.requestId);
        if (!request) return;
        transactionRequests.delete(data.requestId);
        request.reject(new Error(data.message || "The package state transaction failed."));
      } else if (message.type === "error") {
        fail(`Mod setup failed: ${String(message.data)}`);
      } else if (message.type === "ready") {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        const readyData = message.data as {
          resolutionHookUsed?: boolean;
          stateTransactionHookUsed?: boolean;
          actionValidationHookUsed?: boolean;
          movementValidationHookUsed?: boolean;
        } | undefined;
        resolutionHookRegistered = readyData?.resolutionHookUsed === true;
        stateTransactionHookRegistered = readyData?.stateTransactionHookUsed === true;
        actionValidationHookRegistered =
          readyData?.actionValidationHookUsed === true;
        movementValidationHookRegistered =
          readyData?.movementValidationHookUsed === true;
        const runtime: PackageRuntime = {
          resolveTile(context) {
            if (!resolutionHookRegistered) return Promise.resolve(undefined);
            const requestId = crypto.randomUUID();
            iframe.contentWindow?.postMessage({
              channel,
              nonce,
              type: "resolve",
              requestId,
              context,
            }, "*");
            return new Promise((resolveRequest, rejectRequest) => {
              resolutionRequests.set(requestId, {
                resolve: resolveRequest,
                reject: rejectRequest,
              });
            });
          },
          runTransaction(context) {
            if (!stateTransactionHookRegistered) {
              return Promise.resolve({ state: context.state, announcements: [] });
            }
            const requestId = crypto.randomUUID();
            iframe.contentWindow?.postMessage({
              channel,
              nonce,
              type: "transaction",
              requestId,
              context: { ...context, announcements: undefined },
            }, "*");
            return new Promise((resolveRequest, rejectRequest) => {
              transactionRequests.set(requestId, {
                resolve: resolveRequest,
                reject: rejectRequest,
              });
            });
          },
          validateAction(context) {
            if (!actionValidationHookRegistered) {
              return Promise.resolve({ valid: true });
            }
            const requestId = crypto.randomUUID();
            iframe.contentWindow?.postMessage({
              channel,
              nonce,
              type: "action-validation",
              requestId,
              context,
            }, "*");
            return new Promise((resolveRequest, rejectRequest) => {
              actionValidationRequests.set(requestId, {
                resolve: resolveRequest,
                reject: rejectRequest,
              });
            });
          },
          validateMovement(context) {
            if (!movementValidationHookRegistered) return Promise.resolve(undefined);
            const requestId = crypto.randomUUID();
            iframe.contentWindow?.postMessage({
              channel,
              nonce,
              type: "movement-validation",
              requestId,
              context,
            }, "*");
            return new Promise((resolveRequest, rejectRequest) => {
              movementValidationRequests.set(requestId, {
                resolve: resolveRequest,
                reject: rejectRequest,
              });
            });
          },
          dispose: cleanup,
        };

        const mod: GameMod = {
          id: manifest.id,
          name: manifest.name,
          version: manifest.version,
          setup(api: ModRegistrationApi) {
            for (const tile of tiles) api.registerTile(tile);
            for (const status of statuses) api.registerStatus(status);
            if (resolutionHookRegistered) {
              api.onTileResolution(context => runtime.resolveTile(context));
            }
            if (stateTransactionHookRegistered) {
              api.onStateTransaction(context =>
                runtime.runTransaction(context).then(result =>
                  applyPackageTransactionResult(context, result)
                )
              );
            }
            for (const constraint of setupConstraints) {
              if (constraint.kind === "tile-count") {
                api.registerSetupConstraint(constraint);
              } else {
                api.registerSetupConstraint({
                  ...constraint,
                  validate: () => ({
                    valid: true,
                  }),
                });
              }
            }
            if (actionValidationHookRegistered) {
              api.onActionValidation(context =>
                runtime.validateAction(context)
              );
            }
            if (movementValidationHookRegistered) {
              api.onMovementValidation(context =>
                runtime.validateMovement(context)
              );
            }
          },
        };
        resolve({
          mod,
          tiles,
          statuses,
          warnings,
          runtime,
          setupConstraints,
        });
      }
    }

    window.addEventListener("message", onMessage);
    document.body.appendChild(iframe);
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}
