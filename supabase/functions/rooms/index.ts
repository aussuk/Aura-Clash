import { createClient } from "@supabase/supabase-js";
import {
  applyAction,
  createMatch,
  getValidMovePositions,
  type Action,
  type MatchState,
  type PlayerId,
  type Tile,
  MIN_BOARD_DIMENSION,
  MAX_BOARD_DIMENSION,
} from "../../../src/game/engine.ts";
import type { ModMetadata, ModRegistry } from "../../../src/game/modding.ts";
import {
  applyOnlineTurn,
  applyOnlineAction,
  createOnlineRegistry,
  createPlayerView,
  disposeOnlineRegistry,
} from "../../../workers/room-server/game.ts";
import {
  hasMatchingRequiredPackages,
  inspectOnlinePackages,
  verifyPackageSelection,
} from "../../../workers/room-server/onlinePackages.ts";
import {
  configureOnlineModRuntime,
  type UploadedOnlineMod,
} from "../../../workers/room-server/quickjsMods.ts";
import { getQuickJS } from "quickjs-emscripten";

configureOnlineModRuntime(getQuickJS());

type RoomRow = {
  code: string;
  host_token_hash: string;
  guest_token_hash: string | null;
  mods: ModMetadata[];
  uploaded_mods: UploadedOnlineMod[];
  state: MatchState;
  revision: number;
  expires_at: string;
};

type RoomRequest = {
  operation?: unknown;
  code?: unknown;
  token?: unknown;
  mods?: unknown;
  packages?: unknown;
  action?: unknown;
  actions?: unknown;
  requestId?: unknown;
  rows?: unknown;
  cols?: unknown;
};

const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const ROOM_CODE_LENGTH = 6;
const ROOM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ROOM_REQUEST_BYTES = 16 * 1024 * 1024;
const MAX_ACTIONS = 16;
const MAX_ACTION_CHARS = 64 * 1024;
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, Authorization, x-client-info",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!supabaseUrl || !serviceRoleKey) {
  throw new Error("Missing Supabase service configuration.");
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: {
    autoRefreshToken: false,
    detectSessionInUrl: false,
    persistSession: false,
  },
});

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

async function readJsonBody(request: Request): Promise<RoomRequest> {
  const contentLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_ROOM_REQUEST_BYTES) {
    throw new Error("The room request is too large.");
  }
  if (!request.body) throw new Error("Request body must be valid JSON.");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_ROOM_REQUEST_BYTES) {
        await reader.cancel();
        throw new Error("The room request is too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

function randomRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte =>
    ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length]
  ).join("");
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token)
  );
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function isPosition(value: unknown): value is { row: number; col: number } {
  if (!value || typeof value !== "object") return false;
  const position = value as Record<string, unknown>;
  return Number.isInteger(position.row) && Number.isInteger(position.col);
}

function isTileGrid(value: unknown): value is Tile[][] {
  return Array.isArray(value) &&
    value.every(row =>
      Array.isArray(row) &&
      row.every(tile =>
        !!tile &&
        typeof tile === "object" &&
        typeof (tile as Record<string, unknown>).type === "string"
      )
    );
}

function isAction(value: unknown): value is Action {
  if (!value || typeof value !== "object") return false;
  const action = value as Record<string, unknown>;
  if (action.player !== 1 && action.player !== 2) return false;

  switch (action.type) {
    case "set-grid":
      return isTileGrid(action.grid);
    case "set-exit":
      return isPosition(action.exit);
    case "submit-setup":
      return isTileGrid(action.grid) && isPosition(action.exit);
    case "finish-setup":
    case "scan-exit":
    case "toggle-exit-announcement":
    case "end-turn":
      return true;
    case "choose-start":
      return isPosition(action.position);
    case "move":
      return isPosition(action.to) &&
        (action.announcedTile === undefined || typeof action.announcedTile === "string");
    default:
      return false;
  }
}

async function loadRoom(code: string): Promise<RoomRow | null> {
  const { data, error } = await supabase
    .from("game_rooms")
    .select("*")
    .eq("code", code)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) throw error;
  return data as RoomRow | null;
}

async function authorizeRoom(
  code: string,
  token: string
): Promise<{ room: RoomRow; player: PlayerId } | null> {
  const room = await loadRoom(code);
  if (!room) return null;
  const tokenHash = await hashToken(token);
  if (tokenHash === room.host_token_hash) return { room, player: 1 };
  if (room.guest_token_hash && tokenHash === room.guest_token_hash) {
    return { room, player: 2 };
  }
  return null;
}

async function withRegistry<T>(
  room: RoomRow,
  callback: (registry: ModRegistry) => Promise<T>
): Promise<T> {
  const registry = await createOnlineRegistry(room.mods, room.uploaded_mods);
  try {
    return await callback(registry);
  } finally {
    disposeOnlineRegistry(registry);
  }
}

function playerTopic(code: string, tokenHash: string): string {
  return `player:${code}:${tokenHash}`;
}

