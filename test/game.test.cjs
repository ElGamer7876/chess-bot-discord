const assert = require('node:assert/strict');
const { test } = require('node:test');
const { newGame, timeControl, play, position, expire, snapshot } = require('../server/game.mjs');
const { importPosition, playReviewMove, newReview, exportReview, MAX_POSITION_FILE } = require('../activity/import-position.mjs');
const { ratingChange } = require('../server/elo.cjs');
const { chess960Fen, variantPosition } = require('../server/variant-rules.mjs');
const { variants } = require('../public/variants.mjs');

test('Elo is more responsive during the first rated games in each category', () => {
    assert.equal(ratingChange(1500, 1500, 1, 0), 40);
    assert.equal(ratingChange(1500, 1500, 0, 7), -40);
    assert.equal(ratingChange(1500, 1500, 1, 8), 24);
    assert.equal(ratingChange(1500, 1500, 0, 19), -24);
    assert.equal(ratingChange(1500, 1500, 1, 20), 16);
    assert.equal(ratingChange(1500, 1500, 0.5, 25), 0);
});

function match() {
    return { id: '1', white_uid: '1', white_name: 'Ana', black_uid: '2', black_name: 'Luis', state: newGame(5, 2) };
}

test('Giveaway requires capture and round-trips through its PGN variant', () => {
    const game = match();
    game.state.variant = 'giveaway';
    play(game, '2', 'accept', null, 1000);
    play(game, '1', 'move', 'e4', 1100);
    play(game, '2', 'move', 'd5', 1200);
    assert.throws(() => play(game, '1', 'move', 'g1f3', 1300), /illegal/);
    play(game, '1', 'move', 'e4d5', 1400);
    const view = snapshot(game, 1500);
    assert.equal(view.variant, 'giveaway');
    assert.match(view.pgn, /Variant "Antichess"/);
    const { root } = importPosition(view.pgn, 'pgn');
    assert.equal(root.children[0].children[0].children[0].fen, view.fen);
});

