import "../style.css";
import {
  applyAction,
  createMatch,
  getValidMovePositions,
  withinOneTile,
  MIN_BOARD_DIMENSION,
  MAX_BOARD_DIMENSION,
  type Action,
  type MatchState,
  type Position,
  type Tile,
} from "../game/engine";
import {
  createModRegistry,
  type GameMod,
  type PlayerId,
} from "../game/modding";
import { availableMods as builtInMods } from "../game/discoverMods";
import { formatStatusDisplay, getVisibleStatusEntries } from "./statusDisplay";
import {
  connectOnlineRoom,
  createOnlineRoom,
  joinOnlineRoom,
  normalizeOnlineServerUrl,
  type OnlineModPackageUpload,
  type OnlineModPackageDownload,
  type OnlineRoomConnection,
  type OnlineRoomCredentials,
} from "../game/onlineRooms";
import {
  inspectModPackage,
  MOD_API_VERSION,
  MAX_MOD_PACKAGE_BYTES,
} from "../game/modPackages";
import {
  executePackageSetup,
  type PackageRuntime,
} from "../game/modPackageRuntime";
import {
  listInstalledModPackages,
  removeInstalledModPackage,
  saveInstalledModPackage,
  type InstalledModPackage,
} from "../game/modPackageStore";

const root = document.querySelector<HTMLDivElement>("#root")!;
let registry = createModRegistry();
let state = createMatch(4, 4, registry);
let mapRows = 4;
let mapCols = 4;
let handoffTarget: 1 | 2 | null = null;
type OnlineSession = {
  player: PlayerId;
  roomCode: string;
  serverUrl: string;
  credentials: OnlineRoomCredentials;
  connection: OnlineRoomConnection | null;
  connected: boolean;
  connecting: boolean;
  connectionAttempt: number;
  pending: boolean;
};
type OnlineSetupDraft = {
  grid: Tile[][];
  exit: Position | null;
};
let onlineSession: OnlineSession | null = null;
let onlineError = "";
let onlineSetupDraft: OnlineSetupDraft | null = null;
let onlineTurnActions: Action[] = [];
let moveHighlights: Set<string> | null = null;
let moveHighlightsLoading = false;
let moveHighlightError = "";
let moveHighlightRequest = 0;
let onlineMoveOptionsRequestId: string | null = null;
let tileInfoDismissTimer: number | null = null;
const selectedModIds = new Set<string>();
let configured = false;
let importedMods: GameMod[] = [];
let importedRuntimes = new Map<string, PackageRuntime>();
let installedPackages: InstalledModPackage[] = [];
const defaultRoomServerUrl = import.meta.env.VITE_SUPABASE_URL ?? "";
let packageLoadErrors: string[] = [];
let selectingExit = false;

void initializeInstalledPackages();

