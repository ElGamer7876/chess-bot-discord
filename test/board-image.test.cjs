const assert = require('node:assert/strict');
const { test } = require('node:test');
const { renderBoardImage } = require('../server/board-image.cjs');
const { newPosition } = require('../server/four-player-rules.cjs');
const { integrate } = require('../bot/integrate-existing.cjs');

const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const pngSignature = '89504e470d0a1a0a';

test('Discord renders chess and four-player PNGs and includes the last move and duck', async () => {
    const plain = await renderBoardImage({ fen: start });
    const highlighted = await renderBoardImage({ fen: start, lastMove: ['e2', 'e4'], duck: 'd5' });
    const four = await renderBoardImage({ board: newPosition().board });
    for (const [image, size] of [[plain, 548], [highlighted, 548], [four, 596]]) {
        assert.equal(image.subarray(0, 8).toString('hex'), pngSignature);
        assert.equal(image.readUInt32BE(16), size);
        assert.equal(image.readUInt32BE(20), size);
    }
    assert.notDeepEqual(plain, highlighted);
    await assert.rejects(renderBoardImage({ fen: '<svg/>' }), /Invalid board position/);
    await assert.rejects(renderBoardImage({ board: [null] }), /Invalid four-player board position/);
});

test('Startup integration routes move buttons and keeps the current chess buttons', () => {
    const current = "const { setup } = require('./chess.cjs');\n" +
        "if (i.isButton() && /^chess:(?:accept|decline|room_join):[0-9a-f]+$/.test(i.customId)) {}";
    const updated = integrate(current);
    for (const action of ['accept', 'decline', 'play_move', 'room_join', 'room_move', 'invite_accept', 'invite_cancel']) {
        assert.match(updated, new RegExp(action));
    }
    assert.equal(integrate(updated), updated);
});
