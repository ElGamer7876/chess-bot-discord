import { normalizeMove } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { defaultGame, extend, makePgn } from 'chessops/pgn';
import { makeSquare, opposite } from 'chessops/util';
import { moveSquares, parseVariantMove, pgnVariant, recordVariantMove, variantPosition } from './variant-rules.mjs';
import { playDuckTurn } from './duck-rules.mjs';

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

const presets = {
    bullet: { minutes: 1, increment: 0 },
    '2+1': { minutes: 2, increment: 1 },
    '3+0': { minutes: 3, increment: 0 },
    blitz: { minutes: 3, increment: 2 },
    '5+0': { minutes: 5, increment: 0 },
    '5+3': { minutes: 5, increment: 3 },
    '10+0': { minutes: 10, increment: 0 },
    rapid: { minutes: 10, increment: 5 },
    '15+10': { minutes: 15, increment: 10 },
    '30+0': { minutes: 30, increment: 0 },
    '30+20': { minutes: 30, increment: 20 },
    daily: { days: 1 },
};
const categories = ['bullet', 'blitz', 'rapid', 'classical', 'daily'];
const presetNames = Object.keys(presets);

function timeControl({ preset, minutes, increment, days, untimed }) {
    if (untimed !== undefined && typeof untimed !== 'boolean') throw new GameError('Choose a valid time control.');
    if (untimed) {
        if ([preset, minutes, increment, days].some(value => value !== undefined)) throw new GameError('Choose either an untimed game or a clock.');
        return { untimed: true };
    }
    if (preset !== undefined && !Object.hasOwn(presets, preset)) {
        throw new GameError('Choose a valid time control.');
    }
    if (preset) ({ minutes, increment, days } = presets[preset]);
    if (days !== undefined) {
        if (!Number.isInteger(days) || days < 1 || days > 14) throw new GameError('Choose 1–14 days per move.');
        return { category: 'daily', days, ...(preset ? { preset } : {}) };
    }
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180 ||
        !Number.isInteger(increment) || increment < 0 || increment > 60) {
        throw new GameError('Choose 1–180 minutes and an increment of 0–60 seconds.');
    }
    const estimate = minutes * 60 + 40 * increment;
    const category = estimate < 180 ? 'bullet' : estimate < 480 ? 'blitz' : estimate < 1500 ? 'rapid' : 'classical';
    return { category, minutes, increment, ...(preset ? { preset } : {}) };
}

function newGame(minutes, increment, control = timeControl({ minutes, increment }), rated = false) {
    const ms = control.untimed ? null : control.days ? control.days * 86_400_000 : control.minutes * 60_000;
    return {
        status: 'pending', history: [], whiteMs: ms, blackMs: ms,
        incrementMs: (control.increment || 0) * 1000, startedAt: null, result: null,
        reason: null, drawOffer: null,
        control, rated,
    };
}

function position(state) {
    let chess = variantPosition(state.variant, state.startFen);
    const repetitions = new Map();
    let lastMove = null;
    recordPosition(chess, repetitions);
    for (const san of state.history) {
        if (state.variant === 'duck') {
            const turn = playDuckTurn(chess, san);
            lastMove = moveSquares(chess, turn.move);
            chess = turn.next;
            recordPosition(chess, repetitions);
            continue;
        }
        const move = parseVariantMove(chess, san);
        if (!move) throw new Error('Could not reconstruct a saved move.');
        lastMove = moveSquares(chess, move);
        chess.play(move);
        recordPosition(chess, repetitions);
    }
    return { chess, repetitions, lastMove };
}

