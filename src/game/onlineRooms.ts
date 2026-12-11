import type { Action, MatchState, PlayerId, Position } from "./engine";
import { MIN_BOARD_DIMENSION, MAX_BOARD_DIMENSION } from "./engine";
import type { ModMetadata } from "./modding";
import { createClient, type RealtimeChannel } from "@supabase/supabase-js";
import {
  MAX_MOD_PACKAGE_BYTES,
  type ModManifest,
} from "./modPackages";

export type OnlineRoomCredentials = {
  code: string;
  token: string;
  player: PlayerId;
  mods: ModMetadata[];
};

export type OnlineModPackageUpload = {
  id: string;
  version: string;
  archiveHash: string;
  archiveBytes: ArrayBuffer;
};

export type OnlineModPackageDownload = {
  manifest: ModManifest;
  archiveHash: string;
  archiveBytes: ArrayBuffer;
};

type OnlineModRequirement = {
  manifest: ModManifest;
  archiveHash: string;
};

export type OnlineRoomMessage =
  | { type: "state"; state: MatchState }
  | { type: "move-options"; requestId: string; positions: Position[] }
  | { type: "move-options-error"; requestId: string; message: string }
  | { type: "error"; message: string };

export type OnlineRoomConnection = {
  close(): void;
  sendAction(action: Action): Promise<void>;
  sendTurn(actions: readonly Action[]): Promise<void>;
  requestMoveOptions(requestId: string, actions: readonly Action[]): Promise<void>;
};

type VersionedRoomState = { revision: number; state: MatchState };

export function normalizeOnlineServerUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid online room server URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("The room server URL must use HTTP or HTTPS.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("The room server URL cannot contain credentials, query, or fragment.");
  }
  return url.toString().replace(/\/+$/, "");
}

