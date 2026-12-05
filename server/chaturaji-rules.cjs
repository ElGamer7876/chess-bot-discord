// Chess.com-style Chaturaji uses an 8×8 board and four independent armies.
// Coordinates are zero-based, with Red moving towards increasing ranks.
const directions = [[0, 1], [1, 0], [0, -1], [-1, 0]];
const orthogonal = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const diagonal = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const knight = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const values = { p: 1, n: 3, k: 3, b: 5, r: 5 };

function newPosition() {
    const board = Array(64).fill(null);
    for (let color = 0; color < 4; color++) {
        for (let file = 0; file < 4; file++) {
            for (let rank = 0; rank < 2; rank++) {
                const [x, y] = [[file, rank], [rank, 7 - file], [7 - file, 7 - rank], [7 - rank, file]][color];
                board[y * 8 + x] = { color, role: rank ? 'p' : 'rnbk'[file] };
            }
        }
    }
    return { board, turn: 0, eliminated: [], points: [0, 0, 0, 0], halfmoves: 0 };
}

function squareName(index) {
    return 'abcdefgh'[index % 8] + (Math.floor(index / 8) + 1);
}

function parseSquare(square) {
    return typeof square === 'string' && /^[a-h][1-8]$/.test(square) ?
        (Number(square[1]) - 1) * 8 + 'abcdefgh'.indexOf(square[0]) : -1;
}

function destination(from, dx, dy) {
    const x = from % 8 + dx;
    const y = Math.floor(from / 8) + dy;
    return x >= 0 && x < 8 && y >= 0 && y < 8 ? y * 8 + x : -1;
}

function* moves(position, from, attacks = false) {
    const piece = position.board[from];
    if (!piece || piece.dead || (!attacks && piece.color !== position.turn)) return;
    const { color, role } = piece;
    if (role === 'p') {
        const [dx, dy] = directions[color];
        for (const side of [-1, 1]) {
            const to = destination(from, dx + dy * side, dy + dx * side);
            const target = position.board[to];
            if (to >= 0 && (attacks || target && target.color !== color)) yield { from, to };
        }
        const to = destination(from, dx, dy);
        if (!attacks && to >= 0 && !position.board[to]) yield { from, to };
        return;
    }
    const vectors = role === 'n' ? knight : role === 'r' ? orthogonal : role === 'b' ? diagonal : [...orthogonal, ...diagonal];
    for (const [dx, dy] of vectors) {
        for (let to = destination(from, dx, dy); to >= 0; to = destination(to, dx, dy)) {
            const target = position.board[to];
            if (attacks || !target || target.color !== color) yield { from, to };
            if (target || (role !== 'b' && role !== 'r')) break;
        }
    }
}

function legalMoves(position, from) {
    if (from !== undefined) return [...moves(position, from)];
    return position.board.flatMap((_, index) => [...moves(position, index)]);
}

function attackedKings(position, color) {
    const threatened = new Set();
    for (const [from, piece] of position.board.entries()) {
        if (!piece || piece.dead || piece.color !== color) continue;
        for (const { to } of moves(position, from, true)) {
            const target = position.board[to];
            if (target?.role === 'k' && target.color !== color && !target.dead) threatened.add(target.color);
        }
    }
    return threatened.size;
}

function attacksOnKing(position, targetColor) {
    const king = position.board.findIndex(piece => piece?.color === targetColor && piece.role === 'k' && !piece.dead);
    const threats = new Set();
    if (king < 0) return threats;
    for (const [from, piece] of position.board.entries()) {
        if (!piece || piece.dead || piece.color === targetColor) continue;
        if ([...moves(position, from, true)].some(move => move.to === king)) threats.add(piece.color + ':' + from);
    }
    return threats;
}

function finishWithSurvivor(position) {
    const survivor = [0, 1, 2, 3].find(seat => !position.eliminated.includes(seat));
    const points = [...position.points];
    if (survivor !== undefined) points[survivor] += 3 * position.board.filter(piece => piece?.dead && piece.role === 'k').length;
    return { ...position, points, finished: true };
}

function advance(position, color) {
    if (position.eliminated.length >= 3) return finishWithSurvivor(position);
    for (let step = 1; step <= 4; step++) {
        const seat = (color + step) % 4;
        if (position.eliminated.includes(seat)) continue;
        const candidate = { ...position, turn: seat };
        if (legalMoves(candidate).length) return candidate;
    }
    return { ...position, finished: true };
}

function forfeit(position, color) {
    if (position.eliminated.includes(color)) throw new Error('This player is already eliminated.');
    const board = position.board.map(piece => piece?.color === color ? { ...piece, dead: true } : piece);
    const next = { ...position, board, eliminated: [...position.eliminated, color], halfmoves: 0, irreversible: true, bonus: 0 };
    return color === position.turn || next.eliminated.length >= 3 ? advance(next, color) : next;
}

function applyMove(position, requested) {
    const move = legalMoves(position, requested.from).find(candidate => candidate.to === requested.to);
    if (!move) throw new Error('Illegal Chaturaji move.');
    const board = position.board.map(piece => piece && { ...piece });
    const piece = board[move.from];
    const captured = board[move.to];
    const movingPawn = piece.role === 'p';
    const previousThreats = [0, 1, 2, 3].map(color => attacksOnKing(position, color));
    const eliminated = [...position.eliminated];
    const points = [...position.points];
    if (captured) {
        if (!captured.dead || captured.role === 'k') points[piece.color] += values[captured.role];
        if (captured.role === 'k' && !captured.dead) {
            eliminated.push(captured.color);
            for (const other of board) if (other?.color === captured.color) other.dead = true;
        }
    }
    board[move.from] = null;
    const [dx, dy] = directions[piece.color];
    if (piece.role === 'p' && destination(move.to, dx, dy) < 0) piece.role = 'r';
    board[move.to] = piece;
    const next = { ...position, board, eliminated, points, halfmoves: captured || movingPawn ? 0 : (position.halfmoves || 0) + 1,
        irreversible: !!captured || movingPawn, bonus: 0 };
    const checks = [0, 1, 2, 3].filter(color => color !== piece.color && !eliminated.includes(color)).filter(color =>
        [...attacksOnKing(next, color)].some(attack => !previousThreats[color].has(attack))).length;
    if (checks >= 2) points[piece.color] += next.bonus = checks === 2 ? 1 : 5;
    return advance(next, piece.color);
}

module.exports = { newPosition, squareName, parseSquare, destination, legalMoves, attackedKings, applyMove, forfeit };

