const { test } = require('node:test');
const assert = require('node:assert/strict');
const { newPosition, parseSquare, legalMoves, applyMove, forfeit } = require('../server/chaturaji-rules.cjs');
const { fen, findMove } = require('../server/chaturaji-engine.cjs');

const at = parseSquare;

test('Chaturaji starts with four correctly oriented armies', () => {
    const state = newPosition();
    assert.equal(state.board.filter(Boolean).length, 32);
    assert.deepEqual(state.board[at('a8')], { color: 1, role: 'r' });
    assert.deepEqual(state.board[at('e8')], { color: 2, role: 'k' });
    assert.ok(legalMoves(state, at('a2')).some(move => move.to === at('a3')));
    assert.equal(fen(state), 'bRbP2yKyByNyR/bNbP2yPyPyPyP/bBbP6/bKbP6/6gPgK/6gPgB/rPrPrPrP2gPgN/rRrNrBrK2gPgR 0/0/0/0 r 0');
    assert.deepEqual(findMove(state, 'a2a3'), { from: at('a2'), to: at('a3') });
    assert.equal(findMove(state, 'a2a5'), null);
});

test('a new double check earns a point', () => {
    const board = Array(64).fill(null);
    for (const [square, color, role] of [['a1', 0, 'k'], ['h7', 1, 'k'], ['h5', 2, 'k'], ['g1', 3, 'k'], ['e4', 0, 'n']]) {
        board[at(square)] = { color, role };
    }
    const state = { board, turn: 0, eliminated: [], points: [0, 0, 0, 0], halfmoves: 0 };
    const result = applyMove(state, { from: at('e4'), to: at('f6') });
    assert.equal(result.points[0], 1);
    assert.equal(result.bonus, 1);
});

test('dead kings score on capture or for the last survivor', () => {
    let state = newPosition();
    state = forfeit(state, 1);
    state = forfeit(state, 2);
    state = forfeit(state, 3);
    assert.equal(state.finished, true);
    assert.equal(state.points[0], 9);
});

