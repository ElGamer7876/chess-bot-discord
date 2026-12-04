const assert = require('node:assert/strict');
const { test } = require('node:test');
const { square, parseSquare, newPosition, inCheck, legalMoves, applyMove, retireArmy } = require('../server/four-player-rules.cjs');
const { applyFfaMove, resolveFfaTurn, forfeitFfaSeat } = require('../server/four-player-ffa.cjs');

function candidates(position, from, to) {
    return [...legalMoves(position, parseSquare(from))].filter(move => move.to === parseSquare(to));
}

test('four-player board has 160 squares, 64 pieces, and clockwise opening moves', () => {
    const playable = Array.from({ length: 196 }, (_, index) => square(index % 14, Math.floor(index / 14)));
    assert.equal(playable.filter(value => value >= 0).length, 160);
    let position = newPosition();
    assert.equal(position.board.filter(Boolean).length, 64);
    assert.equal(parseSquare('a1'), -1);
    for (const [seat, [from, to]] of [['d2', 'd4'], ['b11', 'd11'], ['g13', 'g11'], ['m4', 'k4']].entries()) {
        assert.equal(position.turn, seat);
        const [move] = candidates(position, from, to);
        assert(move, from + to);
        position = applyMove(position, move);
    }
    assert.equal(position.turn, 0);
    assert.equal(position.enPassant.length, 3);
});

test('teammates block each other and enemies can check a king', () => {
    const position = newPosition();
    position.board.fill(null);
    for (const [color, name] of ['h1', 'a7', 'g14', 'n8'].entries()) {
        position.board[parseSquare(name)] = { color, role: 'k' };
    }
    position.board[parseSquare('h4')] = { color: 2, role: 'r' };
    assert.equal(inCheck(position, 0), false);
    position.board[parseSquare('h2')] = { color: 0, role: 'r' };
    assert.equal(candidates(position, 'h2', 'h4').length, 0);
    position.board[parseSquare('h4')] = { color: 1, role: 'r' };
    assert.equal(candidates(position, 'h2', 'i2').length, 0);
    assert.equal(candidates(position, 'h2', 'h4').length, 1);
    position.board[parseSquare('h2')] = null;
    assert.equal(inCheck(position, 0), true);
});

test('team chess supports rotated castling, en passant and 11th-rank promotion', () => {
    const position = newPosition();
    position.board.fill(null);
    position.board[parseSquare('a7')] = { color: 1, role: 'k' };
    position.board[parseSquare('a4')] = { color: 1, role: 'r' };
    position.turn = 1;
    const [castle] = candidates(position, 'a7', 'a5');
    assert.equal(castle.rook, parseSquare('a4'));
    assert.equal(applyMove(position, castle).board[parseSquare('a6')].role, 'r');

    position.turn = 0;
    position.board[parseSquare('h1')] = { color: 0, role: 'k' };
    position.board[parseSquare('e10')] = { color: 0, role: 'p' };
    position.board[parseSquare('f10')] = { color: 1, role: 'p' };
    position.enPassant = [{ color: 1, pawn: parseSquare('f10'), to: parseSquare('f11') }];
    const [promotion] = candidates(position, 'e10', 'f11').filter(move => move.promotion === 'n');
    assert.equal(promotion.capture, parseSquare('f10'));
    const updated = applyMove(position, promotion);
    assert.equal(updated.board[parseSquare('f10')], null);
    assert.deepEqual(updated.board[parseSquare('f11')], { color: 0, role: 'n' });
});

function freeForAll() {
    const position = newPosition('ffa');
    position.board.fill(null);
    for (const [color, name] of ['h1', 'a7', 'g14', 'n8'].entries()) {
        position.board[parseSquare(name)] = { color, role: 'k' };
    }
    return { position, points: [0, 0, 0, 0], history: [], repetitions: {}, status: 'active' };
}

test('free-for-all scores captures against the opposite seat, but dead pieces give no points', () => {
    const state = freeForAll();
    state.position.board[parseSquare('h2')] = { color: 0, role: 'r' };
    state.position.board[parseSquare('h4')] = { color: 2, role: 'b' };
    const [move] = candidates(state.position, 'h2', 'h4');
    assert(move);
    applyFfaMove(state, move);
    assert.deepEqual(state.points, [5, 0, 0, 0]);
    state.position.turn = 0;
    state.position.board[parseSquare('h6')] = { color: 2, role: 'q' };
    state.position = retireArmy(state.position, 2, false);
    applyFfaMove(state, candidates(state.position, 'h4', 'h6')[0]);
    assert.deepEqual(state.points, [5, 0, 0, 0]);
    state.position.turn = 1;
    const [blue] = candidates(state.position, 'a7', 'a8');
    assert.equal(applyMove(state.position, blue).turn, 3);
});

test('free-for-all promotes on rank eight and applies forfeits without ending a four-seat game', () => {
    const state = freeForAll();
    state.position.board[parseSquare('e7')] = { color: 0, role: 'p' };
    const move = candidates(state.position, 'e7', 'e8').find(move => move.promotion === 'q');
    applyFfaMove(state, move);
    assert.deepEqual(state.position.board[parseSquare('e8')], { color: 0, role: 'q', promoted: true });
    const score = state.points.slice();
    state.history.push(...Array(11).fill({color: 0}));
    const previousTurn = state.position.turn;
    forfeitFfaSeat(state, previousTurn, 2000, 'resignation');
    assert.equal(state.status, 'active');
    assert.equal(state.position.resigned[0], previousTurn);
    assert.equal(state.history.at(-1).automatic, true);
    assert.deepEqual(state.points, score);
    assert.notEqual(state.position.turn, previousTurn);
    resolveFfaTurn(state, 2100);
    assert.equal(state.status, 'active');
});

test('free-for-all opening forfeits cancel and record the seat for a rated penalty', () => {
    const state = freeForAll();
    forfeitFfaSeat(state, 0, 1000, 'timeout');
    assert.equal(state.status, 'cancelled');
    assert.equal(state.penalizedSeat, 0);
});
