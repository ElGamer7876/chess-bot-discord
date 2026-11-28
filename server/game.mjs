import { Chess, castlingSide, normalizeMove } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { defaultGame, extend, makePgn } from 'chessops/pgn';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import { makeSquare, opposite, parseUci } from 'chessops/util';

const legacyReasons = {
    tiempo: 'timeout', rendición: 'resignation', acuerdo: 'agreement',
    'jaque mate': 'checkmate', ahogado: 'stalemate', 'material insuficiente': 'insufficient material',
    'triple repetición': 'threefold repetition', 'quíntuple repetición': 'fivefold repetition',
    '50 jugadas': 'fifty-move rule', '75 jugadas': 'seventy-five-move rule',
};

class GameError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

function newGame(minutes, increment) {
    const ms = minutes * 60_000;
    return {
        status: 'pending', history: [], whiteMs: ms, blackMs: ms,
        incrementMs: increment * 1000, startedAt: null, result: null,
        reason: null, drawOffer: null,
    };
}

function position(state) {
    const chess = Chess.default();
    const repetitions = new Map();
    let lastMove = null;
    recordPosition(chess, repetitions);
    for (const san of state.history) {
        const move = parseSan(chess, san);
        if (!move) throw new Error('Could not reconstruct a saved move.');
        const castle = castlingSide(chess, move);
        const kingTarget = castle ? (castle === 'h' ? 'g' : 'c') + (chess.turn === 'white' ? '1' : '8') : null;
        lastMove = [makeSquare(move.from), kingTarget || makeSquare(move.to)];
        chess.play(move);
        recordPosition(chess, repetitions);
    }
    return { chess, repetitions, lastMove };
}

function positionKey(chess) {
    return makeFen(chess.toSetup(), { epd: true });
}

function recordPosition(chess, repetitions) {
    const key = positionKey(chess);
    const count = (repetitions.get(key) || 0) + 1;
    repetitions.set(key, count);
    return count;
}

function finish(state, result, reason) {
    Object.assign(state, { status: 'finished', result, reason: legacyReasons[reason] || reason, startedAt: null, drawOffer: null });
}

function clockKey(chess) {
    return chess.turn === 'white' ? 'whiteMs' : 'blackMs';
}

function remaining(state, chess, now) {
    return Math.max(0, state[clockKey(chess)] - Math.max(0, now - state.startedAt));
}

function expire(state, { chess }, now) {
    if (state.status !== 'active' || remaining(state, chess, now) > 0) return;
    state[clockKey(chess)] = 0;
    const draw = chess.hasInsufficientMaterial(opposite(chess.turn));
    finish(state, draw ? '1/2-1/2' : chess.turn === 'white' ? '0-1' : '1-0', 'tiempo');
}

function drawClaim({ chess, repetitions }) {
    if (repetitions.get(positionKey(chess)) >= 3) return 'threefold repetition';
    if (chess.halfmoves >= 100) return 'fifty-move rule';
    return null;
}

function play(game, uid, operation, move, now) {
    const state = game.state;
    const white = game.white_uid === uid;
    if (!white && game.black_uid !== uid) throw new GameError('Only the players in this game can take that action.', 403);
    const current = position(state);
    const { chess, repetitions } = current;
    expire(state, current, now);
    if (['finished', 'cancelled'].includes(state.status)) return;

    if (state.status === 'pending') {
        if (operation === 'accept' && !white) {
            Object.assign(state, { status: 'active', startedAt: now });
            return;
        }
        if (operation === 'cancel' || (operation === 'decline' && !white)) {
            state.status = 'cancelled';
            return;
        }
        throw new GameError('The opponent still needs to accept the challenge.', 409);
    }

    if (operation === 'resign') {
        state[clockKey(chess)] = remaining(state, chess, now);
        finish(state, white ? '0-1' : '1-0', 'rendición');
        return;
    }
    if (operation === 'draw') {
        if (state.drawOffer && state.drawOffer !== uid) {
            state[clockKey(chess)] = remaining(state, chess, now);
            finish(state, '1/2-1/2', 'acuerdo');
        } else {
            state.drawOffer = uid;
        }
        return;
    }
    if (operation === 'claim') {
        if ((chess.turn === 'white') !== white) throw new GameError('You may claim a draw on your turn.', 409);
        const reason = drawClaim(current);
        if (!reason) throw new GameError('This position does not qualify for a draw claim.', 409);
        state[clockKey(chess)] = remaining(state, chess, now);
        finish(state, '1/2-1/2', reason);
        return;
    }
    if (operation !== 'move') throw new GameError('That action is unavailable right now.', 409);
    if ((chess.turn === 'white') !== white) throw new GameError('It is your opponent’s turn.', 409);

    const key = clockKey(chess);
    const left = remaining(state, chess, now);
    const notation = (move || '').replace(/[!?]+$/, '').replace(/^0-0(?:-0)?/, castle => castle.replaceAll('0', 'O'));
    const candidate = parseUci(notation.toLowerCase()) || parseSan(chess, notation);
    if (!candidate || !chess.isLegal(candidate)) throw new GameError('That move is illegal in this position.');
    state.history.push(makeSanAndPlay(chess, normalizeMove(chess, candidate)));
    const repeated = recordPosition(chess, repetitions);
    state[key] = left + state.incrementMs;
    state.startedAt = now;
    if (state.drawOffer !== uid) state.drawOffer = null;
    if (chess.isCheckmate()) finish(state, white ? '1-0' : '0-1', 'jaque mate');
    else if (chess.isStalemate()) finish(state, '1/2-1/2', 'ahogado');
    else if (chess.isInsufficientMaterial()) finish(state, '1/2-1/2', 'material insuficiente');
    else if (repeated >= 5) finish(state, '1/2-1/2', 'quíntuple repetición');
    else if (chess.halfmoves >= 150) finish(state, '1/2-1/2', '75 jugadas');
}

function snapshot(game, now, current = position(game.state)) {
    const state = game.state;
    const { chess } = current;
    const pgn = defaultGame();
    const headers = { White: game.white_name, Black: game.black_name, Result: state.result || '*' };
    for (const [name, value] of Object.entries(headers)) {
        pgn.headers.set(name, value.replace(/[\r\n"\\]/g, ' '));
    }
    extend(pgn.moves, state.history.map(san => ({ san })));
    const activeClock = state.status === 'active' ? clockKey(chess) : null;
    return {
        id: game.id, white: { uid: game.white_uid, name: game.white_name },
        black: { uid: game.black_uid, name: game.black_name },
        status: state.status, result: state.result, reason: legacyReasons[state.reason] || state.reason, drawOffer: state.drawOffer,
        claim: state.status === 'active' ? drawClaim(current) : null,
        history: state.history, fen: makeFen(chess.toSetup()), lastMove: current.lastMove,
        turn: chess.turn === 'white' ? 'w' : 'b', serverTime: now,
        whiteMs: activeClock === 'whiteMs' ? remaining(state, chess, now) : state.whiteMs,
        blackMs: activeClock === 'blackMs' ? remaining(state, chess, now) : state.blackMs,
        pgn: makePgn(pgn),
    };
}

export { GameError, newGame, play, position, expire, snapshot };
