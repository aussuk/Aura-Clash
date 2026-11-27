# Aura Clash Website: Project Instructions

## Project overview

Build a website for **Aura Clash**, a two-player tactical game in which players secretly create grids, explore them, gain or lose aura, and try to find their exits before their opponent.

The website should support:
- **Pass-and-play:** two players share one device and take turns.
- **Online multiplayer:** two players can play from separate devices.
- **Extensible mods:** players can enable optional rules and content, including mods that substantially change how the game works.
- **A usable interface:** players can create or join games, configure a match, play turns, and understand the current game state.
- **Future expansion:** the architecture should make new mechanics possible without requiring modifications to the core engine for every new mod.

The formal base-game rules are in `Ruleset.md`. Treat that file as the source of truth for the rules. If the implementation and Ruleset disagree, identify the discrepancy instead of silently inventing a rule.

## 1. Start by inspecting the repository

Before changing files:
1. Inspect the existing repository, its structure, dependencies, framework, and current implementation.
2. Identify what already works, what is missing, and which decisions have already been made.
3. Check the existing scripts and explain how the project is run and tested.
4. Propose an architecture that fits the existing project. Avoid replacing working code or introducing unnecessary dependencies.
5. Report your findings and propose a short, ordered implementation plan.

**Do not immediately implement the entire project.** Work in small, testable phases. After each phase, run the available checks, explain what changed, and identify the next step. Ask before making a major architectural change that has not been agreed upon.

## 2. Recommended technology

Prefer TypeScript for the game engine and website unless the existing project has a compelling reason to use something else.

Use clear types, small modules, explicit interfaces, and documentation. Avoid unnecessary abstractions, but design the core engine around extensibility rather than assumptions about the current game.

Choose frontend, backend, storage, and networking technologies after inspecting the repository. Explain important trade-offs before introducing substantial new infrastructure.

## 3. Architecture

Separate the project into clearly defined responsibilities.

### A. Core game engine

The engine should manage generic game mechanics, such as:
- Players, turns, actions, and turn progression.
- Board or world representation and player positions.
- Movement validation and cooldowns.
- Game state and state transitions.
- Action validation and rejection of illegal actions.
- Generic tile registration and tile-resolution flow.
- Aura totals and generic scoring changes.
- Game completion and winner determination.
- Generic player statuses or effects when supported by the modding API.
- Events and extension points that mods can use.

The core engine must not be tightly coupled to the current base-game tiles or to any individual mod.

For example, the engine should not contain special cases such as `if (tile === "shield")`. A Shield mod should register its own tile and behavior through the public modding API.

Do not assume that every game must use the same grid dimensions, scoring rules, movement rules, or victory conditions. Provide sensible base-game behavior without making those rules unavoidable engine limitations.

### B. Modding API

Design a documented, typed API that gives mods useful access to game functionality without requiring them to modify the engine's source code.

The API should provide appropriate mechanisms for:
- Registering tiles and other game content.
- Defining or extending actions and their validation.
- Reacting to game events, including turn changes, movement, and tile resolution.
- Applying scoring changes and other state effects.
- Adding player statuses and temporary or persistent effects.
- Defining turn rules, movement rules, and victory conditions.
- Adding UI elements or indicators where appropriate.
- Storing and validating mod-specific configuration.
- Declaring dependencies and compatibility requirements.
- Handling errors without leaving the game in a corrupted state.

These are design goals, not a requirement to implement every possible feature immediately. Start with the smallest coherent API that supports the base game and the first example mod. Extend it as real requirements appear.

Use typed interfaces and clear documentation so a mod author can discover what is available and understand how to use it.

### C. Mod loader and registry

Create a system that can discover, register, configure, enable, and disable supported mods.

It should:
- Keep mod metadata separate from mod behavior.
- Check dependencies and incompatible versions.
- Prevent duplicate registrations and report invalid mods clearly.
- Define deterministic behavior when multiple mods interact.
- Provide a clear lifecycle for initialization, game setup, turns, and cleanup.
- Allow a match to record which mods and versions it uses.

Start with trusted, built-in TypeScript mods. Do not execute arbitrary uploaded JavaScript or TypeScript directly in the browser or server. A future community-mod system will need an explicit security model and an appropriate sandbox or other isolation strategy.

A visual mod editor is not required. The priority is a capable API, useful helpers, documentation, and a working loading system.

### D. Base game

Implement the rules in `Ruleset.md` as the default game mode.

The base game has three tile types:
- Treasure
- Trap
- Empty

Keep optional mechanics out of the base engine when they can be implemented through the modding API.

### E. Example mod: Shields

Implement Shields as an **optional built-in mod**, not as a hardcoded base-game feature.

Use it as the first proof of concept for the modding system. It should demonstrate how a mod can:
- Register an additional tile type.
- Track stackable player statuses.
- Apply automatic effects during tile resolution.
- Interact with trap and aura resolution.
- Display shield information in the interface.
- Be enabled or disabled when configuring a match.

The core engine must not contain Shield-specific behavior. Enabling or disabling the mod should determine whether its tile and mechanics are available in that match.

Follow the Shield rules documented in `Ruleset.md`. If the resolution order or another rule is ambiguous, identify the issue and ask before making a consequential assumption.

## 4. Website and gameplay

