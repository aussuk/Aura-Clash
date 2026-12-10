export default {
    setup(api) {
        api.registerTile({
            type: "pawn",
            aura: 0,
            display: {
                symbol: "♙",
                textColor: "#ffffff",
                backgroundColor: "#d86a3f",
            },
            description: "Moves forward one square. If on one of the borders, can move like a queen.",
        });
        api.registerTile({
            type: "knight",
            aura: 0,
            display: {
                symbol: "♘",
                textColor: "#ffffff",
                backgroundColor: "#d86a3f",
            },
            description: "Moves in an L-shape: two squares in one direction and one square perpendicular to that direction. Can jump over opponents.",
        });
        api.registerTile({
            type: "bishop",
            aura: 0,
            display: {
                symbol: "♗",
                textColor: "#ffffff",
                backgroundColor: "#d86a3f",
            },
            description: "Moves diagonally any number of squares.",
        });
        api.registerTile({
            type: "rook",
            aura: 0,
            display: {
                symbol: "♖",
                textColor: "#ffffff",
                backgroundColor: "#d86a3f",
            },
            description: "Moves horizontally or vertically any number of squares.",
        });

        function rejected(message) {
        return { valid: false, message };
        }

        function crossesOpponent(from, to, opponent) {
        if (!opponent) return false;

        const rowStep = Math.sign(to.row - from.row);
        const colStep = Math.sign(to.col - from.col);
        let row = from.row + rowStep;
        let col = from.col + colStep;

        // Check only squares between the start and destination.
        while (row !== to.row || col !== to.col) {
            if (row === opponent.row && col === opponent.col) return true;
            row += rowStep;
            col += colStep;
        }
        return false;
        }

        api.onMovementValidation(({ state, player, from, to }) => {
            const opponentId = player === 1 ? 2 : 1;
            const opponent = state.players[opponentId].position;
            const rows = Math.abs(to.row - from.row);
            const cols = Math.abs(to.col - from.col);
            const sameSquare = rows === 0 && cols === 0;
            const pieces = [
                state.players[player].grid[from.row][from.col].type,
                state.players[opponentId].grid[from.row][from.col].type,
            ];
            const chessPieces = pieces.filter(piece =>
                piece === "pawn" ||
                piece === "knight" ||
                piece === "bishop" ||
                piece === "rook"
            );

            if (chessPieces.length === 0) return undefined;

            const validForPiece = piece => {
                if (piece === "knight") return rows * cols === 2;
                if (piece === "rook") {
                    return !sameSquare &&
                        (rows === 0 || cols === 0) &&
                        !crossesOpponent(from, to, opponent);
                }
                if (piece === "bishop") {
                    return !sameSquare &&
                        rows === cols &&
                        !crossesOpponent(from, to, opponent);
                }
                if (piece === "pawn") {
                    const promotionRow = player === 1 ? state.config.rows - 1 : 0;
                    if (from.row === promotionRow) {
                        const queenMove =
                            !sameSquare && (rows === 0 || cols === 0 || rows === cols);
                        return queenMove && !crossesOpponent(from, to, opponent);
                    }
                    const direction = player === 1 ? 1 : -1;
                    const forward = to.row - from.row;
                    return forward === direction && cols === 0;
                }

                return false;
            }

            return chessPieces.some(validForPiece)
                ? { valid: true }
                : rejected("Move using the movement rules of either tile.");
        });
    },
};