async function notifyPlayers(room: RoomRow, revision: number): Promise<void> {
  const topics = [
    playerTopic(room.code, room.host_token_hash),
    ...(room.guest_token_hash
      ? [playerTopic(room.code, room.guest_token_hash)]
      : []),
  ];
  await Promise.all(topics.map(async topic => {
    const channel = supabase.channel(topic, {
      config: { broadcast: { self: false } },
    });
    try {
      const result = await channel.send({
        type: "broadcast",
        event: "state-changed",
        payload: { revision },
      });
      if (result !== "ok") {
        console.error(`Room update notification failed for ${room.code}: ${result}.`);
      }
    } catch (error) {
      console.error(`Room update notification failed for ${room.code}:`, error);
    } finally {
      try {
        await supabase.removeChannel(channel);
      } catch (error) {
        console.error(`Room notification cleanup failed for ${room.code}:`, error);
      }
    }
  }));
}

async function createRoom(body: RoomRequest): Promise<Response> {
  const rows = body.rows ?? 4;
  const cols = body.cols ?? 4;
  if (typeof rows !== "number" ||
      typeof cols !== "number" ||
      !Number.isInteger(rows) ||
      !Number.isInteger(cols) ||
      rows < MIN_BOARD_DIMENSION ||
      rows > MAX_BOARD_DIMENSION ||
      cols < MIN_BOARD_DIMENSION ||
      cols > MAX_BOARD_DIMENSION) {
    return errorResponse(
      `Map rows and columns must be between ${MIN_BOARD_DIMENSION} and ${MAX_BOARD_DIMENSION}.`,
      400
    );
  }
  const uploadedMods = await inspectOnlinePackages(body.packages ?? []);
  verifyPackageSelection(body.mods ?? [], uploadedMods);
  const registry = await createOnlineRegistry(body.mods ?? [], uploadedMods);
  let selectedMods: ModMetadata[];
  let initialState: MatchState;
  try {
    selectedMods = registry.mods.map(mod => ({ ...mod }));
    initialState = createMatch(rows, cols, registry);
  } finally {
    disposeOnlineRegistry(registry);
  }

  await supabase
    .from("game_rooms")
    .delete()
    .lt("expires_at", new Date().toISOString());

  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomRoomCode();
    const token = crypto.randomUUID();
    const { error } = await supabase.from("game_rooms").insert({
      code,
      host_token_hash: await hashToken(token),
      guest_token_hash: null,
      mods: selectedMods,
      uploaded_mods: uploadedMods,
      state: initialState,
      revision: 0,
      expires_at: new Date(Date.now() + ROOM_TTL_MS).toISOString(),
    });
    if (!error) {
      return jsonResponse({
        code,
        token,
        player: 1,
        mods: selectedMods,
      }, 201);
    }
    if (error.code !== "23505") throw error;
  }
  return errorResponse("Could not allocate a room code. Please try again.", 503);
}

async function joinRoom(body: RoomRequest): Promise<Response> {
  const code = String(body.code ?? "").toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    return errorResponse("Enter the 6-character room code.", 400);
  }
  const room = await loadRoom(code);
  if (!room) return errorResponse("Room not found or expired.", 404);
  if (room.guest_token_hash) {
    return errorResponse("This room already has two players.", 409);
  }

  const uploadedMods = await inspectOnlinePackages(body.packages ?? []);
  if (!hasMatchingRequiredPackages(room.uploaded_mods, uploadedMods)) {
    return errorResponse(
      "Install the exact ZIP packages selected for this room before joining.",
      412
    );
  }
  const token = crypto.randomUUID();
  const { data, error } = await supabase
    .from("game_rooms")
    .update({
      guest_token_hash: await hashToken(token),
      expires_at: new Date(Date.now() + ROOM_TTL_MS).toISOString(),
    })
    .eq("code", code)
    .eq("revision", room.revision)
    .is("guest_token_hash", null)
    .select("revision")
    .maybeSingle();
  if (error) throw error;
  if (!data) return errorResponse("This room already has two players.", 409);

  const updatedRoom = await loadRoom(code);
  if (!updatedRoom) return errorResponse("Room not found or expired.", 404);
  await notifyPlayers(updatedRoom, updatedRoom.revision);
  return jsonResponse({
    code,
    token,
    player: 2,
    mods: room.mods,
  });
}

async function roomInfo(body: RoomRequest, operation: "requirements" | "packages") {
  const code = String(body.code ?? "").toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    return errorResponse("Enter the 6-character room code.", 400);
  }
  const room = await loadRoom(code);
  if (!room) return errorResponse("Room not found or expired.", 404);
  if (operation === "requirements") {
    return jsonResponse({
      packages: room.uploaded_mods.map(({ manifest, archiveHash }) => ({
        manifest,
        archiveHash,
      })),
    });
  }
  return jsonResponse({
    packages: room.uploaded_mods.map(({ manifest, archiveHash, archiveBase64 }) => ({
      manifest,
      archiveHash,
      archiveBase64,
    })),
  });
}

