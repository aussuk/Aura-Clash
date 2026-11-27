# Aura Clash

Aura Clash is a two-player tactical exploration game. Each player secretly prepares a grid, explores the board, and tries to collect more aura than their opponent before finding their exit.

The game rewards careful movement, deduction, risk management, and bluffing.

## Table of Contents

- [1. Objective](#1-objective)
- [2. Setup](#2-setup)
- [3. Tiles and Aura](#3-tiles-and-aura)
- [4. Turns and Movement](#4-turns-and-movement)
- [5. Tile Resolution and Scoring](#5-tile-resolution-and-scoring)
- [6. Tile Cooldowns](#6-tile-cooldowns)
- [7. Exit Scans](#7-exit-scans)
- [8. Leaving the Board](#8-leaving-the-board)
- [9. Ending and Winning](#9-ending-and-winning)
- [10. Strategy](#10-strategy)
- [11. Optional Built-in Mod: Shields](#11-optional-built-in-mod-shields)

## 1. Objective

Each player secretly places tiles on a grid and chooses an exit. During the game, both players explore corresponding positions in their own grids.

When a player enters a square, the tile at that position in each player's grid contributes to the aura change. Players may keep their aura totals secret until the game ends.

The objective is to finish with more aura than the opponent by choosing when to explore, when to take risks, and when to leave through the exit.

## 2. Setup

1. Two players participate in a match.
2. Both players prepare grids with the same dimensions. The dimensions are selected before the match; examples include a 4×4 or 6×3 grid.
3. Each player secretly places tiles in their own grid.
4. Each player secretly chooses exactly one exit square. The exit can be located on any square.
5. Players begin the game according to the match's starting-position rules.

Each player's grid and exit must remain secret until they are legitimately revealed.

## 3. Tiles and Aura

The base game contains three tile types.

| Tile | Aura value | Effect |
|---|---:|---|
| Treasure | +1 | Grants one aura. |
| Trap | −1 | Removes one aura. |
| Empty | 0 | Has no effect on aura. |

When a player enters a square, the tiles at the same position in both players' grids are resolved together. Their aura values are added to determine the change for that visit.

Examples:

- Treasure + Treasure = +2 aura.
- Treasure + Empty = +1 aura.
- Trap + Empty = −1 aura.
- Trap + Trap = −2 aura.
- Empty + Empty = 0 aura.

Aura changes are applied to the player who made the move. Players may choose to tell their opponent how much aura they gained or lost, but doing so can reveal information about their own grid.

**Shields are not part of the base game.** They are available through the optional built-in Shields mod described in Section 11.

## 4. Turns and Movement

On each turn, a player must perform a legal action. They cannot pass without taking an action.

The main actions are:

- **Move:** move to an adjacent square.
- **Exit scan:** spend the turn checking whether the exit is on the player's current square or an orthogonally adjacent square.

Movement follows the king's movement in chess. A player may move one square horizontally, vertically, or diagonally.

A move must be to an adjacent square. Moving more than one square in a single move is illegal.

A square on cooldown cannot be entered, even if it is otherwise adjacent.

## 5. Tile Resolution and Scoring

When a player moves onto a square:

1. The player asks the opponent which tile is in that position in the opponent's grid.
2. The opponent truthfully answers: Treasure, Trap, or Empty.
3. The moving player checks the tile in the same position in their own grid.
4. The two tiles are resolved together, and their aura values are added.
5. The aura change is applied to the moving player.

Players may optionally reveal the amount of aura they gained or lost. Doing so may reveal the tile in their own grid, so they are not required to disclose the amount.

The tile on the exit square also counts when that square is entered.

## 6. Tile Cooldowns

After a player enters a square, that square is placed on cooldown for that player.

The cooldown prevents the player from entering the same square again during their next turn. After that turn has passed, the square becomes available again.

**A cooldown lasts for one turn, not one movement.** Any action that consumes a turn counts, including an exit scan.

For example:

- On Turn 1, a player enters square A. Square A goes on cooldown.
- On Turn 2, the player cannot enter square A again. They may move elsewhere or perform another legal action.
- Once Turn 2 has passed, the cooldown expires. Square A can be entered again on Turn 3.

If the player performs an exit scan on Turn 2 instead of moving, the cooldown still expires after that turn. They can therefore return to square A on Turn 3 if it is a legal destination.

Cooldowns are tracked separately for each player.

## 7. Exit Scans

Instead of moving, a player may spend their turn scanning for the opponent's exit.

The player asks: **“Is the opponent's exit next to me?”**

The opponent must answer truthfully with **yes** or **no**. If the answer is yes, the exact opponent exit square is revealed.

For this scan, “next to me” includes the square the player currently occupies and the squares immediately above, below, left, or right of it. Diagonal squares do not count.

The scan reveals whether the opponent's exit is in that area.

If the answer is yes, the player may announce that they are leaving and attempt to exit. If the answer is no, they must continue exploring.

Exit scans may be performed on consecutive turns.

## 8. Leaving the Board

After an exit scan confirms that the exit is nearby, a player may decide to leave and must announce:

**“Imma leave now bro.”**

The announcement indicates that they are attempting to leave through their exit.

If a player enters their exit square without making this announcement, the move is treated as an ordinary move. They do not leave, and the game continues as normal.

A player may announce that they are leaving even if they do not know the exit's exact location. If they successfully enter their exit square as part of that attempt, the game ends immediately.

The tiles on the exit square count toward the aura change, just like tiles on any other square.

## 9. Ending and Winning

The game ends immediately when a player successfully leaves through their exit.

At the end of the game:

1. Both players reveal their final aura totals.
2. Both players reveal their complete grids and exit locations.
3. The player with the higher aura total wins.
4. If both players have the same aura total, the player who left first wins.

## 10. Strategy

Players must balance several competing considerations:

- **Treasure:** can provide aura, but the opponent may benefit from the same position.
- **Traps:** can cost aura, but may also affect the opponent.
- **Empty squares:** provide no aura, but preserve uncertainty about the hidden grid.
- **Movement:** exploring can reveal information, but repeated visits may be blocked by cooldowns.
- **Exit scans:** can help narrow down the exit's location, but consume a turn and cannot be used consecutively.
- **Timing:** leaving early may protect a lead, while exploring longer may reveal more opportunities.

Players can choose whether to disclose their aura changes, creating another layer of deduction and bluffing.

## 11. Optional Built-in Mod: Shields

Shields are an optional built-in mod. They are not enabled in the base game unless the players select the Shields mod when configuring the match.

The mod adds a Shield tile and a stackable shield status. It demonstrates how optional content can introduce new tiles, player statuses, and automatic effects without requiring Shield-specific logic in the core engine.

### 11.1 Shield tile

Each Shield tile encountered during resolution grants one shield status to the moving player.

Shields are stackable. A player can hold multiple shields.

### 11.2 Passive protection

Shields are passive. Players cannot choose when to activate them.

When a shield can block a trap during tile resolution, it does so automatically and is consumed. Each shield can block one trap. Shields gained during a tile resolution are available to block traps in that same resolution. If both grids contain a Trap, each trap is resolved separately and requires its own shield to block. Shields gained in the current resolution are consumed before older shields.

### 11.3 Shield duration

A shield lasts until the player's next movement and that destination's tile resolution. A shield may be used during the resolution in which it is obtained and remains available afterward until the next movement. At the end of a movement resolution, unused shields from before that movement expire; shields gained during that resolution remain until the player's following movement.

### 11.4 Interaction with aura

The Shields mod applies tile effects in this order: grant shields from both grids, use available shields to block traps (newest shields first), then apply aura loss from unblocked traps. A shield and trap on the same position therefore resolve in one step, with the newly granted shield able to block that trap.

### 11.5 Mod configuration

Players may enable or disable Shields when creating a match. When the mod is disabled, Shield tiles and shield effects are unavailable, and the base game remains fully playable.

The core engine should treat Shields as mod-provided content rather than a special built-in tile type.

---

## Implementation Notes

These notes identify base-game rules that should be confirmed or made explicit before they are relied upon for implementation:

- **Starting conditions:** specify the starting position of each player and whether initial aura is zero.
- **Exit attempts:** clarify precisely how a player enters or identifies the exit square when making an exit announcement.

The game engine should not silently decide these questions. Keep uncertain behavior isolated until the rules are confirmed.

## Existing Project and Fresh Start

There is already code in this repository from previous attempts. The existing implementation is written in JavaScript, but I want to start fresh rather than continue building on its architecture.

### Before making changes
1. Inspect the entire project structure and identify the existing source code, dependencies, configuration, assets, tests, and entry points.
2. Read `ruleset` and this `plan.md` before making implementation decisions.
3. Identify which existing files are useful and which belong to the old implementation.
4. Recommend a clean project structure and explain how the new implementation will fit into it.
5. Report your findings before making destructive changes.

### Fresh implementation
- Build a new implementation around the architecture and requirements described in this plan.
- Prefer TypeScript for the new game engine and website, unless repository constraints make another choice more appropriate.
- Do not automatically port the old JavaScript implementation to TypeScript. Reimplement the functionality cleanly using the new architecture.
- Do not preserve old architectural decisions merely because they already exist in the code.
- Reuse assets, configuration, dependencies, or other resources when they are genuinely useful.
- Preserve `ruleset` and `plan.md`. Do not rename, overwrite, or delete these documents without permission.
- Avoid deleting old source files until the new implementation works and any potentially useful content has been accounted for.
- Keep the repository runnable and build the new implementation in small, testable phases.

### First task
Inspect the repository and report:
- What the current project contains.
- Which parts can be reused.
- Which parts should be replaced.
- The proposed new architecture and directory structure.
- Any setup or migration issues.

Do not begin implementing the entire project immediately. Wait for approval of the proposed approach before making major structural or destructive changes.