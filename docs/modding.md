# Built-in and package mod APIs

Built-in TypeScript mods run as application code and must be trusted. Imported ZIP package code uses the restricted package runtime in a sandboxed iframe in the browser. When used in an online room, the Worker validates and runs the uploaded entry point inside a separate QuickJS WebAssembly interpreter with memory, stack, setup-time, and hook CPU-interruption limits. It does not expose Worker globals, filesystem access, network access, room-server secrets, or other rooms to package code. A mod receives only the current match data passed to its hooks; its gameplay effects can still be unrestricted within that match.

## Import package status

The New Match screen validates and can locally install `.zip` files. It checks `manifest.json`, archive paths, size limits, the compiled JavaScript entry point, and API compatibility. ZIP parsing is bounded and entry paths are never extracted to the filesystem. The browser iframe and online QuickJS runtime are separate environments; package code does not execute in the application or Worker global context. Only install or join with packages you trust.

The package entry must be self-contained JavaScript: imports and TypeScript are not supported, so bundle helper files into the entry before zipping. The browser package runtime supports tile-count setup constraints; it currently treats custom JavaScript setup validators as valid. The online Worker runs custom validators in QuickJS.

Online rooms upload each selected ZIP to the room server. The server verifies the archive itself, computes a SHA-256 digest, and keeps the package with the room until it expires. Joining players can download and install the exact package after confirming they trust the host and mod; the server verifies its hash, mod ID, and version before joining. Online rooms accept up to eight uploaded mods and 10 MiB total ZIP data. Setup and hook execution are resource-limited; hooks used online must finish synchronously. No special server-side production import is needed for a custom package.

## Tile image assets

ZIP mods can bundle PNG, JPEG, or WebP tile images (up to 4 MiB per image), or reference remote HTTPS images with those file extensions. Use the exact ZIP path for a bundled image or the full URL for a remote image in `display.image`:

```js
api.registerTile({
  type: "moon",
  aura: 0,
  description: "A moonlit tile with a special effect.",
  display: {
    symbol: "",
    backgroundColor: "#111827",
    textColor: "#ffffff",
    image: "assets/moon.webp",
  },
});
```

Include `assets/moon.webp` in the ZIP when using a bundled image. The image is used as the tile background; a non-empty `symbol` is drawn over it. The `symbol`, `backgroundColor`, and `textColor` fields may be omitted when using an image; omitted presentation values use the standard neutral tile styling. Remote images require an internet connection, may change or disappear, and their host receives requests from players' browsers. Only tile images are supported currently; mods cannot yet add arbitrary images, audio, fonts, or custom UI.

## Add a built-in mod

Put a `.ts` file in `src/game/mods/` and export a `GameMod` object from it. The app discovers exported mods in that folder and lists them on the New Match screen.

```ts
import type { GameMod } from "../modding";

export const exampleMod: GameMod = {
  id: "your-name.example",
  version: "1.0.0",
  name: "Example",
  setup(api) {
    // Register tiles and tile-resolution hooks here.
  },
};
```

Save the file, refresh the app if needed, select the mod under New Match, and start a match. Mods execute as application code, so only add code you trust.

Create a registry from the mods enabled for a match, and pass the same registry to both `createMatch` and every `applyAction` call. The match records the enabled mod IDs and versions; the engine rejects actions if the runtime registry does not match that configuration.

```ts
import { createModRegistry } from "../src/game/modding";

export const relicMod = {
  id: "example.relic",
  version: "1.0.0",
  setup(api) {
    api.registerTile({
      type: "relic",
      aura: 2,
      display: {
        symbol: "✦",
        backgroundColor: "#553c9a",
        textColor: "#ede9fe",
      },
    });
    api.onTileResolution(({ tiles }) =>
      tiles.includes("relic")
        ? { statusDeltas: { focus: 1 } }
        : undefined
    );
  },
};

const registry = createModRegistry([relicMod]);
```

`registerTile` adds a tile type, its base aura value, and its presentation. `symbol`, `backgroundColor`, and `textColor` are optional; omitted values default to an empty symbol and the standard neutral tile colors. The UI reads normalized display values from the registry; mods do not need tile-specific CSS or renderer conditionals. Duplicate tile types, duplicate mod IDs, missing metadata, unknown grid tiles, invalid hook results, and mismatched match configuration are rejected explicitly.