test('all 960 starts are unique, legal and put the king between its rooks', () => {
    const positions = new Set();
    for (let index = 0; index < 960; index++) {
        const fen = chess960Fen(index);
        const rank = fen.split('/')[0];
        const bishops = [...rank].flatMap((piece, file) => piece === 'b' ? [file] : []);
        assert.notEqual(bishops[0] % 2, bishops[1] % 2);
        assert(rank.indexOf('r') < rank.indexOf('k') && rank.lastIndexOf('r') > rank.indexOf('k'));
        variantPosition('chess960', fen);
        positions.add(fen);
    }
    assert.equal(positions.size, 960);
    assert.match(chess960Fen(518), /^rnbqkbnr\//);
});

test('each selectable ruleset can start, make a legal move, and replay its PGN', async () => {
    const { makeUci } = await import('chessops/util');
    for (const variant of Object.keys(variants)) {
        const game = match();
        game.state.variant = variant;
        if (variant === 'chess960') game.state.startFen = chess960Fen(314);
        play(game, '2', 'accept', null, 1000);
        const { chess } = position(game.state);
        const [from, dests] = [...chess.allDests()].find(([, squares]) => squares.nonEmpty());
        play(game, '1', 'move', makeUci({ from, to: dests.first() }), 1100);
        const data = snapshot(game, 1100);
        assert.equal(importPosition(data.pgn, 'pgn').root.children[0].fen, data.fen, variant);
    }
});

test('Crazyhouse tracks captured pieces and replays a legal drop', () => {
    const game = match();
    game.state.variant = 'crazyhouse';
    play(game, '2', 'accept', null, 1000);
    const moves = ['e4', 'd5', 'exd5', 'Nf6', 'P@e4'];
    for (const [index, move] of moves.entries()) play(game, index % 2 ? '2' : '1', 'move', move, 1100 + index);
    const data = snapshot(game, 1200);
    assert.equal(data.pockets.white.pawn, 0);
    assert.equal(data.lastMove[0], 'e4');
    assert.match(data.pgn, /@e4/);
});

test('King of the Hill finishes immediately when a king reaches the center', () => {
    const game = match();
    game.state.variant = 'kingofthehill';
    game.state.startFen = '4k3/8/8/8/8/4K3/8/8 w - - 0 1';
    play(game, '2', 'accept', null, 1000);
    play(game, '1', 'move', 'e3e4', 1100);
    assert.equal(game.state.result, '1-0');
    assert.equal(game.state.reason, 'variant objective');
});

test('local PGN review reconstructs the main line and alternate moves independently', () => {
    const { root, players, result } = importPosition('[White "Ana"]\n[Black "Luis"]\n\n1. e4 (1. d4 d5) e5 2. Nf3 1-0', 'pgn');
    assert.deepEqual(players, ['Ana', 'Luis']);
    assert.equal(result, '1-0');
    assert.equal(root.turn, 'white');
    const [e4, d4] = root.children;
    assert.deepEqual([e4.san, d4.san], ['e4', 'd4']);
    assert.deepEqual(e4.lastMove, ['e2', 'e4']);
    assert.equal(e4.children[0].children[0].san, 'Nf3');
    assert.equal(d4.children[0].san, 'd5');
    assert.notEqual(d4.children[0].fen, e4.children[0].fen);
});

test('local review respects a PGN starting FEN and rejects illegal input', () => {
    const { root } = importPosition('[SetUp "1"]\n[FEN "r3k2r/ppp2ppp/2n5/8/8/8/PPP2PPP/R3K2R b KQkq - 0 11"]\n\n11... O-O', 'pgn');
    assert.equal(root.turn, 'black');
    assert.equal(root.moveNumber, 11);
    assert.deepEqual(root.children[0].lastMove, ['e8', 'g8']);
    assert.throws(() => importPosition('1. e5 *', 'pgn'), /Illegal move e5/);
    assert.throws(() => importPosition('8/8/8/8/8/8/8/8 w - - 0 1', 'fen'), /legal chess position/);
    assert.throws(() => importPosition('x'.repeat(MAX_POSITION_FILE + 1), 'pgn'), /128 KB/);
});

test('analysis adds independent variations and exports them with the original annotations', () => {
    const review = importPosition('[White "Ana"]\n\n1. e4 { Main line } e5 *', 'pgn');
    assert.equal(playReviewMove(review.root, 'e2e4'), review.root.children[0]);
    const alternative = playReviewMove(review.root, 'c4');
    assert.equal(playReviewMove(alternative, 'e7e5').san, 'e5');
    assert.throws(() => playReviewMove(alternative, 'e2e4'), /illegal/);
    const exported = exportReview(review);
    assert.match(exported, /Main line/);
    assert.match(exported, /White "Ana"/);
    const restored = importPosition(exported, 'pgn');
    assert.deepEqual(restored.root.children.map(child => child.san), ['e4', 'c4']);
    assert.equal(restored.root.children[1].children[0].san, 'e5');
    assert.equal(importPosition(exportReview(newReview()), 'pgn').root.fen, newReview().root.fen);
});

test('analysis plays castling and promotion and retains Giveaway rules', () => {
    const castle = importPosition('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'fen').root;
    assert.deepEqual(playReviewMove(castle, 'e1g1').lastMove, ['e1', 'g1']);
    const promotion = importPosition('4k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'fen').root;
    assert.match(playReviewMove(promotion, 'a7a8n').fen, /^N3k3/);
    const giveaway = importPosition('[Variant "Antichess"]\n\n1. e4 d5 *', 'pgn');
    const current = giveaway.root.children[0].children[0];
    assert.throws(() => playReviewMove(current, 'Nf3'), /illegal/);
    assert.equal(playReviewMove(current, 'exd5').san, 'exd5');
    assert.equal(importPosition(exportReview(giveaway), 'pgn').root.rules, 'antichess');
});

test('presets and custom clocks use the same time categories', () => {
    for (const preset of ['bullet', 'blitz', 'rapid', 'daily']) {
        assert.equal(timeControl({ preset }).category, preset);
    }
    assert.equal(timeControl({ minutes: 3, increment: 0 }).category, 'blitz');
    assert.equal(timeControl({ minutes: 8, increment: 0 }).category, 'rapid');
    assert.equal(timeControl({ minutes: 25, increment: 0 }).category, 'classical');
});

test('daily games give each player a fresh deadline on every turn', () => {
    const game = match();
    const day = 86_400_000;
    game.state = newGame(undefined, undefined, timeControl({ preset: 'daily' }), true);
    play(game, '2', 'accept', null, 1000);
    play(game, '1', 'move', 'e4', day);
    assert.equal(snapshot(game, day).blackMs, day);
    play(game, '2', 'move', 'e5', 2 * day - 1000);
    const restored = JSON.parse(JSON.stringify(game));
    assert.equal(snapshot(restored, 2 * day - 1000).whiteMs, day);
    expire(restored.state, position(restored.state), 3 * day - 1000);
    assert.equal(restored.state.result, '0-1');
    assert.match(snapshot(restored, 3 * day).pgn, /TimeControl "1\/86400"/);
});

test('untimed games keep legal turns and PGN without an expiration or time balance', () => {
    const game = match();
    assert.throws(() => timeControl({ untimed: true, days: 3 }), /either/);
    assert.deepEqual(timeControl({ days: 14 }), { category: 'daily', days: 14 });
    assert.throws(() => timeControl({ days: 15 }), /1–14/);
    game.state = newGame(undefined, undefined, timeControl({ untimed: true }));
    play(game, '2', 'accept', null, 1000);
    const later = 86_400_000 * 90;
    expire(game.state, position(game.state), later);
    assert.equal(game.state.status, 'active');
    play(game, '1', 'move', 'e4', later);
    assert.throws(() => play(game, '1', 'move', 'e5', later + 1000), /turn/);
    play(game, '2', 'move', 'e5', later + 2000);
    const data = snapshot(game, later * 2);
    assert.equal(data.whiteMs, null);
    assert.equal(data.blackMs, null);
    assert.equal(data.openingDeadline, null);
    assert.match(data.pgn, /TimeControl "-"/);
});

test('the challenged player accepts and both interfaces share history and clocks', () => {
    const game = match();
    assert.throws(() => play(game, '1', 'accept', null, 1000), /opponent/);
    assert.throws(() => play(game, '3', 'accept', null, 1000), /Only the players/);
    play(game, '2', 'accept', null, 1000);
    assert.throws(() => play(game, '2', 'move', 'e5', 1500), /turn/);
    assert.throws(() => play(game, '1', 'move', 'e2e5', 2000), /illegal/);
    play(game, '1', 'move', 'e2e4', 3000);
    play(game, '2', 'move', 'e5', 4000);
    const saved = JSON.parse(JSON.stringify(game));
    const view = snapshot(saved, 6000);
    assert.deepEqual(view.history, ['e4', 'e5']);
    assert.equal(view.whiteMs, 298000);
    assert.equal(view.blackMs, 301000);
    assert.match(view.pgn, /1\. e4 e5/);
});

test('a challenger assigned Black cannot accept their own challenge', () => {
    const game = match();
    game.state.challengerUid = '2';
    assert.throws(() => play(game, '2', 'accept', null, 1000), /opponent/);
    play(game, '1', 'accept', null, 1000);
    assert.equal(snapshot(game, 1000).challengerUid, '2');
    assert.equal(game.state.status, 'active');
});

test('both opening moves are free, then White’s clock runs', () => {
    const game = match();
    game.state.openingGraceMs = 20_000;
    play(game, '2', 'accept', null, 1000);
    assert.equal(snapshot(game, 2000).openingDeadline, 21000);
    play(game, '1', 'move', 'e4', 5000);
    const first = snapshot(game, 6000);
    assert.equal(first.openingDeadline, 25000);
    assert.equal(first.whiteMs, 300000);
    assert.equal(first.blackMs, 300000);
    play(game, '2', 'move', 'e5', 7000);
    const next = snapshot(game, 8000);
    assert.equal(next.openingDeadline, null);
    assert.equal(next.turn, 'w');
    assert.equal(next.whiteMs, 299000);
    assert.equal(next.blackMs, 300000);
});

test('a missing opening move aborts without a result or rating change', () => {
    const game = match();
    game.state.openingGraceMs = 20_000;
    game.state.rated = true;
    play(game, '2', 'accept', null, 1000);
    play(game, '1', 'move', 'e4', 5000);
    expire(game.state, position(game.state), 25000);
    const view = snapshot(game, 25000);
    assert.equal(view.status, 'cancelled');
    assert.equal(view.reason, 'opening timeout');
    assert.equal(view.result, null);
    assert.equal(view.ratings, null);
});

test('checkmate produces a stable result and PGN', () => {
    const game = match();
    play(game, '2', 'accept', null, 1000);
    for (const [index, move] of ['f3', 'e5', 'g4', 'Qh4#'].entries()) {
        play(game, index % 2 ? '2' : '1', 'move', move, 1100 + index * 100);
    }
    const view = snapshot(game, 3000);
    assert.equal(view.status, 'finished');
    assert.equal(view.result, '0-1');
    assert.match(view.pgn, /Qh4# 0-1/);
});

test('repetition can be claimed and five occurrences end a game', () => {
    for (const cycles of [2, 4]) {
        const game = match();
        play(game, '2', 'accept', null, 1000);
        for (let cycle = 0; cycle < cycles; cycle++) {
            for (const [index, move] of ['Nf3', 'Nf6', 'Ng1', 'Ng8'].entries()) {
                play(game, index % 2 ? '2' : '1', 'move', move, 1100 + cycle * 400 + index * 100);
            }
        }
        if (cycles === 2) {
            assert.equal(game.state.status, 'active');
            play(game, '1', 'claim', null, 2000);
        }
        assert.equal(game.state.result, '1/2-1/2');
    }
});

test('the clock expires after a restart and only the rival wins', () => {
    const game = match();
    play(game, '2', 'accept', null, 1000);
    const restored = JSON.parse(JSON.stringify(game));
    expire(restored.state, position(restored.state), 301000);
    assert.equal(restored.state.whiteMs, 0);
    assert.equal(restored.state.result, '0-1');
});

test('the engine restores stored SAN and accepts castling, en passant and promotion', () => {
    const castle = match();
    castle.state = { ...castle.state, status: 'active', startedAt: 1000,
        history: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6'] };
    play(castle, '1', 'move', 'e1g1', 1100);
    assert.equal(castle.state.history.at(-1), 'O-O');
    assert.match(snapshot(castle, 1100).fen, /RNBQ1RK1/);

    const passant = match();
    passant.state = { ...passant.state, status: 'active', startedAt: 1000,
        history: ['e4', 'a6', 'e5', 'd5'] };
    play(passant, '1', 'move', 'e5d6', 1100);
    assert.equal(passant.state.history.at(-1), 'exd6');
    assert.match(snapshot(passant, 1100).fen, /p2P4\/8/);

    const promotion = match();
    promotion.state = { ...promotion.state, status: 'active', startedAt: 1000,
        history: ['a4', 'h5', 'a5', 'h4', 'a6', 'h3', 'axb7', 'hxg2'] };
    play(promotion, '1', 'move', 'b7a8q', 1100);
    assert.match(promotion.state.history.at(-1), /^bxa8=Q/);
    assert.match(snapshot(promotion, 1100).fen, /^Qnbqkbnr/);
});
