export default {
  setup(api) {
    api.registerSetupConstraint({
      kind: "tile-count",
      id: "eclipse-set.exact-eclipse",
      name: "Eclipse Set",
      scope: "player",
      tileType: "eclipse",
      exact: 1,
    });

    api.registerTile({
      type: "shadow",
      aura: 0,
      display: {
        symbol: "🌒",
        backgroundColor: "#111827",
        textColor: "#cbd5e1",
      },
      description: "When stepped on, grants Echoed."
    });
    api.registerTile({
      type: "halo",
      aura: 0,
      display: {
        symbol: "🌕",
        backgroundColor: "#f59e0b",
        textColor: "#fff7ed",
      },
      description: "When stepped on, grants Illumination."
    });
    api.registerTile({
      type: "umbra",
      aura: 0,
      display: {
        symbol: "🌘",
        backgroundColor: "#4c1d95",
        textColor: "#ede9fe",
      },
      description: "When stepped on, grants Umbral reveal."
    });
    api.registerTile({
      type: "eclipse",
      aura: 0,
      display: {
        symbol: "",
        // symbol: "🌑",
        // backgroundColor: "#312e81",
        // textColor: "#eef2ff",
        // image: "assets/eclipse.jpg",
        image: "https://img.contacto.lu/public/luxemburgo/khudmb-a-lua-de-sangue-e-vista-durante-o-eclipse-lunar-total-na-cidade-do-panama-panama/alternates/ONE_ONE_256/A%20Lua%20de%20sangue%20%C3%A9%20vista%20durante%20o%20eclipse%20lunar%20total%20na%20Cidade%20do%20Panam%C3%A1%20Panam%C3%A1.png"
      },
      description: "If both Eclipse tiles are on the same square, reveal current aura of both players."
    });

    api.registerStatus({
      id: "illuminated",
      name: "Illuminated",
      symbol: "✨",
      visible: true,
      style: { backgroundColor: "#fff48e", color: "#000000" },
      description: "Protects from trap aura loss for this turn and your next turn. You can gain at most 1 aura during illumination.",
      presentation: { kind: "count" },
    });
    api.registerStatus({
      id: "halo_aura_used",
      name: "Halo aura used",
      symbol: "1",
      visible: false,
      description: "Internal Halo aura gain count.",
      presentation: { kind: "count" },
    });
    api.registerStatus({
      id: "darkened",
      name: "Umbral reveal",
      symbol: "🌑",
      style: { backgroundColor: "#000333", color: "#ffffff" },
      description: "Your next move reveals your tile at its destination to your opponent.",
      presentation: { kind: "symbols", maxSymbols: 1 },
    });
    api.registerStatus({
      id: "echoed",
      name: "Echoed",
      symbol: "🔁",
      style: { backgroundColor: "#200096", color: "#ffffff" },
      description: "At the start of your next turn, the aura change recorded when you entered Shadow repeats.",
      presentation: { kind: "count" },
    });

    api.onTileResolution(({ tiles, statuses }) => {
      const activating = tiles.includes("halo") && (statuses.illuminated || 0) <= 0;
      const illuminated = activating ? 2 : (statuses.illuminated || 0);
      if (illuminated <= 0) return;

      const treasureCount = tiles.filter(tile => tile === "treasure").length;
      const used = activating ? 0 : (statuses.halo_aura_used || 0);
      const gain = Math.min(treasureCount, Math.max(0, 1 - used));
      const statusDeltas = {};
      if (activating) statusDeltas.illuminated = illuminated;
      if (gain > 0) statusDeltas.halo_aura_used = gain;
      return {
        auraOverride: gain,
        statusDeltas,
      };
    }, { priority: 300 });

    api.onStateTransaction(({ event, player, action, state, announcements, auraChange }) => {
      const match = state;
      if (!match.modData.eclipse) {
        match.modData.eclipse = {
          shadowPending: { "1": [], "2": [] },
          eclipseAnnouncementShown: false,
        };
      }
      const eclipseData = match.modData.eclipse;
      if (typeof eclipseData.eclipseAnnouncementShown !== "boolean") {
        eclipseData.eclipseAnnouncementShown = false;
      }

      if (event === "turn-start") {
        if (eclipseData.eclipseAnnouncementTurn !== undefined &&
            match.turnNumber >= eclipseData.eclipseAnnouncementTurn + 2) {
          match.publicAnnouncements = match.publicAnnouncements.filter(announcement =>
            announcement.text !== eclipseData.eclipseAnnouncementText ||
            announcement.turn !== eclipseData.eclipseAnnouncementTurn
          );
          delete eclipseData.eclipseAnnouncementTurn;
          delete eclipseData.eclipseAnnouncementText;
        }

        const pending = eclipseData.shadowPending[player];
        const due = pending.filter(effect =>
          effect.dueTurn <= match.players[player].turnCount
        );
        for (const effect of due) {
          match.players[player].aura += effect.amount;
        }
        const remaining = pending.filter(effect =>
          effect.dueTurn > match.players[player].turnCount
        );
        eclipseData.shadowPending[player] = remaining;
        if (remaining.length > 0) {
          match.players[player].statuses.echoed = remaining.length;
        } else {
          delete match.players[player].statuses.echoed;
        }
      }

      if (event === "turn-end") {
        const statuses = match.players[player].statuses;
        const illuminated = statuses.illuminated || 0;
        if (illuminated <= 1) {
          delete statuses.illuminated;
          delete statuses.halo_aura_used;
        } else {
          statuses.illuminated = illuminated - 1;
        }
      }

      if (event !== "movement") return;
      const move = action;
      if (move.type !== "move" && move.type !== "choose-start") return;
      const position = move.to || move.position;
      if (!position) return;

      const opponent = player === 1 ? 2 : 1;
      const ownTile = match.players[player].grid[position.row]?.[position.col]?.type;
      const opponentTile = match.players[opponent].grid[position.row]?.[position.col]?.type;
      const tiles = [ownTile, opponentTile].filter(Boolean);
      const revealOwnTile =
        move.type === "move" &&
        (match.players[player].statuses.darkened || 0) > 0;

      if (revealOwnTile && ownTile) {
        match.players[opponent].revealed[`${position.row}:${position.col}`] = ownTile;
      }

      if (tiles.includes("umbra")) {
        match.players[player].statuses.darkened = 1;
      } else {
        delete match.players[player].statuses.darkened;
      }

      if (tiles.includes("shadow") &&
          typeof auraChange === "number" &&
          auraChange !== 0) {
        eclipseData.shadowPending[player].push({
          amount: auraChange,
          dueTurn: match.players[player].turnCount + 1,
        });
        match.players[player].statuses.echoed =
          eclipseData.shadowPending[player].length;
      }

      if (ownTile === "eclipse" &&
          opponentTile === "eclipse" &&
          !eclipseData.eclipseAnnouncementShown) {
        const announcement =
          `Eclipse: Player 1 has currently ${match.players[1].aura} aura; Player 2 has currently ${match.players[2].aura} aura.`;
        announcements(announcement);
        eclipseData.eclipseAnnouncementShown = true;
        eclipseData.eclipseAnnouncementTurn = match.turnNumber;
        eclipseData.eclipseAnnouncementText = announcement;
      }
    });
  },
};