The optional `description` is shown when a player inspects a tile by hovering, keyboard-focusing, or pressing and holding it on a touch screen. The compact tooltip follows the pointer on desktop. Include the tile's special behavior in this text; its base Aura contribution is shown separately. If omitted, the game says that the mod did not provide a description. Opponent tiles can only be inspected after they have been revealed; unknown tiles remain hidden.

`registerStatus` declares the status ID used in numeric game state along with its name, symbol, optional style, description, visibility, and presentation mode. Statuses are visible by default; set `visible: false` to keep an internal status out of the UI while retaining it in game state. The default `symbols` mode repeats the icon once per unit. It may set `maxSymbols`; values above that limit render as the capped icons plus a remainder (for example, `🛡️🛡️🛡️ +2`). Use `presentation: { kind: "count" }` for a compact icon-and-number display. Numeric counts remain in the game state regardless of presentation. Status deltas from hooks must refer to registered statuses and cannot make a count negative.

`onTileResolution` runs after the two grid tiles' base aura values are combined. Hooks run in mod-ID order, so effects are deterministic. Each hook receives the moving player, both tile types, and a read-only snapshot of that player's statuses. It may return an aura adjustment and integer status deltas.

The built-in base game uses the same tile registry and resolution pipeline. A match with no optional mods behaves as before.

## State transaction API

Mods that need to change more than aura and statuses can register a state transaction:

```ts
api.onStateTransaction(({ event, player, action, state }) => {
  if (event === "movement") {
    state.players[player].statuses.extraMove = 1;
  }
});
```

The engine passes a cloned match state. `state` is a transaction draft, not the real match state. Mutations are validated and committed atomically after the event. Movement transactions include `auraChange`, the signed aura amount produced by tile resolution. Supported event names currently include `movement`, `turn-start`, `turn-end`, `tile-resolution`, `exit-scan`, and `exit-discovery`. Package hooks receive the same transaction context through the restricted package runtime.

## Setup constraints

Mods can register exact, minimum, or maximum tile-count requirements:

```ts
api.registerSetupConstraint({
  kind: "tile-count",
  id: "example.exact",
  name: "Example tile",
  scope: "player",
  tileType: "example",
  exact: 1,
});
```

A constraint can also validate a grid with custom JavaScript:

```ts
api.registerSetupConstraint({
  kind: "custom",
  id: "example.edge-tile",
  name: "Edge tile",
  scope: "player",
  validate({ grid }) {
    // Inspect grid and return true/false or { valid, message }.
    return { valid: true };
  },
});
```

The engine combines constraints from all active mods when a player selects **Finish setup**. Grid edits may temporarily violate tile-count limits while the player cycles through tile types; an invalid setup is rejected at finish time with the constraint's message.

## Action validation, movement rules, and move announcements

Action validation can reject an action before the engine applies it:

```ts
api.onActionValidation(({ state, player, action }) => {
  if (action.type === "move" && state.players[player].statuses.darkened > 0) {
    return action.announcedTile
      ? { valid: true }
      : { valid: false, message: "Announce the destination tile." };
  }
  return { valid: true };
});
```

Movement validation can replace the default adjacent-square rule. A hook receives the current state and the attempted move's `from` and `to` positions. Return `{ valid: true }` to allow a move that the default rule would reject, `{ valid: false, message }` to reject it, or `undefined` to defer to the next movement hook. If every hook defers, the default adjacent-square rule applies. Hooks are checked in mod-ID order, and the first defined result decides movement. Board bounds, cooldowns, action validation, and the existing exit behavior are still enforced. Clicking the player's icon on the opponent map highlights destinations allowed by the same movement rules.

Because movement hooks receive the current state, a mod can switch rules as the match changes—for example, selecting a movement pattern based on a status added by a state transaction:

```js
api.onMovementValidation(({ state, player, from, to }) => {
  if (!state.players[player].statuses.knightMovement) return;
  const rows = Math.abs(to.row - from.row);
  const cols = Math.abs(to.col - from.col);
  return rows * cols === 2
    ? { valid: true }
    : { valid: false, message: "Move like a knight." };
});
```

Status definitions may declare `moveAnnouncement` metadata. The UI can use that metadata to request a destination-tile announcement without mod-specific rendering code.