function roomApiKey(): string {
  return import.meta.env.VITE_SUPABASE_ANON_KEY ?? "";
}

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(roomApiKey() ? { apikey: roomApiKey() } : {}),
      },
      body: JSON.stringify(body ?? {}),
    });
  } catch (error) {
    throw new Error(
      `Could not connect to the room server: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
  const result = await response.json() as T & { error?: string };
  if (!response.ok) {
    throw new Error(result.error ?? `Room server returned HTTP ${response.status}.`);
  }
  return result;
}

function roomFunctionUrl(serverUrl: string): string {
  return `${normalizeOnlineServerUrl(serverUrl)}/functions/v1/rooms`;
}

function requireRoomApiKey(): void {
  if (!roomApiKey()) {
    throw new Error(
      "Online rooms are not configured. Set VITE_SUPABASE_ANON_KEY for this build."
    );
  }
}

export async function createOnlineRoom(
  serverUrl: string,
  mods: readonly ModMetadata[],
  packages: readonly OnlineModPackageUpload[] = [],
  mapSize: { rows: number; cols: number } = { rows: 4, cols: 4 }
): Promise<OnlineRoomCredentials> {
  requireRoomApiKey();
  if (!Number.isInteger(mapSize.rows) ||
      !Number.isInteger(mapSize.cols) ||
      mapSize.rows < MIN_BOARD_DIMENSION ||
      mapSize.rows > MAX_BOARD_DIMENSION ||
      mapSize.cols < MIN_BOARD_DIMENSION ||
      mapSize.cols > MAX_BOARD_DIMENSION) {
    throw new Error(
      `Map rows and columns must be between ${MIN_BOARD_DIMENSION} and ${MAX_BOARD_DIMENSION}.`
    );
  }
  return postJson<OnlineRoomCredentials>(roomFunctionUrl(serverUrl), {
    operation: "create",
    mods,
    rows: mapSize.rows,
    cols: mapSize.cols,
    packages: packages.map(({ archiveBytes }) => ({
      archiveBase64: arrayBufferToBase64(archiveBytes),
    })),
  });
}

export async function joinOnlineRoom(
  serverUrl: string,
  code: string,
  packages: readonly OnlineModPackageUpload[] = [],
  installMissingPackages?: (
    packages: readonly OnlineModPackageDownload[]
  ) => Promise<void>
): Promise<OnlineRoomCredentials> {
  const baseUrl = normalizeOnlineServerUrl(serverUrl);
  requireRoomApiKey();
  const normalizedCode = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(normalizedCode)) {
    throw new Error("Enter the 6-character room code.");
  }
  const requirements = await getRoomRequirements(baseUrl, normalizedCode);
  const missing = requirements.packages.filter(required =>
    !packages.some(candidate =>
      candidate.id === required.manifest.id &&
      candidate.version === required.manifest.version &&
      candidate.archiveHash === required.archiveHash
    )
  );
  const downloaded = missing.length > 0
    ? await getRoomPackages(baseUrl, normalizedCode, missing)
    : [];
  if (downloaded.length > 0) {
    if (!installMissingPackages) {
      throw new Error("This room requires mod packages that are not installed.");
    }
    await installMissingPackages(downloaded);
  }

  const selectedPackages = requirements.packages.map(required => {
    const installed = packages.find(candidate =>
      candidate.id === required.manifest.id &&
      candidate.version === required.manifest.version &&
      candidate.archiveHash === required.archiveHash
    );
    if (installed) return installed;
    const received = downloaded.find(candidate =>
      candidate.manifest.id === required.manifest.id &&
      candidate.manifest.version === required.manifest.version &&
      candidate.archiveHash === required.archiveHash
    );
    if (!received) {
      throw new Error(
        `Could not obtain mod ${required.manifest.id}@${required.manifest.version}.`
      );
    }
    return {
      id: received.manifest.id,
      version: received.manifest.version,
      archiveHash: received.archiveHash,
      archiveBytes: received.archiveBytes,
    };
  });
  return postJson<OnlineRoomCredentials>(
    roomFunctionUrl(baseUrl),
    {
      operation: "join",
      code: normalizedCode,
      packages: selectedPackages.map(({ archiveBytes }) => ({
        archiveBase64: arrayBufferToBase64(archiveBytes),
      })),
    }
  );
}

async function getRoomRequirements(
  baseUrl: string,
  code: string
): Promise<{ packages: OnlineModRequirement[] }> {
  const result = await postJson<{ packages?: OnlineModRequirement[]; error?: string }>(
    roomFunctionUrl(baseUrl),
    { operation: "requirements", code }
  );
  if (!Array.isArray(result.packages) ||
      result.packages.some(item =>
        !item ||
        !item.manifest ||
        typeof item.manifest.id !== "string" ||
        typeof item.manifest.name !== "string" ||
        typeof item.manifest.version !== "string" ||
        typeof item.manifest.apiVersion !== "string" ||
        typeof item.manifest.description !== "string" ||
        typeof item.manifest.entry !== "string" ||
        typeof item.archiveHash !== "string"
      )) {
    throw new Error("The room server returned invalid mod requirements.");
  }
  return { packages: result.packages };
}

async function getRoomPackages(
  baseUrl: string,
  code: string,
  required: readonly OnlineModRequirement[]
): Promise<OnlineModPackageDownload[]> {
  const result = await postJson<{
    packages?: {
      manifest: ModManifest;
      archiveHash: string;
      archiveBase64: string;
    }[];
  }>(roomFunctionUrl(baseUrl), { operation: "packages", code });
  if (!Array.isArray(result.packages)) {
    throw new Error("The room server returned invalid mod packages.");
  }

  const downloaded: OnlineModPackageDownload[] = [];
  for (const expected of required) {
    const item = result.packages.find(candidate =>
      candidate?.manifest?.id === expected.manifest.id &&
      candidate.manifest.version === expected.manifest.version &&
      candidate.archiveHash === expected.archiveHash
    );
    if (!item || typeof item.archiveBase64 !== "string") {
      throw new Error(
        `The room server did not provide ${expected.manifest.id}@${expected.manifest.version}.`
      );
    }
    const archiveBytes = base64ToArrayBuffer(item.archiveBase64);
    const digest = await crypto.subtle.digest("SHA-256", archiveBytes);
    const archiveHash = Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    if (archiveHash !== expected.archiveHash) {
      throw new Error(`The downloaded package for ${expected.manifest.id} failed its SHA-256 check.`);
    }
    downloaded.push({
      manifest: item.manifest,
      archiveHash,
      archiveBytes,
    });
  }
  return downloaded;
}

function base64ToArrayBuffer(value: string): ArrayBuffer {
  if (value.length === 0 ||
      value.length > Math.ceil(MAX_MOD_PACKAGE_BYTES / 3) * 4 ||
      value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("The room server returned an invalid mod package.");
  }
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return bytes.buffer;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function hashRoomToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

class SupabaseRoomConnection implements OnlineRoomConnection {
  private revision = -1;
  private closed = false;
  private pollTimer: number | null = null;
  private readonly channel: RealtimeChannel;

  private constructor(
    private readonly serverUrl: string,
    private readonly credentials: OnlineRoomCredentials,
    private readonly onMessage: (message: OnlineRoomMessage) => void,
    private readonly onClose: () => void,
    channel: RealtimeChannel
  ) {
    this.channel = channel;
  }

  static async connect(
    serverUrl: string,
    credentials: OnlineRoomCredentials,
    onMessage: (message: OnlineRoomMessage) => void,
    onClose: () => void
  ): Promise<SupabaseRoomConnection> {
    requireRoomApiKey();
    const client = createClient(normalizeOnlineServerUrl(serverUrl), roomApiKey(), {
      auth: {
        autoRefreshToken: false,
        detectSessionInUrl: false,
        persistSession: false,
      },
    });
    const topic = `player:${credentials.code}:${await hashRoomToken(credentials.token)}`;
    const connection = new SupabaseRoomConnection(
      serverUrl,
      credentials,
      onMessage,
      onClose,
      client.channel(topic, { config: { broadcast: { self: false } } })
    );

    connection.channel.on("broadcast", { event: "state-changed" }, () => {
      void connection.refreshState().catch(error =>
        onMessage({
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        })
      );
    });

    let subscriptionSettled = false;
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(
        () => reject(new Error("Timed out connecting to room updates.")),
        15_000
      );
      connection.channel.subscribe(status => {
        if (status === "SUBSCRIBED") {
          if (!subscriptionSettled) {
            subscriptionSettled = true;
            window.clearTimeout(timeout);
            resolve();
          }
        } else if (
          status === "CHANNEL_ERROR" ||
          status === "TIMED_OUT" ||
          status === "CLOSED"
        ) {
          if (!subscriptionSettled) {
            subscriptionSettled = true;
            window.clearTimeout(timeout);
            reject(new Error("Could not subscribe to room updates."));
          } else if (!connection.closed) {
            connection.close();
            onClose();
          }
        }
      });
    }).catch(async error => {
      await connection.channel.unsubscribe();
      throw error;
    });

    try {
      await connection.refreshState();
    } catch (error) {
      connection.close();
      throw error;
    }
    connection.pollTimer = window.setInterval(() => {
      void connection.refreshState().catch(error =>
        onMessage({
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        })
      );
    }, 5000);
    return connection;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    void this.channel.unsubscribe();
  }

  async sendAction(action: Action): Promise<void> {
    const result = await postJson<VersionedRoomState>(
      roomFunctionUrl(this.serverUrl),
      {
        operation: "action",
        code: this.credentials.code,
        token: this.credentials.token,
        action,
      }
    );
    this.receiveState(result);
  }

  async sendTurn(actions: readonly Action[]): Promise<void> {
    const result = await postJson<VersionedRoomState>(
      roomFunctionUrl(this.serverUrl),
      {
        operation: "turn",
        code: this.credentials.code,
        token: this.credentials.token,
        actions,
      }
    );
    this.receiveState(result);
  }

  async requestMoveOptions(
    requestId: string,
    actions: readonly Action[]
  ): Promise<void> {
    const result = await postJson<{ requestId: string; positions: Position[] }>(
      roomFunctionUrl(this.serverUrl),
      {
        operation: "move-options",
        code: this.credentials.code,
        token: this.credentials.token,
        requestId,
        actions,
      }
    );
    this.onMessage({ type: "move-options", ...result });
  }

  private async refreshState(): Promise<void> {
    if (this.closed) return;
    const result = await postJson<VersionedRoomState>(
      roomFunctionUrl(this.serverUrl),
      {
        operation: "state",
        code: this.credentials.code,
        token: this.credentials.token,
      }
    );
    this.receiveState(result);
  }

  private receiveState(result: VersionedRoomState): void {
    if (!Number.isSafeInteger(result.revision) ||
        result.revision <= this.revision ||
        !result.state) return;
    this.revision = result.revision;
    this.onMessage({ type: "state", state: result.state });
  }
}

export async function connectOnlineRoom(
  serverUrl: string,
  credentials: OnlineRoomCredentials,
  onMessage: (message: OnlineRoomMessage) => void,
  onClose: () => void
): Promise<OnlineRoomConnection> {
  return SupabaseRoomConnection.connect(serverUrl, credentials, onMessage, onClose);
}
