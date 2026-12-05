const { randomInt } = require('node:crypto');
const { applyMove, checkingPieces, colors, legalMoves, nextTurn, repetitionKey, retireArmy, squareName } =
    require('./four-player-rules.cjs');

const values = { p: 1, n: 3, b: 5, r: 5, q: 9, k: 20 };
const liveSeats = position => colors.map((_, seat) => seat)
    .filter(seat => !position.eliminated.includes(seat) && !position.resigned.includes(seat));

function finish(state, reason) {
    const highest = Math.max(...state.points);
    const leaders = state.points.flatMap((points, seat) => points === highest ? [seat] : []);
    state.status = 'finished';
    state.winner = leaders.length === 1 ? leaders[0] : null;
    state.reason = reason;
}

function settleSurvivors(state) {
    const remaining = liveSeats(state.position);
    if (remaining.length > 1) return false;
    if (remaining.length === 1) state.points[remaining[0]] += 20 * state.position.resigned
        .filter(seat => !state.position.eliminated.includes(seat)).length;
    finish(state, 'last player standing');
    return true;
}

function applyFfaMove(state, move, automatic = false) {
    const position = state.position;
    const { turn } = position;
    const moving = position.board[move.from];
    const target = position.board[move.capture ?? move.to];
    if (!automatic && target && !target.dead) {
        state.points[turn] += target.promoted && target.role === 'q' ? 1 : values[target.role];
    }
    state.position = applyMove(position, move);
    if (!automatic) {
        const checks = colors.map((_, seat) => seat).filter(seat => seat !== turn && !position.eliminated.includes(seat))
            .map(seat => checkingPieces(state.position, seat).filter(piece => piece.color === turn))
            .filter(attackers => attackers.length);
        if (checks.length >= 2) {
            const queen = checks.every(attackers => attackers.every(piece => piece.role === 'q')) || moving.role === 'q';
            state.points[turn] += checks.length === 2 ? (queen ? 1 : 5) : (queen ? 5 : 20);
        }
    }
    state.history.push({ from: squareName(move.from), to: squareName(move.to), color: turn,
        promotion: move.promotion, ...(automatic && { automatic: true }) });
}

function resolveFfaTurn(state, now, chooseZombieMove = choices => choices[randomInt(choices.length)]) {
    state.startedTurnAt = now;
    while (!settleSurvivors(state)) {
        const position = state.position;
        const { turn } = position;
        const choices = [...legalMoves(position)];
        if (!choices.length) {
            const checks = checkingPieces(position, turn);
            const resigned = position.resigned.includes(turn);
            if (checks.length) {
                const lastSeat = state.history.at(-1)?.color;
                const checkingSeats = [...new Set(checks.map(piece => piece.color))]
                    .filter(seat => liveSeats(position).includes(seat));
                const recipients = checkingSeats.includes(lastSeat) ? [lastSeat] : checkingSeats;
                for (const seat of recipients) state.points[seat] += 20 / recipients.length;
            } else if (resigned) {
                const remaining = liveSeats(position);
                for (const seat of remaining) state.points[seat] += 20 / remaining.length;
            } else state.points[turn] += 20;
            state.position = retireArmy(position, turn, false);
            state.position.turn = nextTurn(state.position, turn);
            state.repetitions = {};
            continue;
        }
        if (position.halfmoves === 0) state.repetitions = {};
        const key = repetitionKey(position);
        state.repetitions[key] = (state.repetitions[key] || 0) + 1;
        const insufficient = position.board.every(piece => !piece || piece.dead || piece.role === 'k');
        if (state.repetitions[key] >= 3 || position.halfmoves >= 200 || insufficient) {
            for (const seat of liveSeats(position)) state.points[seat] += 10;
            finish(state, insufficient ? 'insufficient material' : position.halfmoves >= 200 ? '50-move rule' : 'threefold repetition');
            return;
        }
        if (!position.resigned.includes(turn)) return;
        const automatic = chooseZombieMove(choices);
        if (!automatic) return;
        applyFfaMove(state, automatic, true);
    }
}

function forfeitFfaSeat(state, seat, now, reason, chooseZombieMove) {
    if (state.history.length < 12) {
        state.status = 'cancelled';
        state.reason = 'opening ' + reason;
        state.penalizedSeat = seat;
        return;
    }
    if (!state.position.resigned.length) state.forfeits ??= [];
    state.forfeits?.push({ ply: state.history.length, seat });
    state.position = retireArmy(state.position, seat, true);
    state.repetitions = {};
    if (state.position.turn === seat) resolveFfaTurn(state, now, chooseZombieMove);
    else settleSurvivors(state);
}

module.exports = { applyFfaMove, resolveFfaTurn, forfeitFfaSeat };
