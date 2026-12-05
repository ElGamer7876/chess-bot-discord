const assert = require('node:assert/strict');
const { test } = require('node:test');
const { startBughouse, expireBughouse, makeBughouseMove, bughouseView, bughouseEngineTurns } = require('../server/bughouse.mjs');

function match() {
    const state = { status: 'active', clocks: [180_000, 180_000, 180_000, 180_000], increment: 2, history: [] };
    startBughouse(state, 1000);
    return state;
}

const move = (state, seat, notation, now) => makeBughouseMove(state, seat, { operation: 'move', move: notation }, now);

test('Bughouse schedules bot seats on both boards and gives the oldest turn priority', () => {
    const state = match();
    state.seats = ['human', 'bot-a', 'bot-b', 'bot-c'];
    state.engine = { uids: ['bot-a', 'bot-b', 'bot-c'] };
    assert.deepEqual(bughouseEngineTurns(state).map(turn => turn.uid), ['bot-c']);
    move(state, 0, 'e4', 1100);
    assert.deepEqual(bughouseEngineTurns(state).map(turn => turn.uid), ['bot-c', 'bot-a']);
    move(state, 3, 'd4', 1200);
    assert.deepEqual(bughouseEngineTurns(state).map(turn => turn.uid), ['bot-a', 'bot-b']);
});

test('Bughouse transfers captures only to the teammate and spends their reserve on their own board', () => {
    const state = match();
    assert.deepEqual(bughouseView(state, 0, 1000).boards.map(board => board.turn), [0, 3]);
    move(state, 3, 'd4', 1100);
    move(state, 0, 'e4', 1200);
    move(state, 1, 'd5', 1300);
    assert.throws(() => move(state, 2, 'P@e6', 1350), /illegal/);
    move(state, 0, 'exd5', 1400);
    const { boards } = bughouseView(state, 2, 1400);
    assert.equal(boards[0].pockets.white.pawn, 0);
    assert.equal(boards[1].pockets.black.pawn, 1);
    assert.equal(boards[1].pockets.white.pawn, 0);
    assert(!boards[1].drops.p.includes('e1'));
    assert(boards[1].drops.p.includes('e6'));
    makeBughouseMove(state, 2, { operation: 'drop', piece: 'p', to: 'e6' }, 1500);
    assert.equal(bughouseView(state, 3, 1500).boards[1].pockets.black.pawn, 0);
    assert.equal(state.history.at(-1).san, '@e6');
    assert.equal(state.boards[0].lastMove.san, 'exd5');
});

test('Bughouse converts captured promotions back to pawns and handles en passant transfers', () => {
    const promotion = match();
    promotion.boards[0].fen = 'k7/8/8/3q~4/2B5/8/8/4K3[] w - - 0 1';
    move(promotion, 0, 'Bxd5', 1100);
    const reserves = bughouseView(promotion, 2, 1100).boards[1].pockets.black;
    assert.equal(reserves.pawn, 1);
    assert.equal(reserves.queen, 0);
    const ep = match();
    ep.boards[0].fen = 'k7/8/8/3pP3/8/8/8/4K3[] w - d6 0 1';
    move(ep, 0, 'exd6', 1100);
    assert.equal(bughouseView(ep, 2, 1100).boards[1].pockets.black.pawn, 1);
});

test('Bughouse waits for a reserve that could block check and ends at unblockable mate', () => {
    const state = match();
    state.boards[0].fen = '7k/8/8/8/8/8/6Q1/K5R1[] w - - 0 1';
    move(state, 0, 'Qh1', 1100);
    assert.equal(state.status, 'active');
    assert.equal(bughouseView(state, 1, 1100).boards[0].check, true);
    assert.equal(state.history.at(-1).san, 'Qh1+');
    const mate = match();
    mate.boards[0].fen = '7k/8/5KQ1/8/8/8/8/8[] w - - 0 1';
    move(mate, 0, 'Qg7', 1100);
    assert.equal(mate.status, 'finished');
    assert.equal(mate.winner, 0);
    assert.equal(mate.history.at(-1).san, 'Qg7#');
});

test('Bughouse clocks run independently and the first flag decides the match', () => {
    const state = match();
    move(state, 0, 'e4', 2000);
    move(state, 1, 'e5', 3000);
    move(state, 3, 'd4', 4000);
    move(state, 2, 'd5', 5000);
    assert.deepEqual(bughouseView(state, 0, 6000).clocks, [177_000, 180_000, 180_000, 179_000]);
    assert.equal(expireBughouse(state, 183000), true);
    assert.equal(state.status, 'finished');
    assert.equal(state.winner, 1);
    assert.equal(state.clocks[0], 0);
    assert.equal(state.clocks[3], 2000);
});
