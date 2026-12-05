const { GameError } = require('./game.mjs');
const { newPosition, parseSquare, legalMoves, applyMove, repetitionKey } = require('./four-player-rules.cjs');
const { applyFfaMove, resolveFfaTurn, forfeitFfaSeat } = require('./four-player-ffa.cjs');
const { startBughouse, makeBughouseMove } = require('./bughouse.mjs');
const chaturaji = require('./chaturaji-rules.cjs');

function firstReviewPly(state) {
    return state.mode === 'ffa' && state.position?.resigned?.length && !state.forfeits ? state.history.length : 0;
}

function replayFourPlayer(state, ply) {
    if (ply === state.history.length) return state;
    const next = { mode: state.mode || 'teams', status: 'active', history: [], repetitions: {},
        clocks: [0, 0, 0, 0], increment: 0 };
    if (next.mode === 'bughouse') {
        startBughouse(next, 0);
        for (const move of state.history.slice(0, ply)) makeBughouseMove(next, move.color, { move: move.san }, 0);
        return next;
    }
    if (next.mode === 'chaturaji') {
        next.position = chaturaji.newPosition();
        const forfeits = state.forfeits || [];
        let cursor = 0;
        for (let index = 0; index <= ply; index++) {
            while (forfeits[cursor]?.ply === index) next.position = chaturaji.forfeit(next.position, forfeits[cursor++].seat);
            if (index === ply) break;
            const move = state.history[index];
            next.position = chaturaji.applyMove(next.position, { from: chaturaji.parseSquare(move.from), to: chaturaji.parseSquare(move.to) });
            next.history.push(move);
        }
        next.points = next.position.points;
        return next;
    }
    next.position = newPosition(next.mode);
    if (next.mode === 'ffa') {
        next.points = [0, 0, 0, 0];
        next.repetitions[repetitionKey(next.position)] = 1;
    }
    const pauseAutomaticMoves = () => null;
    const forfeits = state.forfeits || [];
    let nextForfeit = 0;
    for (let index = 0; index <= ply; index++) {
        while (forfeits[nextForfeit]?.ply === index) {
            forfeitFfaSeat(next, forfeits[nextForfeit++].seat, 0, 'resignation', pauseAutomaticMoves);
        }
        if (index === ply) return next;
        const record = state.history[index];
        const move = next.position.turn === record.color && [...legalMoves(next.position, parseSquare(record.from))]
            .find(candidate => candidate.to === parseSquare(record.to) && candidate.promotion === record.promotion);
        if (!move) throw new GameError('This position is unavailable in the stored move history.', 409);
        if (next.mode === 'ffa') {
            applyFfaMove(next, move, record.automatic === true);
            resolveFfaTurn(next, 0, pauseAutomaticMoves);
        } else {
            next.position = applyMove(next.position, move);
            next.history.push(record);
        }
    }
}

module.exports = { firstReviewPly, replayFourPlayer };

