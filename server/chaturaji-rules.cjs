// Chess.com-style Chaturaji uses an 8×8 board and four independent armies.
// Coordinates are zero-based, with Red moving towards increasing ranks.
const directions = [[0, 1], [1, 0], [0, -1], [-1, 0]];
const orthogonal = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const diagonal = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const knight = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const values = { p: 1, n: 3, k: 3, b: 5, r: 5 };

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

function applyMove(position, requested) {
    const move = legalMoves(position, requested.from).find(candidate => candidate.to === requested.to);
    if (!move) throw new Error('Illegal Chaturaji move.');
    const board = position.board.map(piece => piece && { ...piece });
    const piece = board[move.from];
    const captured = board[move.to];
    const eliminated = [...position.eliminated];
    const points = [...position.points];
    if (captured && !captured.dead) {
        points[piece.color] += values[captured.role];
        if (captured.role === 'k') {
            eliminated.push(captured.color);
            for (const other of board) if (other?.color === captured.color) other.dead = true;
        }
    }
    board[move.from] = null;
    const [dx, dy] = directions[piece.color];
    if (piece.role === 'p' && destination(move.to, dx, dy) < 0) piece.role = 'r';
    board[move.to] = piece;
    const next = { ...position, board, eliminated, points };
    const checks = attackedKings(next, piece.color);
    if (checks >= 2) points[piece.color] += checks === 2 ? 1 : 5;
    for (let step = 1; step <= 4; step++) {
        const seat = (piece.color + step) % 4;
        if (!eliminated.includes(seat)) { next.turn = seat; break; }
    }
    return next;
}

module.exports = { destination, legalMoves, attackedKings, applyMove };

