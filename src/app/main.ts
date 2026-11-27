import "../style.css";
import {
  applyAction,
  createMatch,
  orthogonallyNearby,
  type Action,
  type MatchState,
  type Tile,
} from "../game/engine";
import { createModRegistry } from "../game/modding";
import { availableMods as builtInMods } from "../game/discoverMods";
import { formatStatusDisplay } from "./statusDisplay";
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
import type { GameMod } from "../game/modding";

const root = document.querySelector<HTMLDivElement>("#root")!;
let registry = createModRegistry();
let state = createMatch(4, 4, registry);
let handoffTarget: 1 | 2 | null = null;
let configured = false;
let importedMods: GameMod[] = [];
let importedRuntimes = new Map<string, PackageRuntime>();
let installedPackages: InstalledModPackage[] = [];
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

async function send(action: Action) {
  const result = await applyAction(state, action, registry);
  if (!result.ok) {
    window.alert(result.reason);
    return;
  }
  state = result.state;
  if (action.type === "choose-start") {
    handoffTarget = state.phase === "starting" ? 2 : 1;
  } else if (action.type === "end-turn") {
    handoffTarget = state.activePlayer;
  }
  render();
}

function render() {
  root.innerHTML = "";
  if (!configured) return renderMatchConfig();
  if (handoffTarget !== null) return renderHandoff(handoffTarget);
  if (state.phase === "finished") return renderFinished();
  if (state.phase === "setup") return renderSetup();
  if (state.phase === "starting") return renderStarting();
  renderPlaying();
}

