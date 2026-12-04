const size = 14;
const files = 'abcdefghijklmn';
const colors = ['red', 'blue', 'yellow', 'green'];
const backRank = 'rnbqkbnr';
const orthogonal = [[0, 1], [1, 0], [0, -1], [-1, 0]];
const diagonal = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
const adjacent = [...orthogonal, ...diagonal];
const knight = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const promotions = ['q', 'r', 'b', 'n'];

function square(x, y) {
    if (x < 0 || x >= size || y < 0 || y >= size) return -1;
    if ((x < 3 || x > 10) && (y < 3 || y > 10)) return -1;
    return y * size + x;
}

function step(from, dx, dy) {
    return square(from % size + dx, Math.floor(from / size) + dy);
}

function homeSquare(color, file, rank = 0) {
    const x = file + 3;
    const edge = size - 1;
    return [square(x, rank), square(rank, edge - x), square(edge - x, edge - rank), square(edge - rank, x)][color];
}

function playerRank(color, index) {
    const x = index % size;
    const y = Math.floor(index / size);
    return [y, x, size - 1 - y, size - 1 - x][color];
}

const ally = (position, a, b) => a === b || (position.mode !== 'ffa' && a % 2 === b % 2);
const squareName = index => files[index % size] + (Math.floor(index / size) + 1);
function parseSquare(value) {
    if (typeof value !== 'string' || !/^[a-n](?:[1-9]|1[0-4])$/.test(value)) return -1;
    return square(files.indexOf(value[0]), Number(value.slice(1)) - 1);
}

function newPosition(mode = 'teams') {
    const board = Array(size * size).fill(null);
    for (const [color] of colors.entries()) {
        for (const [file, role] of [...backRank].entries()) {
            board[homeSquare(color, file)] = { color, role };
            board[homeSquare(color, file, 1)] = { color, role: 'p' };
        }
    }
    return { board, turn: 0, castles: [3, 3, 3, 3], enPassant: [], halfmoves: 0,
        ...(mode === 'ffa' && { mode, eliminated: [], resigned: [] }) };
}

function* pieceMoves(position, from, attacks = false) {
    const { board } = position;
    const piece = board[from];
    const { color, role } = piece;
    if (role === 'p') {
        const [dx, dy] = orthogonal[color];
        for (const side of [-1, 1]) {
            const to = step(from, dx + dy * side, dy + dx * side);
            if (to < 0) continue;
            const target = board[to];
            if (attacks || target && !ally(position, color, target.color) && (target.role !== 'k' || target.dead)) yield { from, to };
            if (attacks || target) continue;
            const passant = position.enPassant.find(item => item.to === to &&
                board[item.pawn]?.role === 'p' && board[item.pawn].color === item.color && !ally(position, color, item.color));
            if (passant) yield { from, to, capture: passant.pawn };
        }
        if (attacks) return;
        const to = step(from, dx, dy);
        if (to < 0 || board[to]) return;
        yield { from, to };
        const twice = step(to, dx, dy);
        if (playerRank(color, from) === 1 && twice >= 0 && !board[twice]) yield { from, to: twice, passed: to };
        return;
    }
    const directions = role === 'n' ? knight : role === 'r' ? orthogonal : role === 'b' ? diagonal : adjacent;
    const sliding = ['b', 'r', 'q'].includes(role);
    for (const [dx, dy] of directions) {
        for (let to = step(from, dx, dy); to >= 0; to = step(to, dx, dy)) {
            const target = board[to];
            if (attacks || !target || !ally(position, color, target.color) && (target.role !== 'k' || target.dead)) yield { from, to };
            if (target || !sliding) break;
        }
    }
}

function checkingPieces(position, color) {
    const king = position.board.findIndex(piece => piece?.color === color && piece.role === 'k');
    const attackers = [];
    if (king < 0) return attackers;
    for (const [from, piece] of position.board.entries()) {
        if (!piece || piece.dead || ally(position, color, piece.color)) continue;
        for (const move of pieceMoves(position, from, true)) {
            if (move.to === king) {
                attackers.push(piece);
                break;
            }
        }
    }
    return attackers;
}

const inCheck = (position, color) => checkingPieces(position, color).length > 0;