async function getPlayerState(body: RoomRequest): Promise<Response> {
  if (typeof body.code !== "string" || typeof body.token !== "string") {
    return errorResponse("Room credentials are invalid.", 400);
  }
  const authorized = await authorizeRoom(body.code.toUpperCase(), body.token);
  if (!authorized) return errorResponse("Room not found or access token is invalid.", 401);
  const state = await withRegistry(authorized.room, registry =>
    Promise.resolve(createPlayerView(
      authorized.room.state,
      authorized.player,
      registry
    ))
  );
  return jsonResponse({ revision: authorized.room.revision, state });
}

async function applyRoomAction(
  body: RoomRequest,
  operation: "action" | "turn"
): Promise<Response> {
  const code = String(body.code ?? "").toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code) || typeof body.token !== "string") {
    return errorResponse("Room credentials are invalid.", 400);
  }
  const submittedActions = operation === "action"
    ? [body.action]
    : body.actions;
  if (!Array.isArray(submittedActions) ||
      submittedActions.length === 0 ||
      submittedActions.length > MAX_ACTIONS ||
      JSON.stringify(submittedActions).length > MAX_ACTION_CHARS ||
      submittedActions.some(action => !isAction(action))) {
    return errorResponse("Invalid game action.", 400);
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const authorized = await authorizeRoom(code, body.token);
    if (!authorized) return errorResponse("Room not found or access token is invalid.", 401);
    const { room, player } = authorized;
    if (submittedActions.some(action => action.player !== player)) {
      return errorResponse("You cannot act for the other player.", 403);
    }

    const result = await withRegistry(room, async registry => {
      if (operation === "turn") {
        return await applyOnlineTurn(
          room.state,
          player,
          submittedActions as Action[],
          registry
        );
      }
      return await applyOnlineAction(
        room.state,
        player,
        submittedActions[0] as Action,
        registry
      );
    });
    if (!result.ok) return errorResponse(result.reason, 400);

    const { data, error } = await supabase
      .from("game_rooms")
      .update({
        state: result.state,
        revision: room.revision + 1,
        expires_at: new Date(Date.now() + ROOM_TTL_MS).toISOString(),
      })
      .eq("code", code)
      .eq("revision", room.revision)
      .gt("expires_at", new Date().toISOString())
      .select("revision")
      .maybeSingle();
    if (error) throw error;
    if (!data) continue;

    const playerView = await withRegistry(room, registry =>
      Promise.resolve(createPlayerView(result.state, player, registry))
    );
    await notifyPlayers({ ...room, guest_token_hash: room.guest_token_hash }, data.revision);
    return jsonResponse({ revision: data.revision, state: playerView });
  }
  return errorResponse("The room changed while processing your action. Try again.", 409);
}

async function getMoveOptions(body: RoomRequest): Promise<Response> {
  if (typeof body.code !== "string" ||
      typeof body.token !== "string" ||
      typeof body.requestId !== "string" ||
      body.requestId.length > 128) {
    return errorResponse("The movement-options request is invalid.", 400);
  }
  const authorized = await authorizeRoom(body.code.toUpperCase(), body.token);
  if (!authorized) return errorResponse("Room not found or access token is invalid.", 401);
  const actions = body.actions ?? [];
  if (!Array.isArray(actions) ||
      actions.length > MAX_ACTIONS ||
      actions.some(action =>
        !isAction(action) ||
        action.player !== authorized.player ||
        action.type !== "toggle-exit-announcement"
      )) {
    return errorResponse("The movement-options request contains invalid actions.", 400);
  }

  const positions = await withRegistry(authorized.room, async registry => {
    let previewState = authorized.room.state;
    for (const action of actions as Action[]) {
      const result = await applyAction(previewState, action, registry);
      if (!result.ok) throw new Error(result.reason);
      previewState = result.state;
    }
    return getValidMovePositions(previewState, authorized.player, registry);
  });
  return jsonResponse({ requestId: body.requestId, positions });
}

async function handleRequest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return errorResponse("Only POST requests are supported.", 405);
  }

  let body: RoomRequest;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    return errorResponse(
      error instanceof Error ? error.message : String(error),
      400
    );
  }

  try {
    switch (body.operation) {
      case "create":
        return await createRoom(body);
      case "join":
        return await joinRoom(body);
      case "requirements":
      case "packages":
        return await roomInfo(body, body.operation);
      case "state":
        return await getPlayerState(body);
      case "action":
      case "turn":
        return await applyRoomAction(body, body.operation);
      case "move-options":
        return await getMoveOptions(body);
      default:
        return errorResponse("Unknown room operation.", 400);
    }
  } catch (error) {
    console.error("Room request failed:", error);
    return errorResponse(
      error instanceof Error ? error.message : "The room request failed.",
      500
    );
  }
}

Deno.serve(handleRequest);