function renderMatchConfig() {
  const panel = document.createElement("main");
  panel.className = "stage";
  panel.innerHTML = "<h2>New Match</h2><p class=\"muted\">Choose optional mods for this match.</p>";
  const selectedMods = new Set<string>();
  const availableMods = getAvailableMods();
  const modOptions = document.createElement("div");
  modOptions.className = "mod-options";
  for (const mod of availableMods) {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.onchange = () => {
      if (checkbox.checked) selectedMods.add(mod.id);
      else selectedMods.delete(mod.id);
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
          let pendingRuntime: PackageRuntime | undefined;
          try {
            const result = await executePackageSetup(
              inspected.manifest,
              inspected.entrySource,
              inspected.assets
            );
            pendingRuntime = result.runtime;
            const digest = await crypto.subtle.digest("SHA-256", archiveBuffer);
            const archiveHash = Array.from(new Uint8Array(digest))
              .map(byte => byte.toString(16).padStart(2, "0"))
              .join("");
            const record: InstalledModPackage = {
              key: `${inspected.manifest.id}@${inspected.manifest.version}`,
              manifest: inspected.manifest,
              archiveHash,
              archiveBytes: archiveBuffer,
              entrySource: inspected.entrySource,
              installedAt: Date.now(),
            };
            await saveInstalledModPackage(record);
            installedPackages = await listInstalledModPackages();
            importedMods = importedMods.filter(mod =>
              mod.id !== result.mod.id
            );
            importedMods.push(result.mod);
            importedRuntimes.set(record.key, result.runtime);
            pendingRuntime = undefined;
            const installedMessage = document.createElement("p");
            installedMessage.textContent =
              `${inspected.manifest.name} is installed and available in the mod list.`;
            packageResult.appendChild(installedMessage);
            render();
          } catch (error) {
            pendingRuntime?.dispose();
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

  const start = document.createElement("button");
  start.className = "start-match";
  start.textContent = "Start match";
  start.onclick = () => {
    try {
      registry = createModRegistry(
        availableMods.filter(mod => selectedMods.has(mod.id))
      );
      state = createMatch(4, 4, registry);
      configured = true;
      render();
    } catch (error) {
      window.alert(
        `Could not start match: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };
  panel.appendChild(start);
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

function renderSetup() {
  const player = state.setupPlayer;
  const playerState = state.players[player];
  const panel = document.createElement("main");
  panel.className = "stage";
  panel.innerHTML = `<h2>Player ${player} — Secret Setup</h2><p class="muted">Pass the device before Player ${player === 1 ? 2 : 1} sees this screen.</p>`;

  const grid = document.createElement("div");
  grid.className = "grid";
  grid.style.gridTemplateColumns = `repeat(${state.config.cols}, var(--cell-size))`;

  for (let row = 0; row < state.config.rows; row++) {
    for (let col = 0; col < state.config.cols; col++) {
      const cell = document.createElement("button");
      const tile = playerState.grid[row][col];
      const isExit = playerState.exit?.row === row && playerState.exit?.col === col;
      cell.className = `cell ${tile.type}${isExit ? " exit" : ""}`;
      const tileMarker = applyTileDisplay(cell, tile.type);
      cell.textContent = isExit ? "E" : tileMarker;
      cell.onclick = () => {
        if (selectingExit) {
          selectingExit = false;
          send({ type: "set-exit", player, exit: { row, col } });
          return;
        }
        const types: Tile["type"][] = [...registry.tiles.keys()];
        const next = types[(types.indexOf(tile.type) + 1) % types.length];
        const gridCopy = playerState.grid.map(items => items.map(item => ({ ...item })));
        gridCopy[row][col] = { type: next };
        send({ type: "set-grid", player, grid: gridCopy });
      };
      cell.oncontextmenu = event => {
        event.preventDefault();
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
    if (!playerState.exit) return window.alert("Select exactly one exit first.");
    const result = await applyAction(state, { type: "finish-setup", player }, registry);
    if (!result.ok) {
      window.alert(result.reason);
      return;
    }
    state = result.state;
    if (state.phase === "starting") {
      handoffTarget = 1;
    }
    render();
  };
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
  const panel = document.createElement("main");
  panel.className = "stage";
  panel.innerHTML = `<h2>Player ${player} — Turn ${state.turnNumber} — Your Score: ${current.aura}</h2>`;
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
  const statuses = Object.entries(current.statuses);
  if (statuses.length > 0) {
    const statusLine = document.createElement("p");
    statusLine.className = "status-list";
    for (const [id, count] of statuses) {
      const definition = registry.statuses.get(id);
      if (!definition) throw new Error(`Missing registered status definition: ${id}.`);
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

  const controls = document.createElement("div");
  controls.className = "controls";
  const scan = document.createElement("button");
  scan.textContent = "Scan exit";
  scan.disabled = state.actionTaken;
  scan.onclick = () => send({ type: "scan-exit", player });
  controls.appendChild(scan);

  const leave = document.createElement("button");
  leave.textContent = current.exitAnnounced ? "Cancel leave announcement" : "Announce leaving";
  const canAnnounce = current.exitFound &&
    current.position !== null &&
    state.players[player === 1 ? 2 : 1].exit !== null &&
    orthogonallyNearby(current.position, state.players[player === 1 ? 2 : 1].exit!);
  leave.disabled = current.exitAnnounced ? false : !canAnnounce;
  leave.onclick = () => send({ type: "toggle-exit-announcement", player });
  controls.appendChild(leave);

  const end = document.createElement("button");
  end.textContent = "End turn";
  end.disabled = !state.actionTaken;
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
  const panel = document.createElement("section");
  panel.className = "panel";
  panel.innerHTML = "<div class=\"muted\">Opponent map</div>";
  const grid = document.createElement("div");
  grid.className = "grid";
  grid.style.gridTemplateColumns = `repeat(${state.config.cols}, var(--cell-size))`;

  for (let row = 0; row < state.config.rows; row++) {
    for (let col = 0; col < state.config.cols; col++) {
      const position = { row, col };
      const cell = document.createElement("button");
      const isPosition = current.position?.row === row && current.position.col === col;
      const opponentPosition = opponent.position?.row === row && opponent.position.col === col;
      const cooldownUntil = current.cooldowns[`${row}:${col}`];
      const discoveredTile = current.revealed[`${row}:${col}`];
      const isRevealed = discoveredTile !== undefined;
      cell.className = isRevealed ? `cell ${discoveredTile}` : "cell hidden";
      const tileMarker = isRevealed ? applyTileDisplay(cell, discoveredTile) : "";
      if (cooldownUntil && cooldownUntil >= current.turnCount) cell.classList.add("cooldown");
      if (isPosition) cell.classList.add("selected");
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
        }${opponentPosition ? ", opponent position" : ""}`
      );
      const blockedByCooldown =
        cooldownUntil !== undefined && cooldownUntil >= current.turnCount;
      cell.disabled = state.actionTaken || blockedByCooldown;
      cell.onclick = () => {
        const darkenedStatus = Object.entries(current.statuses).find(([id]) =>
          registry.statuses.get(id)?.moveAnnouncement
        );
        if (darkenedStatus) {
          const definition = registry.statuses.get(darkenedStatus[0]);
          const ownType = current.grid[row][col].type;
          const opponentType = opponent.grid[row][col].type;
          const choices = Array.from(new Set([ownType, opponentType])).join(", ");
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
  panel.innerHTML = "<div class=\"muted\">Your grid</div>";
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
  panel.innerHTML = `<h2>Game Over</h2><p>Player ${winner} wins!</p>
    <p>Player 1 aura: ${state.players[1].aura}</p>
    <p>Player 2 aura: ${state.players[2].aura}</p>`;
  const boards = document.createElement("div");
  boards.className = "board-wrap";
  boards.appendChild(createFullGrid(1));
  boards.appendChild(createFullGrid(2));
  panel.appendChild(boards);
  root.appendChild(panel);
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

render();
