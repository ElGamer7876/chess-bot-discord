const assert = require('node:assert/strict');
const { test } = require('node:test');
const { applyMove, legalMoves, newPosition, parseSquare, retireArmy } = require('../server/four-player-rules.cjs');
const { fen4, matchEngineMove } = require('../server/four-player-engine.cjs');

test('FEN4 preserves the cross-shaped board, active color and en passant targets', () => {
    const start = newPosition();
    const position = applyMove(start, matchEngineMove(start, 'd2-d4'));
    const fen = fen4(position);
    assert.match(fen, /^B-0,0,0,0-1,1,1,1-1,1,1,1-0,0,0,0-0-/);
    assert.match(fen, /'enPassant':\('d3:d4','','',''\)/);
    const rows = fen.split('-').at(-1).split('/');
    assert.equal(rows.length, 14);
    assert.match(rows[0], /^x,x,x,yR,/);
});

test('free-for-all FEN4 includes the score, dead pieces and retired seats', () => {
    const position = retireArmy(newPosition('ffa'), 1, true);
    const fen = fen4(position, [12, 2, 4, 5]);
    assert.match(fen, /-12,2,4,5-0-\{'resigned':\(false,true,false,false\)\}/);
    assert.match(fen, /dbP/);
    assert.match(fen, /(?:^|[,/])bK(?:[,/]|$)/);
});

test('engine moves accept multi-digit ranks and refuse moves outside the actual rules', () => {
    const position = newPosition();
    position.turn = 2;
    const valid = matchEngineMove(position, 'd13d12');
    assert.deepEqual(valid, [...legalMoves(position)].find(move => move.from === parseSquare('d13') && move.to === parseSquare('d12')));
    assert.equal(matchEngineMove(position, 'd13a14'), null);
    assert.equal(matchEngineMove(position, 'e2e4'), null);
});
