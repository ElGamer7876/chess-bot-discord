const assert = require('node:assert/strict');
const { test } = require('node:test');
const { applyMove, legalMoves, newPosition, repetitionKey, squareName } = require('../server/four-player-rules.cjs');
const { applyFfaMove, resolveFfaTurn, forfeitFfaSeat } = require('../server/four-player-ffa.cjs');
const { startBughouse, makeBughouseMove } = require('../server/bughouse.mjs');
const { firstReviewPly, replayFourPlayer } = require('../server/four-player-review.cjs');
const { matchEngineMove } = require('../server/four-player-engine.cjs');

test('Teams review places pieces in the position immediately before the next move', () => {
    const state = { mode: 'teams', position: newPosition(), history: [] };
    const positions = [state.position];
    for (let i = 0; i < 5; i++) {
        const move = legalMoves(state.position).next().value;
        state.history.push({ from: squareName(move.from), to: squareName(move.to), color: state.position.turn });
        state.position = applyMove(state.position, move);
        positions.push(state.position);
    }
    assert.deepEqual(replayFourPlayer(state, 3).position, positions[3]);
});

test('Bughouse review includes transferred pieces before their reserve drops', () => {
    const state = { mode: 'bughouse', status: 'active', history: [], clocks: [0, 0, 0, 0], increment: 0 };
    startBughouse(state, 0);
    const sequence = [[3, 'd4'], [0, 'e4'], [1, 'd5'], [0, 'exd5'], [2, 'P@e6']];
    for (const [seat, move] of sequence) makeBughouseMove(state, seat, { move }, 0);
    const beforeDrop = replayFourPlayer(state, 4);
    assert.match(beforeDrop.boards[1].fen, /\[p\] b /);
    assert.match(state.boards[1].fen, /\[\] w /);
});

test('FFA review replays forfeits and automatic turns without choosing random moves', () => {
    const state = { mode: 'ffa', status: 'active', position: newPosition('ffa'), history: [],
        points: [0, 0, 0, 0], repetitions: {} };
    state.repetitions[repetitionKey(state.position)] = 1;
    const choose = options => options[0];
    const step = notation => {
        applyFfaMove(state, notation ? matchEngineMove(state.position, notation) : legalMoves(state.position).next().value);
        resolveFfaTurn(state, 0, choose);
    };
    for (const move of ['h2h4', 'b7d7', 'g13g11', 'm8k8']) step(move);
    for (let i = 0; i < 8; i++) step();
    const retirement = state.history.length;
    forfeitFfaSeat(state, state.position.turn, 0, 'resignation', choose);
    assert.equal(state.history[retirement].automatic, true);
    const afterAutomatic = state.position;
    const expected = state.history.length;
    step();
    const beforeAutomatic = replayFourPlayer(state, retirement);
    assert.equal(beforeAutomatic.position.resigned.length, 1);
    assert.deepEqual(replayFourPlayer(state, expected).position, afterAutomatic);
    assert.equal(firstReviewPly(state), 0);
    assert.equal(firstReviewPly({ ...state, forfeits: undefined }), state.history.length);
});