async function initializeInstalledPackages() {
  try {
    installedPackages = await listInstalledModPackages();
  } catch (error) {
    packageLoadErrors.push(
      `Could not read installed mods: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  await loadImportedMods();
  if (!configured) render();
}

async function loadImportedMods() {
  const loaded: GameMod[] = [];
  for (const runtime of importedRuntimes.values()) runtime.dispose();
  importedRuntimes = new Map();
  for (const packageRecord of installedPackages) {
    try {
      if (packageRecord.manifest.apiVersion !== MOD_API_VERSION) continue;
      const inspected = inspectModPackage(
        `${packageRecord.manifest.id}.zip`,
        new Uint8Array(packageRecord.archiveBytes)
      );
      const digest = await crypto.subtle.digest("SHA-256", packageRecord.archiveBytes);
      const actualHash = Array.from(new Uint8Array(digest), byte =>
        byte.toString(16).padStart(2, "0")
      ).join("");
      if (actualHash !== packageRecord.archiveHash ||
          inspected.manifest.id !== packageRecord.manifest.id ||
          inspected.manifest.name !== packageRecord.manifest.name ||
          inspected.manifest.version !== packageRecord.manifest.version ||
          inspected.manifest.apiVersion !== packageRecord.manifest.apiVersion ||
          inspected.manifest.description !== packageRecord.manifest.description ||
          inspected.manifest.entry !== packageRecord.manifest.entry ||
          inspected.entrySource !== packageRecord.entrySource) {
        throw new Error("Stored package metadata or code does not match its ZIP bytes.");
      }
      const result = await executePackageSetup(
        packageRecord.manifest,
        packageRecord.entrySource,
        inspected.assets
      );
      loaded.push(result.mod);
      importedRuntimes.set(packageRecord.key, result.runtime);
    } catch (error) {
      packageLoadErrors.push(
        `${packageRecord.manifest.name}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  importedMods = loaded;
}

function getAvailableMods(): GameMod[] {
  return [...builtInMods, ...importedMods];
}

function getOnlinePackageUploads(
  mods: readonly GameMod[]
): OnlineModPackageUpload[] {
  const builtInIds = new Set(builtInMods.map(mod => mod.id));
  return mods
    .filter(mod => !builtInIds.has(mod.id))
    .map(mod => {
      const installed = installedPackages.find(packageRecord =>
        packageRecord.manifest.id === mod.id &&
        packageRecord.manifest.version === mod.version &&
        importedRuntimes.has(packageRecord.key)
      );
      if (!installed) {
        throw new Error(`The ZIP package for ${mod.id}@${mod.version} is not installed.`);
      }
      return {
        id: installed.manifest.id,
        version: installed.manifest.version,
        archiveHash: installed.archiveHash,
        archiveBytes: installed.archiveBytes,
      };
    });
}

function getInstalledOnlinePackageUploads(): OnlineModPackageUpload[] {
  return installedPackages.filter(packageRecord =>
    importedRuntimes.has(packageRecord.key)
  ).map(packageRecord => ({
    id: packageRecord.manifest.id,
    version: packageRecord.manifest.version,
    archiveHash: packageRecord.archiveHash,
    archiveBytes: packageRecord.archiveBytes,
  }));
}

async function installModPackage(
  inspected: ReturnType<typeof inspectModPackage>,
  archiveBytes: ArrayBuffer,
  expectedHash?: string
): Promise<void> {
  const digest = await crypto.subtle.digest("SHA-256", archiveBytes);
  const archiveHash = Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
  if (expectedHash && archiveHash !== expectedHash) {
    throw new Error(`The package for ${inspected.manifest.id} failed its SHA-256 check.`);
  }

  const result = await executePackageSetup(
    inspected.manifest,
    inspected.entrySource,
    inspected.assets
  );
  const key = `${inspected.manifest.id}@${inspected.manifest.version}`;
  const record: InstalledModPackage = {
    key,
    manifest: inspected.manifest,
    archiveHash,
    archiveBytes,
    entrySource: inspected.entrySource,
    installedAt: Date.now(),
  };
  try {
    await saveInstalledModPackage(record);
    installedPackages = await listInstalledModPackages();
  } catch (error) {
    result.runtime.dispose();
    throw error;
  }

  importedRuntimes.get(key)?.dispose();
  importedMods = importedMods.filter(mod => mod.id !== result.mod.id);
  importedMods.push(result.mod);
  importedRuntimes.set(key, result.runtime);
}

async function installOnlinePackage(download: OnlineModPackageDownload): Promise<void> {
  const inspected = inspectModPackage(
    `${download.manifest.id}.zip`,
    new Uint8Array(download.archiveBytes)
  );
  if (inspected.compatibility !== "compatible" ||
      inspected.manifest.id !== download.manifest.id ||
      inspected.manifest.version !== download.manifest.version ||
      inspected.manifest.name !== download.manifest.name ||
      inspected.manifest.apiVersion !== download.manifest.apiVersion ||
      inspected.manifest.description !== download.manifest.description ||
      inspected.manifest.entry !== download.manifest.entry) {
    throw new Error(`The downloaded package metadata for ${download.manifest.id} is invalid.`);
  }
  await installModPackage(inspected, download.archiveBytes, download.archiveHash);
}

async function send(action: Action) {
  if (onlineSession) {
    if (action.player !== onlineSession.player || onlineSession.pending) return;
    if (state.phase === "playing") {
      if (action.type === "end-turn") {
        await submitOnlineTurn();
        return;
      }
      if (action.type === "scan-exit") {
        if (onlineTurnActions.length > 0) {
          onlineError = "Submit or clear your queued announcement before scanning.";
          render();
          return;
        }
      }
      if (action.type === "move" ||
          action.type === "toggle-exit-announcement") {
        queueOnlineTurnAction(action);
        return;
      }
    }
    if (!onlineSession.connection) {
      onlineError = "The room connection is not open.";
      render();
      return;
    }
    onlineSession.pending = true;
    onlineError = "";
    render();
    try {
      await onlineSession.connection.sendAction(action);
    } catch (error) {
      onlineSession.pending = false;
      onlineError = error instanceof Error ? error.message : String(error);
      render();
    }
    return;
  }

  const result = await applyAction(state, action, registry);
  if (!result.ok) {
    window.alert(result.reason);
    return;
  }
  state = result.state;
  clearMoveHighlights();
  if (action.type === "choose-start") {
    handoffTarget = state.phase === "starting" ? 2 : 1;
  } else if (action.type === "end-turn") {
    handoffTarget = state.activePlayer;
  }
  render();
}

function queueOnlineTurnAction(action: Action) {
  if (!onlineSession ||
      onlineSession.pending ||
      action.player !== onlineSession.player) return;
  const isPrimary = action.type === "move" || action.type === "scan-exit";
  const hasPrimary = onlineTurnActions.some(
    queued => queued.type === "move" || queued.type === "scan-exit"
  );
  if (isPrimary && hasPrimary) return;
  onlineTurnActions.push(action);
  clearMoveHighlights();
  onlineError = "";
  render();
}

function movementPositionKey(position: Position): string {
  return `${position.row}:${position.col}`;
}

function clearMoveHighlights() {
  moveHighlightRequest++;
  onlineMoveOptionsRequestId = null;
  moveHighlights = null;
  moveHighlightsLoading = false;
  moveHighlightError = "";
}

async function toggleMoveHighlights(player: PlayerId) {
  if (moveHighlights !== null || moveHighlightsLoading) {
    clearMoveHighlights();
    render();
    return;
  }
  if (state.phase !== "playing" ||
      state.activePlayer !== player ||
      state.actionTaken ||
      onlineTurnActions.some(action => action.type === "move" || action.type === "scan-exit") ||
      (onlineSession !== null &&
        (!onlineSession.connected || onlineSession.pending))) {
    return;
  }

  const stateSnapshot = state;
  const registrySnapshot = registry;
  const sessionSnapshot = onlineSession;
  const request = ++moveHighlightRequest;
  moveHighlights = new Set();
  moveHighlightsLoading = true;
  moveHighlightError = "";
  render();

  if (sessionSnapshot) {
    if (!sessionSnapshot.connection) {
      moveHighlights = null;
      moveHighlightsLoading = false;
      moveHighlightError = "Could not check valid moves: the room connection is not open.";
      render();
      return;
    }
    const requestId = crypto.randomUUID();
    onlineMoveOptionsRequestId = requestId;
    try {
      await sessionSnapshot.connection.requestMoveOptions(
        requestId,
        onlineTurnActions
      );
    } catch (error) {
      onlineMoveOptionsRequestId = null;
      moveHighlights = null;
      moveHighlightsLoading = false;
      moveHighlightError =
        `Could not check valid moves: ${error instanceof Error ? error.message : String(error)}`;
      render();
    }
    return;
  }

  let previewState = stateSnapshot;
  if (onlineTurnActions.some(action => action.type === "toggle-exit-announcement")) {
    previewState = structuredClone(stateSnapshot);
    previewState.players[player].exitAnnounced = onlineTurnActions.reduce(
      (announced, action) =>
        action.type === "toggle-exit-announcement" ? !announced : announced,
      stateSnapshot.players[player].exitAnnounced
    );
  }

  try {
    const positions = await getValidMovePositions(previewState, player, registrySnapshot);
    if (request !== moveHighlightRequest ||
        state !== stateSnapshot ||
        registry !== registrySnapshot ||
        onlineSession !== sessionSnapshot) return;
    moveHighlights = new Set(positions.map(movementPositionKey));
  } catch (error) {
    if (request !== moveHighlightRequest) return;
    moveHighlights = null;
    moveHighlightError =
      `Could not check valid moves: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    if (request === moveHighlightRequest) {
      moveHighlightsLoading = false;
      render();
    }
  }
}

async function submitOnlineTurn() {
  if (!onlineSession || onlineSession.pending) return;
  const hasQueuedActions = onlineTurnActions.length > 0;
  if (!hasQueuedActions && !state.actionTaken) return;
  if (!onlineSession.connection) {
    onlineError = "The room connection is not open.";
    render();
    return;
  }

  onlineSession.pending = true;
  onlineError = "";
  render();
  try {
    if (hasQueuedActions) {
      await onlineSession.connection.sendTurn(onlineTurnActions);
    } else {
      await onlineSession.connection.sendAction({
        type: "end-turn",
        player: onlineSession.player,
      });
    }
  } catch (error) {
    onlineSession.pending = false;
    onlineError = error instanceof Error ? error.message : String(error);
    render();
  }
}

function render() {
  root.innerHTML = "";
  if (!configured) return renderMatchConfig();
  if (onlineSession) {
    if (!onlineSession.connected) return renderOnlineWaiting(null);
    if (state.phase === "setup" && state.setupReady[onlineSession.player]) {
      const opponent = onlineSession.player === 1 ? 2 : 1;
      return renderOnlineWaiting(
        opponent,
        `Board submitted — waiting for Player ${opponent} to finish setup`
      );
    }
    if (state.phase !== "finished" && state.phase !== "setup") {
      const currentPlayer = state.phase === "starting"
        ? state.setupPlayer
        : state.activePlayer;
      if (currentPlayer !== onlineSession.player) {
        return renderOnlineWaiting(currentPlayer);
      }
    }
  }
  if (handoffTarget !== null && !onlineSession) return renderHandoff(handoffTarget);
  if (state.phase === "finished") return renderFinished();
  if (state.phase === "setup") return renderSetup();
  if (state.phase === "starting") return renderStarting();
  renderPlaying();
}

function getRoomMods(mods: readonly { id: string; version: string }[]): GameMod[] {
  const available = getAvailableMods();
  return mods.map(metadata => {
    const mod = available.find(candidate =>
      candidate.id === metadata.id && candidate.version === metadata.version
    );
    if (!mod) {
      throw new Error(
        `Install mod ${metadata.id}@${metadata.version} before joining this room.`
      );
    }
    return mod;
  });
}

async function enterOnlineRoom(
  serverUrl: string,
  credentials: OnlineRoomCredentials,
  mods: readonly GameMod[]
): Promise<void> {
  clearMoveHighlights();
  onlineSetupDraft = null;
  onlineTurnActions = [];
  registry = createModRegistry(mods);
  state = createMatch(4, 4, registry);
  handoffTarget = null;
  configured = true;
  onlineError = "";
  const session: OnlineSession = {
    player: credentials.player,
    roomCode: credentials.code,
    serverUrl,
    credentials,
    connection: null,
    connected: false,
    connecting: false,
    connectionAttempt: 0,
    pending: false,
  };
  onlineSession = session;
  try {
    sessionStorage.setItem(
      "aura-clash.supabase-session",
      JSON.stringify({ serverUrl, credentials })
    );
  } catch {
    onlineError = "Room connected, but this browser could not save reconnect details.";
  }
  render();
  await connectSession(session);
}

async function connectSession(session: OnlineSession): Promise<void> {
  const attempt = ++session.connectionAttempt;
  session.connected = false;
  session.connecting = true;
  onlineError = "";
  render();
  try {
    session.connection = await connectOnlineRoom(
      session.serverUrl,
      session.credentials,
      message => {
        if (onlineSession !== session || session.connectionAttempt !== attempt) return;
        if (message.type === "state") {
          mapRows = message.state.config.rows;
          mapCols = message.state.config.cols;
          if (message.state.phase !== "setup" ||
              message.state.setupReady[session.player]) {
            onlineSetupDraft = null;
          }
          if (message.state.phase !== "playing" ||
              message.state.activePlayer !== session.player) {
            onlineTurnActions = [];
          }
          clearMoveHighlights();
          state = message.state;
          session.pending = false;
          session.connected = true;
          onlineError = "";
        } else if (message.type === "move-options") {
          if (message.requestId !== onlineMoveOptionsRequestId) return;
          onlineMoveOptionsRequestId = null;
          moveHighlights = new Set(message.positions.map(movementPositionKey));
          moveHighlightsLoading = false;
          moveHighlightError = "";
        } else {
          if (message.type === "move-options-error") {
            if (message.requestId !== onlineMoveOptionsRequestId) return;
            onlineMoveOptionsRequestId = null;
            moveHighlights = null;
            moveHighlightsLoading = false;
            moveHighlightError = `Could not check valid moves: ${message.message}`;
            render();
            return;
          }
          session.pending = false;
          onlineError = message.message;
        }
        render();
      },
      () => {
        if (onlineSession !== session || session.connectionAttempt !== attempt) return;
        session.connected = false;
        session.connecting = false;
        session.pending = false;
        clearMoveHighlights();
        onlineError = "Disconnected from the room server.";
        render();
      }
    );
    if (onlineSession !== session || session.connectionAttempt !== attempt) {
      session.connection.close();
      return;
    }
    session.connected = true;
    session.connecting = false;
    render();
  } catch (error) {
    if (onlineSession !== session || session.connectionAttempt !== attempt) return;
    session.connecting = false;
    onlineError = error instanceof Error ? error.message : String(error);
    render();
  }
}

function endOnlineSession() {
  onlineSession?.connection?.close();
  onlineSession = null;
  clearMoveHighlights();
  onlineError = "";
  try {
    sessionStorage.removeItem("aura-clash.supabase-session");
  } catch {
    onlineError = "Could not clear the saved room session from this browser.";
  }
  configured = false;
  onlineSetupDraft = null;
  onlineTurnActions = [];
  handoffTarget = null;
  selectingExit = false;
  registry = createModRegistry();
  state = createMatch(mapRows, mapCols, registry);
  render();
}

function readMapSize(
  rowsInput: HTMLInputElement,
  colsInput: HTMLInputElement
): { rows: number; cols: number } {
  const rows = rowsInput.valueAsNumber;
  const cols = colsInput.valueAsNumber;
  if (!Number.isInteger(rows) ||
      !Number.isInteger(cols) ||
      rows < MIN_BOARD_DIMENSION ||
      rows > MAX_BOARD_DIMENSION ||
      cols < MIN_BOARD_DIMENSION ||
      cols > MAX_BOARD_DIMENSION) {
    throw new Error(
      `Map rows and columns must be whole numbers between ${MIN_BOARD_DIMENSION} and ${MAX_BOARD_DIMENSION}.`
    );
  }
  return { rows, cols };
}

function renderMatchConfig() {
  const panel = document.createElement("main");
  panel.className = "stage";
  panel.innerHTML = "<h2>New Match</h2><p class=\"muted\">Choose optional mods for this match.</p>";
  const availableMods = getAvailableMods();
  const modOptions = document.createElement("div");
  modOptions.className = "mod-options";
  for (const mod of availableMods) {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedModIds.has(mod.id);
    checkbox.onchange = () => {
      if (checkbox.checked) selectedModIds.add(mod.id);
      else selectedModIds.delete(mod.id);
    };
    label.append(checkbox, ` ${mod.name ?? mod.id}`);
    modOptions.appendChild(label);
  }
  panel.appendChild(modOptions);

  const packageInspector = document.createElement("section");
  packageInspector.className = "package-inspector";
  const inspectorTitle = document.createElement("h3");
  inspectorTitle.textContent = "Inspect mod package";
  packageInspector.appendChild(inspectorTitle);
  const inspectorHelp = document.createElement("p");
  inspectorHelp.className = "muted";
  inspectorHelp.textContent =
    "Choose a ZIP to validate its manifest and files. Inspection does not install or run the mod.";
  packageInspector.appendChild(inspectorHelp);
  const packageInput = document.createElement("input");
  packageInput.type = "file";
  packageInput.accept = ".zip,application/zip";
  packageInspector.appendChild(packageInput);
  const packageResult = document.createElement("div");
  packageResult.className = "package-result";
  packageResult.setAttribute("aria-live", "polite");
  packageInspector.appendChild(packageResult);
  packageInput.onchange = async () => {
    packageResult.replaceChildren();
    const file = packageInput.files?.[0];
    if (!file) return;
    const message = document.createElement("p");
    message.textContent = "Inspecting package…";
    packageResult.appendChild(message);
    packageInput.disabled = true;
    try {
      if (file.size > MAX_MOD_PACKAGE_BYTES) {
        throw new Error("The ZIP must be 10 MiB or smaller.");
      }
      const archiveBuffer = await file.arrayBuffer();
      const inspected = inspectModPackage(file.name, new Uint8Array(archiveBuffer));
      packageResult.replaceChildren();
      const summary = document.createElement("p");
      summary.textContent =
        `${inspected.manifest.name} ${inspected.manifest.version} — ${inspected.manifest.description}`;
      packageResult.appendChild(summary);
      const compatibility = document.createElement("p");
      compatibility.textContent =
        inspected.compatibility === "compatible"
          ? `Compatible with mod API ${inspected.manifest.apiVersion}.`
          : inspected.compatibility === "requires-newer-api"
            ? `Requires newer mod API ${inspected.manifest.apiVersion}; current API is ${MOD_API_VERSION}.`
            : `Mod API ${inspected.manifest.apiVersion} is incompatible with current API ${MOD_API_VERSION}.`;
      packageResult.appendChild(compatibility);
      const fileList = document.createElement("ul");
      for (const entry of inspected.files) {
        const item = document.createElement("li");
        item.textContent = `${entry.path} (${entry.size} bytes)`;
        fileList.appendChild(item);
      }
      packageResult.appendChild(fileList);

      if (inspected.compatibility === "compatible") {
        const installButton = document.createElement("button");
        installButton.textContent = "Install locally";
        installButton.onclick = async () => {
          installButton.disabled = true;
          packageResult.appendChild(document.createElement("p"));
          try {
            await installModPackage(inspected, archiveBuffer);
            const installedMessage = document.createElement("p");
            installedMessage.textContent =
              `${inspected.manifest.name} is installed and available in the mod list.`;
            packageResult.appendChild(installedMessage);
            render();
          } catch (error) {
            const installError = document.createElement("p");
            installError.className = "error";
            installError.textContent =
              `Could not install package: ${error instanceof Error ? error.message : String(error)}`;
            packageResult.appendChild(installError);
            installButton.disabled = false;
          }
        };
        packageResult.appendChild(installButton);
      }
    } catch (error) {
      packageResult.replaceChildren();
      const message = document.createElement("p");
      message.className = "error";
      message.textContent = error instanceof Error ? error.message : String(error);
      packageResult.appendChild(message);
    } finally {
      packageInput.disabled = false;
      packageInput.value = "";
    }
  };
  panel.appendChild(packageInspector);

  if (installedPackages.length > 0 || packageLoadErrors.length > 0) {
    const manager = document.createElement("section");
    manager.className = "installed-mod-manager";
    manager.innerHTML =
      "<h3>Installed mods</h3><p class=\"muted\">Locally imported packages are available to select above.</p>";
    for (const packageRecord of installedPackages) {
      const row = document.createElement("div");
      row.className = "installed-mod-row";
      const details = document.createElement("span");
      details.textContent =
        `${packageRecord.manifest.name} ${packageRecord.manifest.version} — ${packageRecord.manifest.description}`;
      const removeButton = document.createElement("button");
      removeButton.textContent = "Remove";
      removeButton.onclick = async () => {
        removeButton.disabled = true;
        try {
          importedRuntimes.get(packageRecord.key)?.dispose();
          importedRuntimes.delete(packageRecord.key);
          await removeInstalledModPackage(packageRecord.key);
          installedPackages = await listInstalledModPackages();
          await loadImportedMods();
          render();
        } catch (error) {
          window.alert(error instanceof Error ? error.message : String(error));
          removeButton.disabled = false;
        }
      };
      row.append(details, removeButton);
      manager.appendChild(row);
    }
    for (const error of packageLoadErrors) {
      const errorLine = document.createElement("p");
      errorLine.className = "error";
      errorLine.textContent = error;
      manager.appendChild(errorLine);
    }
    panel.appendChild(manager);
  }
  const mapSizeControls = document.createElement("div");
  mapSizeControls.className = "map-size-controls";
  const rowsLabel = document.createElement("label");
  rowsLabel.textContent = "Map rows (3–10)";
  const rowsInput = document.createElement("input");
  rowsInput.type = "number";
  rowsInput.required = true;
  rowsInput.min = String(MIN_BOARD_DIMENSION);
  rowsInput.max = String(MAX_BOARD_DIMENSION);
  rowsInput.step = "1";
  rowsInput.value = String(mapRows);
  rowsLabel.appendChild(rowsInput);
  const colsLabel = document.createElement("label");
  colsLabel.textContent = "Map columns (3–10)";
  const colsInput = document.createElement("input");
  colsInput.type = "number";
  colsInput.required = true;
  colsInput.min = String(MIN_BOARD_DIMENSION);
  colsInput.max = String(MAX_BOARD_DIMENSION);
  colsInput.step = "1";
  colsInput.value = String(mapCols);
  colsLabel.appendChild(colsInput);
  mapSizeControls.append(rowsLabel, colsLabel);
  panel.appendChild(mapSizeControls);

  const start = document.createElement("button");
  start.className = "start-match";
  start.textContent = "Start match";
  start.onclick = () => {
    try {
      registry = createModRegistry(
        availableMods.filter(mod => selectedModIds.has(mod.id))
      );
      clearMoveHighlights();
      ({ rows: mapRows, cols: mapCols } = readMapSize(rowsInput, colsInput));
      state = createMatch(mapRows, mapCols, registry);
      configured = true;
      render();
    } catch (error) {
      window.alert(
        `Could not start match: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };
  panel.appendChild(start);

  const onlinePanel = document.createElement("section");
  onlinePanel.className = "online-room panel";
  onlinePanel.innerHTML =
    "<h3>Online play</h3><p class=\"muted\">Create a private room code or join a friend's room. Selected mods are shared with the room; joining players can approve and install them.</p>";
  const serverLabel = document.createElement("label");
  serverLabel.textContent = "Supabase project URL";
  const serverInput = document.createElement("input");
  serverInput.type = "url";
  serverInput.placeholder = "https://your-project.supabase.co";
  serverInput.value =
    localStorage.getItem("aura-clash.supabase-url") ?? defaultRoomServerUrl;
  serverLabel.appendChild(serverInput);
  onlinePanel.appendChild(serverLabel);

  const createRoomButton = document.createElement("button");
  createRoomButton.textContent = "Create room";
  createRoomButton.onclick = async () => {
    createRoomButton.disabled = true;
    try {
      const serverUrl = normalizeOnlineServerUrl(serverInput.value);
      localStorage.setItem("aura-clash.supabase-url", serverUrl);
      const mapSize = readMapSize(rowsInput, colsInput);
      mapRows = mapSize.rows;
      mapCols = mapSize.cols;
      const mods = availableMods.filter(mod => selectedModIds.has(mod.id));
      const nextRegistry = createModRegistry(mods);
      const credentials = await createOnlineRoom(
        serverUrl,
        nextRegistry.mods,
        getOnlinePackageUploads(mods),
        mapSize
      );
      await enterOnlineRoom(serverUrl, credentials, mods);
    } catch (error) {
      onlineError = error instanceof Error ? error.message : String(error);
      render();
    } finally {
      createRoomButton.disabled = false;
    }
  };
  onlinePanel.appendChild(createRoomButton);

  const joinLabel = document.createElement("label");
  joinLabel.textContent = "Room code";
  const codeInput = document.createElement("input");
  codeInput.type = "text";
  codeInput.maxLength = 6;
  codeInput.autocomplete = "off";
  codeInput.spellcheck = false;
  codeInput.placeholder = "ABC234";
  joinLabel.appendChild(codeInput);
  onlinePanel.appendChild(joinLabel);

  const joinRoomButton = document.createElement("button");
  joinRoomButton.textContent = "Join room";
  joinRoomButton.onclick = async () => {
    joinRoomButton.disabled = true;
    try {
      const serverUrl = normalizeOnlineServerUrl(serverInput.value);
      localStorage.setItem("aura-clash.supabase-url", serverUrl);
      const credentials = await joinOnlineRoom(
        serverUrl,
        codeInput.value,
        getInstalledOnlinePackageUploads(),
        async packages => {
          const packageNames = packages.map(({ manifest }) =>
            `- ${manifest.name} ${manifest.version}`
          ).join("\n");
          if (!window.confirm(
            `This room wants to install and run these mods:\n\n${packageNames}\n\n` +
            "Only continue if you trust the person hosting the room and these mods."
          )) {
            throw new Error("Room join cancelled.");
          }
          for (const packageDownload of packages) {
            await installOnlinePackage(packageDownload);
          }
        }
      );
      const mods = getRoomMods(credentials.mods);
      await enterOnlineRoom(serverUrl, credentials, mods);
    } catch (error) {
      onlineError = error instanceof Error ? error.message : String(error);
      render();
    } finally {
      joinRoomButton.disabled = false;
    }
  };
  onlinePanel.appendChild(joinRoomButton);

  const savedSession = readStoredOnlineSession();
  if (savedSession) {
    const reconnectButton = document.createElement("button");
    reconnectButton.textContent = `Reconnect to ${savedSession.credentials.code}`;
    reconnectButton.onclick = async () => {
      reconnectButton.disabled = true;
      try {
        const mods = getRoomMods(savedSession.credentials.mods);
        await enterOnlineRoom(savedSession.serverUrl, savedSession.credentials, mods);
      } catch (error) {
        onlineError = error instanceof Error ? error.message : String(error);
        render();
      } finally {
        reconnectButton.disabled = false;
      }
    };
    onlinePanel.appendChild(reconnectButton);
  }
  if (onlineError) {
    const errorLine = document.createElement("p");
    errorLine.className = "error";
    errorLine.textContent = onlineError;
    onlinePanel.appendChild(errorLine);
  }
  panel.appendChild(onlinePanel);
  root.appendChild(panel);
}

function readStoredOnlineSession(): {
  serverUrl: string;
  credentials: OnlineRoomCredentials;
} | null {
  let value: string | null;
  try {
    value = sessionStorage.getItem("aura-clash.supabase-session");
  } catch {
    return null;
  }
  if (!value) return null;
  try {
    const saved = JSON.parse(value) as {
      serverUrl?: unknown;
      credentials?: Partial<OnlineRoomCredentials>;
    };
    const credentials = saved.credentials;
    const mods = credentials?.mods;
    if (typeof saved.serverUrl !== "string" ||
        !credentials ||
        typeof credentials.code !== "string" ||
        !/^[A-Z0-9]{6}$/.test(credentials.code) ||
        typeof credentials.token !== "string" ||
        (credentials.player !== 1 && credentials.player !== 2) ||
        !Array.isArray(mods) ||
        mods.some(mod =>
          !mod ||
          typeof mod.id !== "string" ||
          typeof mod.version !== "string"
        )) {
      return null;
    }
    return {
      serverUrl: normalizeOnlineServerUrl(saved.serverUrl),
      credentials: {
        code: credentials.code,
        token: credentials.token,
        player: credentials.player,
        mods,
      },
    };
  } catch {
    return null;
  }
}

function renderOnlineWaiting(
  waitingFor: PlayerId | null,
  headingText?: string
) {
  const panel = document.createElement("main");
  panel.className = "stage";
  const heading = document.createElement("h2");
  heading.textContent = headingText ?? (waitingFor === null
    ? "Connecting to online room…"
    : `Waiting for Player ${waitingFor}`);
  panel.appendChild(heading);
  const code = document.createElement("p");
  code.textContent = `Room code: ${onlineSession?.roomCode ?? ""}`;
  panel.appendChild(code);
  const modNames = registry.mods.map(mod => mod.id).join(", ") || "No mods";
  const mods = document.createElement("p");
  mods.className = "muted";
  mods.textContent = `Room mods: ${modNames}`;
  panel.appendChild(mods);
  if (onlineError) {
    const errorLine = document.createElement("p");
    errorLine.className = "error";
    errorLine.textContent = onlineError;
    panel.appendChild(errorLine);
    if (onlineSession && onlineTurnActions.length > 0) {
      const clearQueued = document.createElement("button");
      clearQueued.textContent = "Clear queued actions";
      clearQueued.onclick = () => {
        onlineTurnActions = [];
        onlineError = "";
        render();
      };
      panel.appendChild(clearQueued);
    }
  }
  if (onlineSession && !onlineSession.connected && !onlineSession.connecting) {
    const session = onlineSession;
    const reconnect = document.createElement("button");
    reconnect.textContent = "Reconnect";
    reconnect.onclick = async () => {
      reconnect.disabled = true;
      await connectSession(session);
      reconnect.disabled = false;
    };
    panel.appendChild(reconnect);
  }
  const exit = document.createElement("button");
  exit.textContent = "Leave room";
  exit.onclick = endOnlineSession;
  panel.appendChild(exit);
  root.appendChild(panel);
}

function renderHandoff(player: 1 | 2) {
  const panel = document.createElement("main");
  panel.className = "stage pass-screen";
  panel.innerHTML = `
    <h2>Pass the device to Player ${player}</h2>
    <p class="muted">Player ${player === 1 ? 2 : 1}, do not look at the next screen.</p>
  `;
  const continueButton = document.createElement("button");
  continueButton.textContent = "Player ready";
  continueButton.onclick = () => {
    handoffTarget = null;
    render();
  };
  panel.appendChild(continueButton);
  root.appendChild(panel);
}

function getOnlineSetupDraft(player: PlayerId): OnlineSetupDraft {
  if (!onlineSetupDraft) {
    const playerState = state.players[player];
    onlineSetupDraft = {
      grid: playerState.grid.map(row => row.map(tile => ({ ...tile }))),
      exit: playerState.exit ? { ...playerState.exit } : null,
    };
  }
  return onlineSetupDraft;
}

function renderSetup() {
  const player = onlineSession?.player ?? state.setupPlayer;
  const playerState = state.players[player];
  const draft = onlineSession ? getOnlineSetupDraft(player) : null;
  const setupGrid = draft?.grid ?? playerState.grid;
  const setupExit = draft ? draft.exit : playerState.exit;
  const opponent = player === 1 ? 2 : 1;
  const panel = document.createElement("main");
  panel.className = "stage";
  panel.innerHTML = onlineSession
    ? `<h2>Player ${player} — Secret Setup</h2><p class="muted">Only you can see and edit your grid. Changes are sent when you finish setup.</p>`
    : `<h2>Player ${player} — Secret Setup</h2><p class="muted">Pass the device before Player ${player === 1 ? 2 : 1} sees this screen.</p>`;
  appendOnlineRoomInfo(panel);
  if (onlineSession && state.setupReady[opponent]) {
    const opponentReady = document.createElement("p");
    opponentReady.className = "muted";
    opponentReady.textContent = `Player ${opponent} has finished setup.`;
    panel.appendChild(opponentReady);
  }
  if (onlineError) {
    const errorLine = document.createElement("p");
    errorLine.className = "error";
    errorLine.textContent = onlineError;
    panel.appendChild(errorLine);
  }

  const grid = document.createElement("div");
  grid.className = "grid";
  grid.style.gridTemplateColumns = `repeat(${state.config.cols}, var(--cell-size))`;

  for (let row = 0; row < state.config.rows; row++) {
    for (let col = 0; col < state.config.cols; col++) {
      const cell = document.createElement("button");
      cell.disabled = onlineSession !== null &&
        (!onlineSession.connected || onlineSession.pending);
      const tile = setupGrid[row][col];
      const isExit = setupExit?.row === row && setupExit?.col === col;
      cell.className = `cell ${tile.type}${isExit ? " exit" : ""}`;
      const tileMarker = applyTileDisplay(cell, tile.type);
      cell.textContent = isExit ? "E" : tileMarker;
      attachTileInfo(cell, tile.type);
      cell.onclick = () => {
        if (selectingExit) {
          selectingExit = false;
          if (onlineSession) {
            getOnlineSetupDraft(player).exit = { row, col };
            onlineError = "";
            render();
            return;
          }
          send({ type: "set-exit", player, exit: { row, col } });
          return;
        }
        const types: Tile["type"][] = [...registry.tiles.keys()];
        const next = types[(types.indexOf(tile.type) + 1) % types.length];
        const gridCopy = setupGrid.map(items => items.map(item => ({ ...item })));
        gridCopy[row][col] = { type: next };
        if (onlineSession) {
          onlineSetupDraft = { grid: gridCopy, exit: setupExit ? { ...setupExit } : null };
          onlineError = "";
          render();
          return;
        }
        send({ type: "set-grid", player, grid: gridCopy });
      };
      cell.oncontextmenu = event => {
        event.preventDefault();
        selectingExit = false;
        if (onlineSession) {
          onlineSetupDraft = {
            grid: setupGrid.map(items => items.map(item => ({ ...item }))),
            exit: { row, col },
          };
          onlineError = "";
          render();
          return;
        }
        send({ type: "set-exit", player, exit: { row, col } });
      };
      grid.appendChild(cell);
    }
  }

  panel.appendChild(grid);
  const controls = document.createElement("div");
  controls.className = "controls";
  const exitButton = document.createElement("button");
  exitButton.textContent = selectingExit
    ? "Tap a square to place exit"
    : "Select exit";
  exitButton.onclick = () => {
    selectingExit = !selectingExit;
    render();
  };
  controls.appendChild(exitButton);
  const done = document.createElement("button");
  done.textContent = "Finish setup";
  done.onclick = async () => {
    if (!setupExit) return window.alert("Select exactly one exit first.");
    if (draft) {
      await send({
        type: "submit-setup",
        player,
        grid: draft.grid.map(row => row.map(tile => ({ ...tile }))),
        exit: { ...setupExit },
      });
    } else {
      await send({ type: "finish-setup", player });
    }
  };
  done.disabled = onlineSession !== null &&
    (!onlineSession.connected || onlineSession.pending);
  controls.appendChild(done);
  panel.appendChild(controls);
  root.appendChild(panel);
}

function renderStarting() {
  const player = state.setupPlayer;
  const playerState = state.players[player];
  const panel = document.createElement("main");
  panel.className = "stage";
  panel.innerHTML = `<h2>Player ${player} — Choose Starting Square</h2>`;
  appendOnlineRoomInfo(panel);
  if (player === 2 && state.players[1].position) {
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = "Player 1's starting square is marked in red.";
    panel.appendChild(note);
  }
  const grid = document.createElement("div");
  grid.className = "grid";
  grid.style.gridTemplateColumns = `repeat(${state.config.cols}, var(--cell-size))`;

  for (let row = 0; row < state.config.rows; row++) {
    for (let col = 0; col < state.config.cols; col++) {
      const cell = document.createElement("button");
      cell.disabled = onlineSession !== null &&
        (!onlineSession.connected || onlineSession.pending);
      const tile = playerState.grid[row][col];
      const selected = playerState.position?.row === row && playerState.position.col === col;
      const opponentStart = player === 2 &&
        state.players[1].position?.row === row &&
        state.players[1].position.col === col;
      cell.className =
        `cell ${selected ? "selected " : ""}${opponentStart ? "opponent-start " : ""}${tile.type}`;
      const tileMarker = applyTileDisplay(cell, tile.type);
      cell.textContent = selected ? "🔵" : opponentStart ? "🔴" : tileMarker;
      if (opponentStart) {
        cell.setAttribute("aria-label", "Player 1's starting square");
      }
      cell.onclick = () => send({ type: "choose-start", player, position: { row, col } });
      grid.appendChild(cell);
    }
  }
  panel.appendChild(grid);
  root.appendChild(panel);
}

function renderPlaying() {
  const player = state.activePlayer;
  const current = state.players[player];
  const hasQueuedPrimaryAction = onlineTurnActions.some(
    action => action.type === "move" || action.type === "scan-exit"
  );
  const panel = document.createElement("main");
  panel.className = "stage";
  panel.innerHTML = `<h2>Player ${player} — Turn ${state.turnNumber} — Your Score: ${current.aura}</h2>`;
  appendOnlineRoomInfo(panel);
  if (state.publicAnnouncements.length > 0) {
    const announcementPanel = document.createElement("div");
    announcementPanel.className = "panel announcement-panel";
    announcementPanel.innerHTML = "<div class=\"muted\">Public announcements</div>";
    for (const announcement of state.publicAnnouncements.slice(-5)) {
      const line = document.createElement("p");
      line.textContent = announcement.text;
      announcementPanel.appendChild(line);
    }
    panel.appendChild(announcementPanel);
  }
  const statuses = getVisibleStatusEntries(current.statuses, registry.statuses);
  if (statuses.length > 0) {
    const statusLine = document.createElement("p");
    statusLine.className = "status-list";
    for (const { definition, count } of statuses) {
      const indicator = document.createElement("span");
      indicator.className = "status-indicator";
      indicator.textContent = formatStatusDisplay(definition, count);
      indicator.setAttribute("role", "img");
      indicator.setAttribute(
        "aria-label",
        `${definition.name}: ${count}${definition.description ? `. ${definition.description}` : ""}`
      );
      indicator.title = definition.description ?? definition.name;
      if (definition.style?.backgroundColor) {
        indicator.style.backgroundColor = definition.style.backgroundColor;
      }
      if (definition.style?.color) indicator.style.color = definition.style.color;
      statusLine.appendChild(indicator);
    }
    panel.appendChild(statusLine);
  }

  const boards = document.createElement("div");
  boards.className = "board-wrap";
  boards.appendChild(createWalkingGrid(player));
  boards.appendChild(createOwnGrid(player));
  panel.appendChild(boards);

  if (moveHighlightsLoading) {
    const hint = document.createElement("p");
    hint.className = "muted";
    hint.textContent = "Checking valid moves…";
    panel.appendChild(hint);
  } else if (moveHighlights !== null) {
    const hint = document.createElement("p");
    hint.className = "muted";
    hint.textContent =
      `${moveHighlights.size} valid movement destination${moveHighlights.size === 1 ? "" : "s"} highlighted. Click your icon to hide them.`;
    panel.appendChild(hint);
  }
  if (moveHighlightError) {
    const errorLine = document.createElement("p");
    errorLine.className = "error";
    errorLine.textContent = moveHighlightError;
    panel.appendChild(errorLine);
  }

  if (onlineSession && onlineTurnActions.length > 0) {
    const queued = document.createElement("p");
    queued.className = "muted";
    queued.textContent = hasQueuedPrimaryAction
      ? "Your action is queued locally. Submit your turn to resolve it and sync with the opponent."
    : "Your announcement change is queued locally. Submit it before scanning or making a move.";
    panel.appendChild(queued);
  }
  if (onlineError) {
    const errorLine = document.createElement("p");
    errorLine.className = "error";
    errorLine.textContent = onlineError;
    panel.appendChild(errorLine);
    if (onlineSession && onlineTurnActions.length > 0) {
      const clearQueued = document.createElement("button");
      clearQueued.textContent = "Clear queued actions";
      clearQueued.onclick = () => {
        onlineTurnActions = [];
        onlineError = "";
        render();
      };
      panel.appendChild(clearQueued);
    }
  }

  const controls = document.createElement("div");
  controls.className = "controls";
  const scan = document.createElement("button");
  scan.textContent = "Scan exit";
  scan.disabled = state.actionTaken || onlineTurnActions.length > 0 ||
    (onlineSession !== null && (!onlineSession.connected || onlineSession.pending));
  scan.onclick = () => send({ type: "scan-exit", player });
  controls.appendChild(scan);

  const leave = document.createElement("button");
  const exitAnnounced = onlineSession
    ? onlineTurnActions.reduce(
        (announced, action) =>
          action.type === "toggle-exit-announcement" ? !announced : announced,
        current.exitAnnounced
      )
    : current.exitAnnounced;
  leave.textContent = exitAnnounced ? "Cancel leave announcement" : "Announce leaving";
  const queuedMove = onlineTurnActions.find(
    (action): action is Extract<Action, { type: "move" }> => action.type === "move"
  );
  const announcementPosition = queuedMove?.to ?? current.position;
  const canAnnounce = current.exitFound &&
    announcementPosition !== null &&
    current.exitFoundPosition !== null &&
    withinOneTile(announcementPosition, current.exitFoundPosition);
  leave.disabled =
    (onlineSession !== null && (!onlineSession.connected || onlineSession.pending)) ||
    (exitAnnounced ? false : !canAnnounce);
  leave.onclick = () => send({ type: "toggle-exit-announcement", player });
  controls.appendChild(leave);

  const end = document.createElement("button");
  end.textContent = onlineSession ? "Submit turn" : "End turn";
  end.disabled = !(onlineSession
    ? onlineTurnActions.length > 0 || state.actionTaken
    : state.actionTaken) ||
    (onlineSession !== null && (!onlineSession.connected || onlineSession.pending));
  end.onclick = () => send({ type: "end-turn", player });
  controls.appendChild(end);
  panel.appendChild(controls);

  const scanStatus = document.createElement("p");
  scanStatus.className = "muted";
  scanStatus.textContent = current.exitFoundPosition
    ? `Exit found at row ${current.exitFoundPosition.row + 1}, column ${current.exitFoundPosition.col + 1}.`
    : "No exit location found.";
  panel.appendChild(scanStatus);
  root.appendChild(panel);
}

function createWalkingGrid(player: 1 | 2) {
  const current = state.players[player];
  const opponent = state.players[player === 1 ? 2 : 1];
  const queuedMove = onlineTurnActions.find(
    (action): action is Extract<Action, { type: "move" }> => action.type === "move"
  );
  const panel = document.createElement("section");
  panel.className = "panel";
  panel.innerHTML =
    "<div class=\"muted\">Opponent map — click your blue icon to highlight valid moves. Hover or hold a known tile to inspect it.</div>";
  const grid = document.createElement("div");
  grid.className = "grid";
  grid.style.gridTemplateColumns = `repeat(${state.config.cols}, var(--cell-size))`;

  for (let row = 0; row < state.config.rows; row++) {
    for (let col = 0; col < state.config.cols; col++) {
      const position = { row, col };
      const cell = document.createElement("button");
      const isPosition = current.position?.row === row && current.position.col === col;
      const isValidMove = moveHighlights?.has(movementPositionKey(position)) ?? false;
      const isQueuedDestination = queuedMove?.to.row === row && queuedMove.to.col === col;
      const opponentPosition = opponent.position?.row === row && opponent.position.col === col;
      const cooldownUntil = current.cooldowns[`${row}:${col}`];
      const discoveredTile = current.revealed[`${row}:${col}`];
      const isRevealed = discoveredTile !== undefined;
      cell.className = isRevealed ? `cell ${discoveredTile}` : "cell hidden";
      const tileMarker = isRevealed ? applyTileDisplay(cell, discoveredTile) : "";
      if (cooldownUntil && cooldownUntil >= current.turnCount) cell.classList.add("cooldown");
      if (isPosition) cell.classList.add("selected");
      if (isValidMove) cell.classList.add("valid-move");
      if (isQueuedDestination) cell.classList.add("queued");
      if (current.exitFoundPosition?.row === row && current.exitFoundPosition.col === col) {
        cell.classList.add("exit");
      }
      const markers = [
        isPosition ? "🔵" : "",
        opponentPosition ? "🔴" : "",
      ].filter(Boolean);
      const markerText = markers.length > 0 ? markers.join(" ") : "";
      cell.textContent = markerText
        ? markerText
        : isRevealed
          ? tileMarker
          : "?";
      cell.setAttribute(
        "aria-label",
        `${isRevealed ? `Explored ${discoveredTile} tile` : "Unexplored tile"}${
          isPosition ? ", your position" : ""
        }${isQueuedDestination ? ", queued destination" : ""
        }${isValidMove ? ", valid move destination" : ""
          }${isPosition
            ? isValidMove
              ? ", click to use this move"
              : ", click to highlight valid moves"
            : ""
        }${opponentPosition ? ", opponent position" : ""}`
      );
      if (isPosition) {
          cell.title = isValidMove
            ? "Click your icon to use this move."
            : moveHighlights === null
              ? "Click your icon to highlight valid moves."
              : "Click your icon to hide move highlights.";
      } else if (isValidMove) {
        cell.title = "Valid movement destination.";
      } else if (isQueuedDestination) {
        cell.title = "Queued destination — submit your turn to resolve.";
      }
      if (isRevealed) attachTileInfo(cell, discoveredTile);
      const blockedByCooldown =
        cooldownUntil !== undefined && cooldownUntil >= current.turnCount;
      const hasQueuedPrimaryAction = onlineTurnActions.some(
        action => action.type === "move" || action.type === "scan-exit"
      );
      cell.disabled = state.actionTaken ||
        (onlineSession !== null && hasQueuedPrimaryAction) ||
        (moveHighlights !== null && !isValidMove && !isPosition) ||
        blockedByCooldown ||
        (onlineSession !== null && (!onlineSession.connected || onlineSession.pending));
      cell.onclick = () => {
        if (isPosition && !(moveHighlights?.has(movementPositionKey(position)) ?? false)) {
          void toggleMoveHighlights(player);
          return;
        }
        const darkenedStatus = Object.entries(current.statuses).find(([id]) =>
          registry.statuses.get(id)?.moveAnnouncement
        );
        if (darkenedStatus) {
          const definition = registry.statuses.get(darkenedStatus[0]);
          const ownType = current.grid[row][col].type;
          const opponentType = current.revealed[`${row}:${col}`];
          const choices = Array.from(new Set([
            ownType,
            ...(opponentType ? [opponentType] : []),
          ])).join(", ");
          const announcedTile = window.prompt(
            `${definition?.moveAnnouncement?.prompt ?? "Announce the destination tile."}\nOptions: ${choices}`
          );
          if (!announcedTile) return;
          send({
            type: "move",
            player,
            to: position,
            announcedTile,
          });
          return;
        }
        send({ type: "move", player, to: position });
      };
      grid.appendChild(cell);
    }
  }
  panel.appendChild(grid);
  return panel;
}

function createOwnGrid(player: 1 | 2) {
  const current = state.players[player];
  const panel = document.createElement("section");
  panel.className = "panel";
  panel.innerHTML =
    "<div class=\"muted\">Your grid — hover or hold a tile to inspect it.</div>";
  const grid = document.createElement("div");
  grid.className = "grid";
  grid.style.gridTemplateColumns = `repeat(${state.config.cols}, var(--cell-size))`;

  for (let row = 0; row < state.config.rows; row++) {
    for (let col = 0; col < state.config.cols; col++) {
      const tile = current.grid[row][col];
      const isExit = current.exit?.row === row && current.exit.col === col;
      const isPosition = current.position?.row === row && current.position.col === col;
      const cell = document.createElement("div");
      cell.className = `cell ${tile.type}${isExit ? " exit" : ""}`;
      const tileMarker = applyTileDisplay(cell, tile.type);
      cell.textContent = isPosition
        ? "🔵"
        : isExit
          ? "E"
          : tileMarker;
      attachTileInfo(cell, tile.type);
      grid.appendChild(cell);
    }
  }
  panel.appendChild(grid);
  return panel;
}

function createFullGrid(player: 1 | 2) {
  const gridState = state.players[player];
  const panel = document.createElement("section");
  panel.className = "panel";
  panel.innerHTML = `<div class="muted">Player ${player} grid</div>`;
  const grid = document.createElement("div");
  grid.className = "grid";
  grid.style.gridTemplateColumns = `repeat(${state.config.cols}, var(--cell-size))`;

  for (let row = 0; row < state.config.rows; row++) {
    for (let col = 0; col < state.config.cols; col++) {
      const tile = gridState.grid[row][col];
      const isExit = gridState.exit?.row === row && gridState.exit.col === col;
      const isPosition = gridState.position?.row === row && gridState.position.col === col;
      const cell = document.createElement("div");
      cell.className = `cell ${tile.type}${isExit ? " exit" : ""}`;
      const tileMarker = applyTileDisplay(cell, tile.type);
      cell.textContent = isPosition
        ? (player === 1 ? "🔵" : "🔴")
        : isExit
          ? "E"
          : tileMarker;
      attachTileInfo(cell, tile.type);
      grid.appendChild(cell);
    }
  }
  panel.appendChild(grid);
  return panel;
}

function renderFinished() {
  const winner = state.winner;
  const panel = document.createElement("main");
  panel.className = "stage";
  appendOnlineRoomInfo(panel);
  panel.innerHTML = `<h2>Game Over</h2><p>Player ${winner} wins!</p>
    <p>Player 1 aura: ${state.players[1].aura}</p>
    <p>Player 2 aura: ${state.players[2].aura}</p>`;
  const boards = document.createElement("div");
  boards.className = "board-wrap";
  boards.appendChild(createFullGrid(1));
  boards.appendChild(createFullGrid(2));
  panel.appendChild(boards);
  if (onlineSession) {
    const exit = document.createElement("button");
    exit.textContent = "Leave room";
    exit.onclick = endOnlineSession;
    panel.appendChild(exit);
  }
  root.appendChild(panel);
}

function appendOnlineRoomInfo(panel: HTMLElement) {
  if (!onlineSession) return;
  const roomInfo = document.createElement("p");
  roomInfo.className = "muted";
  roomInfo.textContent = `Online room ${onlineSession.roomCode} — Player ${onlineSession.player}${
    onlineSession.pending ? " — syncing turn…" : ""
  }`;
  panel.appendChild(roomInfo);
  if (onlineError) {
    const errorLine = document.createElement("p");
    errorLine.className = "error";
    errorLine.textContent = onlineError;
    panel.appendChild(errorLine);
  }
}

function applyTileDisplay(cell: HTMLElement, type: Tile["type"]): string {
  const tile = registry.tiles.get(type);
  if (!tile) throw new Error(`Missing registered tile definition: ${type}.`);
  cell.style.backgroundColor = tile.display.backgroundColor;
  cell.style.color = tile.display.textColor;
  cell.style.backgroundImage = tile.display.image
    ? `url(${JSON.stringify(tile.display.image)})`
    : "";
  cell.style.backgroundSize = "cover";
  cell.style.backgroundPosition = "center";
  return tile.display.symbol;
}

function getTileInfoDescription(type: Tile["type"]): string {
  const tile = registry.tiles.get(type);
  if (!tile) throw new Error(`Missing registered tile definition: ${type}.`);
  const description =
    tile.description?.trim() || "This mod has not provided a description.";
  const aura = `${tile.aura > 0 ? "+" : ""}${tile.aura}`;
  return `${description} Aura contribution: ${aura}.`;
}

function positionTileInfo(popover: HTMLElement, clientX: number, clientY: number) {
  const bounds = popover.getBoundingClientRect();
  const margin = 8;
  const offset = 12;
  const left = clientX + offset + bounds.width > window.innerWidth - margin
    ? clientX - bounds.width - offset
    : clientX + offset;
  const top = clientY + offset + bounds.height > window.innerHeight - margin
    ? clientY - bounds.height - offset
    : clientY + offset;
  popover.style.left =
    `${Math.max(margin, Math.min(left, window.innerWidth - bounds.width - margin))}px`;
  popover.style.top =
    `${Math.max(margin, Math.min(top, window.innerHeight - bounds.height - margin))}px`;
}

function hideTileInfo() {
  if (tileInfoDismissTimer !== null) {
    window.clearTimeout(tileInfoDismissTimer);
    tileInfoDismissTimer = null;
  }
  root.querySelector(".tile-info-popover")?.remove();
}

function showTileInfo(
  type: Tile["type"],
  clientX: number,
  clientY: number,
  dismissAfter?: number
) {
  const tile = registry.tiles.get(type);
  if (!tile) throw new Error(`Missing registered tile definition: ${type}.`);
  let popover = root.querySelector<HTMLElement>(".tile-info-popover");
  if (!popover) {
    popover = document.createElement("aside");
    popover.className = "tile-info-popover";
    popover.setAttribute("role", "tooltip");
    root.appendChild(popover);
  }
  popover.replaceChildren();

  const heading = document.createElement("strong");
  heading.textContent = `${type} tile`;
  const description = document.createElement("span");
  description.textContent =
    tile.description?.trim() || "This mod has not provided a description.";
  const aura = document.createElement("span");
  aura.className = "tile-info-aura";
  aura.textContent = `Aura: ${tile.aura > 0 ? "+" : ""}${tile.aura}`;

  popover.append(heading, description, aura);
  positionTileInfo(popover, clientX, clientY);
  if (tileInfoDismissTimer !== null) {
    window.clearTimeout(tileInfoDismissTimer);
    tileInfoDismissTimer = null;
  }
  if (dismissAfter !== undefined) {
    tileInfoDismissTimer = window.setTimeout(hideTileInfo, dismissAfter);
  }
}

function attachTileInfo(cell: HTMLElement, type: Tile["type"]) {
  const description = getTileInfoDescription(type);
  cell.setAttribute("aria-description", description);
  cell.tabIndex = 0;

  cell.addEventListener("focus", () => {
    if (!cell.matches(":focus-visible")) return;
    const bounds = cell.getBoundingClientRect();
    showTileInfo(type, bounds.left, bounds.bottom);
  });
  cell.addEventListener("blur", hideTileInfo);
  cell.addEventListener("pointerenter", event => {
    if (event.pointerType === "mouse") {
      showTileInfo(type, event.clientX, event.clientY);
    }
  });
  cell.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse") {
      showTileInfo(type, event.clientX, event.clientY);
    }
  });
  cell.addEventListener("pointerleave", event => {
    if (event.pointerType === "mouse") hideTileInfo();
  });

  let longPressTimer: number | null = null;
  let suppressClickUntil = 0;
  let pointerStart: { x: number; y: number } | null = null;
  const cancelLongPress = () => {
    if (longPressTimer !== null) {
      window.clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    pointerStart = null;
  };
  cell.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse" || event.button !== 0) return;
    hideTileInfo();
    cancelLongPress();
    pointerStart = { x: event.clientX, y: event.clientY };
    const { clientX, clientY } = event;
    longPressTimer = window.setTimeout(() => {
      longPressTimer = null;
      suppressClickUntil = Date.now() + 1000;
      showTileInfo(type, clientX, clientY, 4500);
    }, 550);
  });
  cell.addEventListener("pointerup", cancelLongPress);
  cell.addEventListener("pointercancel", cancelLongPress);
  cell.addEventListener("pointerleave", cancelLongPress);
  cell.addEventListener("pointermove", event => {
    if (
      pointerStart &&
      Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 10
    ) {
      cancelLongPress();
    }
  });
  cell.addEventListener("click", event => {
    if (Date.now() < suppressClickUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}

document.addEventListener("pointerdown", event => {
  const target = event.target;
  if (target instanceof Element && target.closest(".tile-info-popover")) return;
  hideTileInfo();
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape") hideTileInfo();
});

render();