function positionKey(chess) {
    return makeFen(chess.toSetup(), { epd: true }) + (chess.rules === 'duck' ? ' ' + (chess.duck ?? '-') : '');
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

function startGame(state, now) {
    Object.assign(state, { status: 'active', startedAt: now });
    if (state.openingGraceMs) state.openingDeadline = now + state.openingGraceMs;
}

function clockKey(chess) {
    return chess.turn === 'white' ? 'whiteMs' : 'blackMs';
}

function remaining(state, chess, now) {
    if (state.control?.untimed) return null;
    if (state.openingDeadline) return state[clockKey(chess)];
    return Math.max(0, state[clockKey(chess)] - Math.max(0, now - state.startedAt));
}

function expire(state, { chess }, now) {
    if (state.status === 'pending' && state.challengeDeadline && now >= state.challengeDeadline) {
        Object.assign(state, { status: 'cancelled', reason: 'challenge expired' });
    }
    if (state.status !== 'active' || state.control?.untimed) return;
    if (state.openingDeadline) {
        if (now >= state.openingDeadline) {
            Object.assign(state, { status: 'cancelled', reason: 'opening timeout', startedAt: null, drawOffer: null });
            delete state.openingDeadline;
        }
        return;
    }
    if (remaining(state, chess, now) > 0) return;
    state[clockKey(chess)] = 0;
    const draw = state.variant !== 'giveaway' && chess.hasInsufficientMaterial(opposite(chess.turn));
    finish(state, draw ? '1/2-1/2' : chess.turn === 'white' ? '0-1' : '1-0', 'tiempo');
}

function drawClaim({ chess, repetitions }) {
    if (repetitions.get(positionKey(chess)) >= 3) return 'threefold repetition';
    if (chess.halfmoves >= 100 && chess.rules !== 'shatranj' && chess.rules !== 'chaturanga') return 'fifty-move rule';
    return null;
}

function play(game, uid, operation, move, now) {
    const state = game.state;
    const white = game.white_uid === uid;
    if (!white && game.black_uid !== uid) throw new GameError('Only the players in this game can take that action.', 403);
    const current = position(state);
    let { chess } = current;
    const { repetitions } = current;
    expire(state, current, now);
    if (['finished', 'cancelled'].includes(state.status)) return;

    if (state.status === 'pending') {
        const challenged = uid !== (state.challengerUid || game.white_uid);
        if (operation === 'accept' && challenged) {
            startGame(state, now);
            return;
        }
        if ((operation === 'cancel' && !challenged) || (operation === 'decline' && challenged)) {
            state.status = 'cancelled';
            return;
        }
        throw new GameError('The opponent still needs to accept the challenge.', 409);
    }

    if (operation === 'abort' && (state.openingDeadline || state.control?.untimed && state.history.length < 2)) {
        Object.assign(state, { status: 'cancelled', reason: 'opening abort', startedAt: null, drawOffer: null });
        delete state.openingDeadline;
        return;
    }
    if (operation === 'resign') {
        state[clockKey(chess)] = remaining(state, chess, now);
        delete state.openingDeadline;
        finish(state, white ? '0-1' : '1-0', 'rendición');
        return;
    }
    if (operation === 'draw') {
        if (state.drawOffer && state.drawOffer !== uid) {
            state[clockKey(chess)] = remaining(state, chess, now);
            delete state.openingDeadline;
            finish(state, '1/2-1/2', 'acuerdo');
        } else {
            state.drawOffer = uid;
        }
        return;
    }
    if (operation === 'reject_draw') {
        if (!state.drawOffer || state.drawOffer === uid) throw new GameError('There is no draw offer to decline.', 409);
        state.drawOffer = null;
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
    let san;
    if (state.variant === 'duck') {
        try {
            const turn = playDuckTurn(chess, notation);
            chess = turn.next;
            san = turn.recorded;
        } catch (error) {
            throw new GameError(error.message);
        }
    } else {
        const candidate = parseVariantMove(chess, notation);
        if (candidate && 'from' in candidate) {
            const piece = chess.board.get(candidate.from);
            if (piece && piece.color !== chess.turn) {
                throw new GameError(`That is a ${piece.color} piece; you are playing ${chess.turn}. Refresh the board to see the latest move.`);
            }
        }
        if (!candidate || !chess.isLegal(candidate)) throw new GameError('That move is illegal in this position.');
        san = recordVariantMove(chess, normalizeMove(chess, candidate));
    }
    if (state.moveTimes) state.moveTimes.push(Math.max(0, now - state.startedAt));
    state.history.push(san);
    const repeated = recordPosition(chess, repetitions);
    if (state.openingDeadline) {
        if (state.history.length >= 2) delete state.openingDeadline;
        else state.openingDeadline = now + state.openingGraceMs;
    } else {
        if (!state.control?.untimed) state[key] = state.control?.days ? state.control.days * 86_400_000 : left + state.incrementMs;
    }
    state.startedAt = now;
    if (state.drawOffer !== uid) state.drawOffer = null;
    const outcome = chess.variantOutcome();
    if (outcome) finish(state, outcome.winner === 'white' ? '1-0' : outcome.winner === 'black' ? '0-1' : '1/2-1/2',
        outcome.reason || (state.variant === 'giveaway' ? 'giveaway' : 'variant objective'));
    else if (chess.isCheckmate()) finish(state, white ? '1-0' : '0-1', 'jaque mate');
    else if (chess.isStalemate()) finish(state, '1/2-1/2', 'ahogado');
    else if (chess.isInsufficientMaterial()) finish(state, '1/2-1/2', 'material insuficiente');
    else if (repeated >= 5) finish(state, '1/2-1/2', 'quíntuple repetición');
    else if (chess.halfmoves >= 140 && ['shatranj', 'chaturanga'].includes(chess.rules)) finish(state, '1/2-1/2', 'seventy-move rule');
    else if (chess.halfmoves >= 150) finish(state, '1/2-1/2', '75 jugadas');
}

function snapshot(game, now, current = position(game.state)) {
    const state = game.state;
    const { chess } = current;
    const pgn = defaultGame();
    const headers = { White: game.white_name, Black: game.black_name, Result: state.result || '*' };
    const variant = pgnVariant(state.variant, chess.rules);
    if (variant) headers.Variant = variant;
    if (state.startFen) {
        headers.SetUp = '1';
        headers.FEN = state.startFen;
    }
    if (state.control) {
        const { untimed, days, minutes, increment } = state.control;
        headers.TimeControl = untimed ? '-' : days ? '1/' + days * 86400 : minutes * 60 + '+' + increment;
    }
    for (const [name, value] of Object.entries(headers)) {
        pgn.headers.set(name, value.replace(/[\r\n"\\]/g, ' '));
    }
    extend(pgn.moves, state.history.map(entry => {
        if (state.variant !== 'duck') return { san: entry };
        const [san, duck] = entry.split('@');
        return duck ? { san, comments: ['[%duck ' + duck + ']'] } : { san };
    }));
    const activeClock = state.status === 'active' ? clockKey(chess) : null;
    return {
        id: game.id, white: { uid: game.white_uid, name: game.white_name, profileVisible: game.white_profile_visible === true, elo: state.ratings?.white.before ??
            (state.engine?.uid === game.white_uid ? state.engine.elo : game.white_elo) },
        black: { uid: game.black_uid, name: game.black_name, profileVisible: game.black_profile_visible === true, elo: state.ratings?.black.before ??
            (state.engine?.uid === game.black_uid ? state.engine.elo : game.black_elo) },
        status: state.status, result: state.result, reason: legacyReasons[state.reason] || state.reason, drawOffer: state.drawOffer,
        control: state.control || null, variant: state.variant || 'standard', startFen: state.startFen || null,
        rated: state.rated === true, ratings: state.ratings || null,
        challengerUid: state.challengerUid || (state.status === 'pending' ? game.white_uid : null), engine: !!state.engine,
        openingDeadline: state.openingDeadline || null,
        challengeDeadline: state.status === 'pending' ? state.challengeDeadline || null : null,
        claim: state.status === 'active' ? drawClaim(current) : null,
        history: state.history, fen: makeFen(chess.toSetup()), lastMove: current.lastMove,
        turn: chess.turn === 'white' ? 'w' : 'b', serverTime: now,
        whiteMs: activeClock === 'whiteMs' ? remaining(state, chess, now) : state.whiteMs,
        blackMs: activeClock === 'blackMs' ? remaining(state, chess, now) : state.blackMs,
        pgn: makePgn(pgn),
        ...(state.variant === 'duck' && { duck: chess.duck === undefined ? null : makeSquare(chess.duck) }),
        ...(chess.pockets && { pockets: chess.pockets, dropSquares: [...chess.dropDests()].map(makeSquare) }),
        ...(chess.remainingChecks && { remainingChecks: chess.remainingChecks }),
    };
}

export { GameError, newGame, startGame, timeControl, categories, presetNames, play, position, expire, snapshot };