The interface should eventually support:
- Creating a match and selecting its settings.
- Selecting the board dimensions supported by the chosen game mode.
- Choosing enabled mods.
- Secretly preparing each player's grid and exit.
- Passing the device safely between players without unnecessarily revealing hidden information.
- Creating and joining online matches.
- Showing the current player, legal actions, position, aura information, cooldowns, and relevant statuses.
- Performing movement and exit scans.
- Showing clear feedback for illegal actions.
- Revealing final scores and grids when the game ends.

Design the UI around the current game state rather than embedding game rules directly in UI components. The interface should call the engine to request actions and display the resulting state.

For pass-and-play, consider how hidden information is concealed while one player prepares their grid or when the device changes hands.

For online games, never trust a client to decide whether its own move is legal or what hidden information belongs to the opponent. The authoritative game logic must validate actions and control access to private information.

## 5. Online multiplayer

Treat online multiplayer as a separate development phase after the local game and engine are reliable.

Plan for:
- Match creation and joining.
- Server-authoritative validation of actions.
- Synchronization of game state.
- Reconnection and recovery from temporary disconnects.
- Protection of secret grids, exits, and other private information.
- Consistent mod versions and match configuration on both sides.
- Clear handling of invalid actions and unexpected errors.

Do not expose hidden grid contents through client responses, logs, or public state objects before the rules allow them to be revealed.

## 6. Suggested implementation phases

Complete these phases incrementally. Reorder them if repository inspection shows a better path, but explain why.

### Phase 1: Repository assessment
Inspect the existing project, identify the current state, and propose the architecture and immediate next steps. Do not make broad changes yet.

### Phase 2: Minimal playable local game
Implement the core rules, game state, grid setup, movement, scoring, cooldowns, exit scans, and victory conditions. Add tests for important rules and edge cases. Make a complete local game playable before adding networking.

### Phase 3: Modding foundation
Introduce the smallest useful modding API, registration mechanism, event lifecycle, and typed interfaces. Keep the base game working without any optional mods enabled.

### Phase 4: Shields example mod
Implement Shields through the public API. Test that the mod can be enabled and disabled and that the engine contains no Shield-specific conditionals.

### Phase 5: Game interface and polish
Complete the match setup, private grid preparation, gameplay controls, status indicators, and end-of-game reveal. Improve usability and accessibility.

### Phase 6: Online multiplayer
Add authoritative server-side validation, private-state handling, synchronization, reconnection, and online match flow.

### Phase 7: Mod management and hardening
Improve mod metadata, compatibility checks, errors, documentation, test coverage, and security. Add support for community-created mods only with an appropriate trust and isolation model.

## 7. Engineering requirements

- Keep game rules out of presentation components.
- Keep the engine independent of any particular UI framework.
- Prefer explicit types and small, understandable modules.
- Test legal and illegal actions, turn transitions, cooldown expiration, scoring, and game completion.
- Add tests for interactions between mods, including conflicts and invalid registrations.
- Make random behavior deterministic or reproducible when needed for online synchronization and debugging.
- Keep hidden information private until it is legitimately revealed.
- Document the public modding API with examples.
- Avoid building a complicated generic framework before a real requirement justifies it.
- Do not implement a visual mod editor.
- Do not implement a procedural or infinite-world mod as part of the initial project. The architecture should remain flexible enough to explore unusual game modes in the future.

## Backend and Online Multiplayer

Use **Firebase** as the preferred backend infrastructure for online multiplayer, unless repository inspection reveals a compelling reason to choose another solution.

The intended Firebase services are:

- **Firebase Authentication:** handle player authentication and identity.
- **Cloud Firestore:** store match information, player states, and synchronize online games between players.
- **Cloud Functions for Firebase:** implement trusted server-side operations, including validating actions, processing turns, resolving game rules, and protecting private information.
- **Firebase Hosting:** optionally host the website.

### Backend requirements

- The server must be authoritative: clients must never be trusted to validate their own moves or modify game state directly.
- Each player must only be able to access information they are allowed to see.
- Secret grids, exits, and other hidden information must never be exposed to the opponent before the appropriate reveal.
- Players must be able to reconnect to an ongoing match.
- Match state must remain consistent between both players.
- Both players must use compatible versions of the game and enabled mods.
- Server-side validation must account for the selected mods and their rules.

### Implementation approach

Do not implement Firebase immediately.

First build and test the local game engine, then establish the modding API. Once the local game works reliably, integrate Firebase for online multiplayer.

Keep the game engine independent of Firebase. Backend-specific functionality should live in a separate infrastructure layer so that the engine can be tested locally and potentially used with another backend in the future.

Before integration, propose the Firebase data structure, security rules, Cloud Functions, and synchronization strategy. Pay particular attention to protecting hidden game information.

## 8. Working with me

Work collaboratively and incrementally.

At the start of each phase, briefly state the intended changes and relevant files. After implementation, summarize what changed, which tests were run, their results, and any remaining issues.

Do not silently invent game rules. If a rule in `Ruleset.md` is genuinely ambiguous, ask a focused question or clearly isolate the assumption before implementing it.

Prioritize a reliable, playable game and a genuinely useful modding API over rushing to add every feature at once.

**First task:** inspect the repository and report your findings and recommended plan. Do not begin implementing all phases in one go.