function nextTurn(position, color) {
    for (let distance = 1; distance <= colors.length; distance++) {
        const next = (color + distance) % colors.length;
        if (!position.eliminated?.includes(next)) return next;
    }
    return color;
}

function retireArmy(position, color, keepKing) {
    const board = position.board.map(piece => piece?.color === color && !(keepKing && piece.role === 'k') ?
        { ...piece, dead: true } : piece);
    const castles = position.castles.slice();
    castles[color] = 0;
    return {
        ...position, board, castles,
        enPassant: position.enPassant.filter(item => item.color !== color),
        resigned: keepKing ? [...position.resigned, color] : position.resigned,
        eliminated: keepKing ? position.eliminated : [...position.eliminated, color],
    };
}

function* castleMoves(position, from) {
    const { board, turn: color } = position;
    if (from !== homeSquare(color, 4) || !position.castles[color] || inCheck(position, color)) return;
    for (const [flag, rookFile, transit, end, emptyFiles] of [[1, 0, 3, 2, [1, 2, 3]], [2, 7, 5, 6, [5, 6]]]) {
        const rook = homeSquare(color, rookFile);
        const rookTo = homeSquare(color, transit);
        if (!(position.castles[color] & flag) || board[rook]?.color !== color || board[rook].role !== 'r') continue;
        if (emptyFiles.some(file => board[homeSquare(color, file)])) continue;
        const transitBoard = board.slice();
        transitBoard[rookTo] = transitBoard[from];
        transitBoard[from] = null;
        if (!inCheck({ ...position, board: transitBoard }, color)) yield { from, to: homeSquare(color, end), rook, rookTo };
    }
}

function applyMove(position, move) {
    const board = position.board.slice();
    const { from, to, capture = to, promotion, rook, rookTo, passed } = move;
    const piece = board[from];
    const target = board[capture];
    const { color, role } = piece;
    const turn = nextTurn(position, color);
    const castles = position.castles.slice();
    if (role === 'k') castles[color] = 0;
    for (const [index] of colors.entries()) {
        if (from === homeSquare(index, 0) || capture === homeSquare(index, 0)) castles[index] &= ~1;
        if (from === homeSquare(index, 7) || capture === homeSquare(index, 7)) castles[index] &= ~2;
    }
    board[capture] = board[from] = null;
    board[to] = promotion ? { color, role: promotion, ...(position.mode === 'ffa' && { promoted: true }) } : piece;
    if (rook !== undefined) {
        board[rookTo] = board[rook];
        board[rook] = null;
    }
    const enPassant = position.enPassant.filter(item => item.color !== turn && item.pawn !== from && item.pawn !== capture);
    if (passed !== undefined) enPassant.push({ color, pawn: to, to: passed });
    return { ...position, board, turn, castles, enPassant, halfmoves: target || role === 'p' ? 0 : position.halfmoves + 1 };
}

function* legalMoves(position, onlyFrom) {
    const { board, turn } = position;
    const squares = onlyFrom === undefined ? board.keys() : [onlyFrom];
    for (const from of squares) {
        const piece = board[from];
        if (piece?.color !== turn || piece.dead) continue;
        const moves = [...pieceMoves(position, from)];
        if (piece.role === 'k') moves.push(...castleMoves(position, from));
        for (const move of moves) {
            if (inCheck(applyMove(position, move), turn)) continue;
            if (piece.role === 'p' && playerRank(turn, move.to) === (position.mode === 'ffa' ? 7 : 10)) {
                for (const promotion of promotions) yield { ...move, promotion };
            } else yield move;
        }
    }
}

function repetitionKey(position) {
    const { board, turn, castles, enPassant } = position;
    const retired = position.mode === 'ffa' ? '|' + position.eliminated.join('') + '|' + position.resigned.join('') : '';
    return board.map(piece => piece ? piece.color + piece.role + (piece.dead ? 'x' : piece.promoted ? 'p' : '') : '.').join('') +
        '|' + turn + '|' + castles.join('') + '|' + enPassant.map(item => item.color + ':' + item.to).join(',') + retired;
}

module.exports = { colors, square, squareName, parseSquare, newPosition, inCheck, legalMoves, applyMove, repetitionKey,
    checkingPieces, nextTurn, retireArmy };
