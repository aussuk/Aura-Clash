import { describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  applyAction,
  createMatch,
  getValidMovePositions,
} from "../src/game/engine";
import {
  createModRegistry,
  resolveTilePair,
  runStateTransactions,
} from "../src/game/modding";
import {
  createOnlineRoom,
  joinOnlineRoom,
  normalizeOnlineServerUrl,
} from "../src/game/onlineRooms";
import {
  hasMatchingRequiredPackages,
  inspectOnlinePackages,
  verifyPackageSelection,
} from "../workers/room-server/onlinePackages";
import {
  applyOnlineTurn,
  applyOnlineAction,
  createOnlineRegistry,
  createPlayerView,
  disposeOnlineRegistry,
  getOnlineMods,
} from "../workers/room-server/game";

function makeModZip(id: string, version: string, source: string): Uint8Array {
  return zipSync({
    "manifest.json": strToU8(JSON.stringify({
      id,
      name: id,
      version,
      apiVersion: "1",
      description: "Test package",
      entry: "mod.js",
    })),
    "mod.js": strToU8(source),
  });
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function uploadPackage(bytes: Uint8Array) {
  return inspectOnlinePackages([{ archiveBase64: toBase64(bytes) }]);
}

async function makeOnlinePlayingState(registry: Awaited<ReturnType<typeof createOnlineRegistry>>) {
  const grid = Array.from({ length: 4 }, () =>
    Array.from({ length: 4 }, () => ({ type: "empty" as const }))
  );
  let state = createMatch(4, 4, registry);
  for (const [player, exit] of [
    [1, { row: 3, col: 3 }],
    [2, { row: 0, col: 3 }],
  ] as const) {
    const submitted = await applyAction(
      state,
      { type: "submit-setup", player, grid, exit },
      registry
    );
    if (!submitted.ok) throw new Error(submitted.reason);
    state = submitted.state;
  }
  for (const player of [1, 2] as const) {
    const started = await applyAction(
      state,
      { type: "choose-start", player, position: { row: 0, col: 0 } },
      registry
    );
    if (!started.ok) throw new Error(started.reason);
    state = started.state;
  }
  return state;
}

describe("online room game configuration", () => {
  it("returns an exit scan result before the player ends their online turn", async () => {
    const registry = await createOnlineRegistry([]);
    try {
      const state = await makeOnlinePlayingState(registry);
      state.players[2].exit = { row: 0, col: 1 };
      const scanned = await applyOnlineAction(
        state,
        1,
        { type: "scan-exit", player: 1 },
        registry
      );
      expect(scanned).toMatchObject({
        ok: true,
        state: {
          activePlayer: 1,
          actionTaken: true,
          players: {
            1: {
              exitFound: true,
              exitFoundPosition: { row: 0, col: 1 },
            },
          },
        },
      });

      const ended = await applyOnlineAction(
        scanned.state,
        1,
        { type: "end-turn", player: 1 },
        registry
      );
      expect(ended).toMatchObject({
        ok: true,
        state: {
          activePlayer: 2,
          actionTaken: false,
          players: {
            1: {
              exitFound: true,
              exitFoundPosition: { row: 0, col: 1 },
            },
          },
        },
      });
    } finally {
      disposeOnlineRegistry(registry);
    }
  });

  it("applies a submitted turn and rolls back the whole batch when a later action fails", async () => {
    const registry = await createOnlineRegistry([]);
    try {
      const state = await makeOnlinePlayingState(registry);
      const submitted = await applyOnlineTurn(
        state,
        1,
        [{ type: "move", player: 1, to: { row: 0, col: 1 } }],
        registry
      );
      expect(submitted).toMatchObject({
        ok: true,
        state: {
          phase: "playing",
          activePlayer: 2,
          turnNumber: 1,
          players: { 1: { position: { row: 0, col: 1 } } },
        },
      });

      const rejected = await applyOnlineTurn(
        state,
        1,
        [
          { type: "move", player: 1, to: { row: 0, col: 1 } },
          { type: "move", player: 1, to: { row: 1, col: 1 } },
        ],
        registry
      );
      expect(rejected.ok).toBe(false);
      expect(rejected.state).toBe(state);
      expect(state.players[1].position).toEqual({ row: 0, col: 0 });
    } finally {
      disposeOnlineRegistry(registry);
    }
  });

  it("runs dynamic movement rules from uploaded mods in online turn batches", async () => {
    const uploaded = await uploadPackage(makeModZip(
      "example.online-knight",
      "1.0.0",
      `export default {
        setup(api) {
          api.registerStatus({
            id: "knightMovement",
            name: "Knight movement",
            symbol: "N"
          });
          api.onMovementValidation(({ state, player, from, to }) => {
            if (!state.players[player].statuses.knightMovement) return;
            const rows = Math.abs(to.row - from.row);
            const cols = Math.abs(to.col - from.col);
            return rows * cols === 2
              ? { valid: true }
              : { valid: false, message: "Move like a knight." };
          });
        }
      };`
    ));
    const registry = await createOnlineRegistry(
      [{ id: "example.online-knight", version: "1.0.0" }],
      uploaded
    );
    try {
      const state = await makeOnlinePlayingState(registry);
      const defaultMove = await applyOnlineTurn(
        state,
        1,
        [{ type: "move", player: 1, to: { row: 2, col: 1 } }],
        registry
      );
      expect(defaultMove).toMatchObject({
        ok: false,
        reason: "Move exactly one adjacent square.",
      });

      const knightState = structuredClone(state);
      knightState.players[1].statuses.knightMovement = 1;
      const knightMoves = await getValidMovePositions(knightState, 1, registry);
      expect(knightMoves.map(position => `${position.row}:${position.col}`))
        .toContain("2:1");
      const knightMove = await applyOnlineTurn(
        knightState,
        1,
        [{ type: "move", player: 1, to: { row: 2, col: 1 } }],
        registry
      );
      expect(knightMove).toMatchObject({
        ok: true,
        state: { activePlayer: 2 },
      });
    } finally {
      disposeOnlineRegistry(registry);
    }
  });

  it("keeps the built-in online mod list separate from uploaded packages", async () => {
    expect(getOnlineMods()).toEqual([
      { id: "aura-clash.shields", version: "1.0.0" },
    ]);
    await expect(createOnlineRegistry([
      { id: "example.unavailable", version: "1.0.0" },
    ])).rejects.toThrow("Upload the exact package");
  });

  it("runs generic uploaded mod rules in the isolated registry", async () => {
    const uploaded = await uploadPackage(makeModZip(
      "example.online-relic",
      "2.1.0",
      `export default {
        setup(api) {
          api.registerTile({
            type: "online-relic",
            aura: 2,
            display: { symbol: "✦" }
          });
          api.registerStatus({
            id: "relic-echo",
            name: "Relic echo",
            symbol: "✦"
          });
          api.onTileResolution(({ tiles }) =>
            tiles.includes("online-relic") ? { auraDelta: 3 } : undefined
          );
          api.onStateTransaction(({ event, player, state, announcements }) => {
            if (event === "turn-start") {
              state.players[player].statuses["relic-echo"] = 1;
              announcements("The relic echoes.");
            }
          });
          api.onActionValidation(({ action }) =>
            action.type === "end-turn"
              ? { valid: false, message: "The relic seals the turn." }
              : { valid: true }
          );
        }
      };`
    ));
    const registry = await createOnlineRegistry(
      [{ id: "example.online-relic", version: "2.1.0" }],
      uploaded
    );
    try {
      expect(resolveTilePair(
        registry,
        1,
        ["online-relic", "empty"],
        {}
      )).toMatchObject({ auraChange: 5 });
      const result = await applyAction(
        createMatch(4, 4, registry),
        { type: "end-turn", player: 1 },
        registry
      );
      expect(result).toMatchObject({
        ok: false,
        reason: "The relic seals the turn.",
      });
      const state = await runStateTransactions(
        registry,
        createMatch(4, 4, registry),
        { event: "turn-start", player: 1, action: { type: "end-turn", player: 1 } }
      );
      expect(state.players[1].statuses["relic-echo"]).toBe(1);
      expect(state.publicAnnouncements.map(item => item.text))
        .toContain("The relic echoes.");
    } finally {
      disposeOnlineRegistry(registry);
    }
  });

  it("rejects mismatched package content and version for room joins", async () => {
    const first = await uploadPackage(makeModZip(
      "example.versioned",
      "1.0.0",
      "export default { setup() {} };"
    ));
    const changedContent = await uploadPackage(makeModZip(
      "example.versioned",
      "1.0.0",
      "export default { setup(api) { api.registerStatus({ id: 'x', name: 'X', symbol: 'x' }); } };"
    ));
    const changedVersion = await uploadPackage(makeModZip(
      "example.versioned",
      "1.0.1",
      "export default { setup() {} };"
    ));

    verifyPackageSelection(
      [{ id: "example.versioned", version: "1.0.0" }],
      first
    );
    expect(hasMatchingRequiredPackages(
      first.map(({ manifest, archiveHash }) => ({ manifest, archiveHash })),
      first
    )).toBe(true);
    expect(hasMatchingRequiredPackages(
      first.map(({ manifest, archiveHash }) => ({ manifest, archiveHash })),
      changedContent
    )).toBe(false);
    expect(hasMatchingRequiredPackages(
      first.map(({ manifest, archiveHash }) => ({ manifest, archiveHash })),
      changedVersion
    )).toBe(false);
  });

  it("rejects invalid uploaded packages before registry creation", async () => {
    await expect(inspectOnlinePackages([{ archiveBase64: "bm90IGEgemlw" }]))
      .rejects.toThrow();
    await expect(inspectOnlinePackages([{ archiveBase64: "!" }]))
      .rejects.toThrow("invalid or oversized base64");
    await expect(createOnlineRegistry(
      [{ id: "example.bad", version: "1.0.0" }],
      []
    )).rejects.toThrow("Upload the exact package");
  });

  it("does not expose Worker globals and interrupts unbounded mod code", async () => {
    const hostGlobal = globalThis as typeof globalThis & { __onlineModSecret?: string };
    hostGlobal.__onlineModSecret = "private";
    const isolationPackage = await uploadPackage(makeModZip(
      "example.isolation",
      "1.0.0",
      `export default {
        setup(api) {
          api.onActionValidation(() => ({
            valid: typeof fetch === "undefined" &&
              typeof process === "undefined" &&
              globalThis.__onlineModSecret === undefined
          }));
        }
      };`
    ));
    const isolatedRegistry = await createOnlineRegistry(
      [{ id: "example.isolation", version: "1.0.0" }],
      isolationPackage
    );
    try {
      expect(isolatedRegistry.actionValidationHooks[0]({
        state: {},
        player: 1,
        action: { type: "end-turn", player: 1 },
      })).toEqual({ valid: true });
    } finally {
      disposeOnlineRegistry(isolatedRegistry);
    }
    delete hostGlobal.__onlineModSecret;

    const loopPackage = await uploadPackage(makeModZip(
      "example.cpu-loop",
      "1.0.0",
      `export default {
        setup(api) {
          api.onActionValidation(() => {
            while (true) {}
          });
        }
      };`
    ));
    const loopRegistry = await createOnlineRegistry(
      [{ id: "example.cpu-loop", version: "1.0.0" }],
      loopPackage
    );
    try {
      expect(() => loopRegistry.actionValidationHooks[0]({
        state: {},
        player: 1,
        action: { type: "end-turn", player: 1 },
      })).toThrow();
    } finally {
      disposeOnlineRegistry(loopRegistry);
    }
  });

  it("creates player-specific views without disclosing hidden board state", () => {
    const registry = createModRegistry([{
      id: "example.hidden-status",
      version: "1.0.0",
      setup(api) {
        api.registerStatus({
          id: "internal",
          name: "Internal",
          symbol: "·",
          visible: false,
        });
      },
    }]);
    const match = createMatch(4, 4, registry);
    match.players[1].grid[0][0] = { type: "treasure" };
    match.players[2].grid[0][0] = { type: "trap" };
    match.players[2].grid[1][1] = { type: "treasure" };
    match.players[1].revealed["0:0"] = "trap";
    match.players[1].exitFound = true;
    match.players[1].exitFoundPosition = { row: 2, col: 2 };
    match.players[2].exit = { row: 2, col: 2 };
    match.players[2].revealed["3:3"] = "treasure";
    match.players[2].statuses.internal = 1;
    match.modData.hidden = "private";

    const view = createPlayerView(match, 1, registry);
    expect(view.players[1].grid[0][0].type).toBe("treasure");
    expect(view.players[2].grid[0][0].type).toBe("trap");
    expect(view.players[2].grid[1][1].type).toBe("empty");
    expect(view.players[2].exit).toEqual({ row: 2, col: 2 });
    expect(view.players[2].revealed).toEqual({});
    expect(view.players[2].statuses.internal).toBeUndefined();
    expect(view.modData).toEqual({});
  });

  it("reveals all tiles when a match has finished", async () => {
    const registry = await createOnlineRegistry([]);
    const match = createMatch(4, 4, registry);
    match.phase = "finished";
    match.players[2].grid[0][0] = { type: "trap" };
    const view = createPlayerView(match, 1, registry);
    expect(view.players[2].grid[0][0].type).toBe("trap");
    disposeOnlineRegistry(registry);
  });
});

describe("online room URL validation", () => {
  it("normalizes the server URL", () => {
    expect(normalizeOnlineServerUrl(" https://rooms.example.com/ "))
      .toBe("https://rooms.example.com");
  });

  it("rejects unsafe or incomplete server URLs", () => {
    expect(() => normalizeOnlineServerUrl("")).toThrow("valid online room server URL");
    expect(() => normalizeOnlineServerUrl("file:///rooms")).toThrow("HTTP or HTTPS");
    expect(() => normalizeOnlineServerUrl("https://user:pass@rooms.example.com"))
      .toThrow("cannot contain credentials");
  });

  it("sends a validated custom map size when creating an online room", async () => {
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "test-anon-key");
    let requestBody: Record<string, unknown> | null = null;
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        code: "ABC234",
        token: "host-token",
        player: 1,
        mods: [],
      }));
    });

    try {
      await createOnlineRoom(
        "https://rooms.example.com",
        [],
        [],
        { rows: 6, cols: 8 }
      );
      expect(requestBody).toMatchObject({
        operation: "create",
        rows: 6,
        cols: 8,
      });
      await expect(createOnlineRoom(
        "https://rooms.example.com",
        [],
        [],
        { rows: 2, cols: 11 }
      )).rejects.toThrow("between 3 and 10");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("online mod package sharing", () => {
  it("downloads and verifies host packages before joining", async () => {
    const archive = makeModZip(
      "example.shared",
      "1.0.0",
      "export default { setup() {} };"
    );
    const manifest = {
      id: "example.shared",
      name: "example.shared",
      version: "1.0.0",
      apiVersion: "1",
      description: "Test package",
      entry: "mod.js",
    };
    const digest = await crypto.subtle.digest(
      "SHA-256",
      archive.buffer.slice(
        archive.byteOffset,
        archive.byteOffset + archive.byteLength
      )
    );
    const archiveHash = Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    const archiveBase64 = toBase64(archive);
    const requests: { url: string; init?: RequestInit }[] = [];
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "test-anon-key");
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      const operation = JSON.parse(String(init?.body)).operation;
      if (operation === "requirements") {
        return new Response(JSON.stringify({
          packages: [{ manifest, archiveHash }],
        }));
      }
      if (operation === "packages") {
        return new Response(JSON.stringify({
          packages: [{ manifest, archiveHash, archiveBase64 }],
        }));
      }
      return new Response(JSON.stringify({
        code: "ABC234",
        token: "guest-token",
        player: 2,
        mods: [{ id: manifest.id, version: manifest.version }],
      }));
    });

    try {
      let approvedPackages: readonly { archiveBytes: ArrayBuffer }[] = [];
      const credentials = await joinOnlineRoom(
        "https://rooms.example.com",
        "abc234",
        [],
        async packages => {
          approvedPackages = packages;
        }
      );

      expect(credentials.player).toBe(2);
      expect(approvedPackages).toHaveLength(1);
      expect(new Uint8Array(approvedPackages[0].archiveBytes)).toEqual(archive);
      const joinRequest = requests.find(request =>
        JSON.parse(String(request.init?.body)).operation === "join"
      );
      expect(requests.every(request =>
        request.url === "https://rooms.example.com/functions/v1/rooms"
      )).toBe(true);
      expect(new Headers(joinRequest?.init?.headers).get("apikey"))
        .toBe("test-anon-key");
      expect(JSON.parse(String(joinRequest?.init?.body)).packages).toEqual([
        { archiveBase64 },
      ]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("rejects a downloaded package whose hash does not match the room", async () => {
    const requiredArchive = makeModZip(
      "example.hash-check",
      "1.0.0",
      "export default { setup() {} };"
    );
    const changedArchive = makeModZip(
      "example.hash-check",
      "1.0.0",
      "export default { setup(api) { api.registerStatus({ id: 'x', name: 'X', symbol: 'x' }); } };"
    );
    const manifest = {
      id: "example.hash-check",
      name: "example.hash-check",
      version: "1.0.0",
      apiVersion: "1",
      description: "Test package",
      entry: "mod.js",
    };
    const digest = await crypto.subtle.digest(
      "SHA-256",
      requiredArchive.buffer.slice(
        requiredArchive.byteOffset,
        requiredArchive.byteOffset + requiredArchive.byteLength
      )
    );
    const archiveHash = Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "test-anon-key");
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      const operation = JSON.parse(
        String(init?.body)
      ).operation;
      if (operation === "requirements") {
        return new Response(JSON.stringify({
          packages: [{ manifest, archiveHash }],
        }));
      }
      return new Response(JSON.stringify({
        packages: [{
          manifest,
          archiveHash,
          archiveBase64: toBase64(changedArchive),
        }],
      }));
    });

    try {
      await expect(joinOnlineRoom(
        "https://rooms.example.com",
        "ABC234",
        [],
        async () => {}
      )).rejects.toThrow("failed its SHA-256 check");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
