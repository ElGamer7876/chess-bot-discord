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
        const move = makeUci({ from, to: dests.first() });
        play(game, '1', 'move', variant === 'duck' ? move + '@d5' : move, 1100);
        const data = snapshot(game, 1100);
        assert.equal(importPosition(data.pgn, 'pgn').root.children[0].fen, data.fen, variant);
    }
});

test('Duck Chess validates the complete turn, preserves the duck in PGN and blocks movement', () => {
    const game = match();
    game.state.variant = 'duck';
    play(game, '2', 'accept', null, 1000);
    assert.throws(() => play(game, '1', 'move', 'e2e4', 1100), /different empty square/);
    assert.equal(game.state.history.length, 0);
    play(game, '1', 'move', 'e2e4@d5', 1100);
    assert.throws(() => play(game, '2', 'move', 'd7d5@e3', 1200), /illegal/);
    assert.throws(() => play(game, '2', 'move', 'e7e5@d5', 1200), /different empty square/);
    assert.throws(() => play(game, '2', 'move', 'e7e5@d8', 1200), /different empty square/);
    assert.equal(game.state.history.length, 1);
    assert.equal(snapshot(game, 1250).duck, 'd5');
    play(game, '2', 'move', 'e7e5@d6', 1300);
    const view = snapshot(game, 1300);
    assert.deepEqual(view.history, ['e4@d5', 'e5@d6']);
    assert.equal(view.turn, 'w');
    assert.equal(view.duck, 'd6');
    const review = importPosition(view.pgn, 'pgn');
    const first = review.root.children[0];
    assert.equal(first.children[0].duck, 'd6');
    assert.equal(playReviewMove(first, 'b8c6@d4').san, 'Nc6@d4');
    assert.deepEqual(importPosition(exportReview(review), 'pgn').root.children[0].children.map(move => move.duck), ['d6', 'd4']);
});

test('Duck Chess permits walking into attack and ends at king capture or no legal moves', () => {
    const game = match();
    game.state.variant = 'duck';
    game.state.startFen = '4k3/4R3/8/8/8/8/8/4K3 w - - 0 1';
    play(game, '2', 'accept', null, 1000);
    play(game, '1', 'move', 'e7e8', 1100);
    const view = snapshot(game, 1100);
    assert.equal(view.result, '1-0');
    assert.equal(importPosition(view.pgn, 'pgn').root.children[0].san, 'Rxe8');
    const position = variantPosition('duck', '7K/8/8/8/8/8/pp6/kp6 b - - 0 1', 'b3');
    assert.equal(position.variantOutcome().winner, 'black');
    const attacked = variantPosition('duck', '7K/8/8/8/8/1R6/8/k7 b - - 0 1');
    assert.equal(attacked.dests(0).has(1), true);
});

test('No Castling removes all imported rights while preserving normal king moves and PGN rules', () => {
    const game = match();
    game.state.variant = 'nocastling';
    game.state.startFen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    play(game, '2', 'accept', null, 1000);
    assert.throws(() => play(game, '1', 'move', 'O-O', 1100), /illegal/);
    assert.throws(() => play(game, '1', 'move', 'e1c1', 1100), /illegal/);
    play(game, '1', 'move', 'e1f1', 1200);
    const gameView = snapshot(game, 1200);
    const { root } = importPosition(gameView.pgn, 'pgn');
    assert.equal(root.rules, 'nocastling');
    assert.equal(root.fen.split(' ')[2], '-');
    assert.equal(root.children[0].fen, gameView.fen);
});

test('Torpedo tracks midfield en passant through live play, replay and PGN analysis', () => {
    const game = match();
    game.state.variant = 'torpedo';
    game.state.startFen = 'k7/8/3p4/8/4P3/8/8/4K3 w - - 0 1';
    play(game, '2', 'accept', null, 1000);
    play(game, '1', 'move', 'e4e6', 1100);
    const midfield = snapshot(game, 1100);
    assert.equal(midfield.fen.split(' ')[3], 'e5');
    const { root } = importPosition(midfield.pgn, 'pgn');
    assert.equal(playReviewMove(root.children[0], 'd6e5').fen.split(' ')[0], 'k7/8/8/4p3/8/8/8/4K3');
    play(game, '2', 'move', 'dxe5', 1200);
    assert.equal(snapshot(game, 1200).history[1], 'dxe5');
    const blocked = variantPosition('torpedo', 'k7/8/8/4n3/4P3/8/8/4K3 w - - 0 1');
    assert.equal(blocked.isLegal({from: 28, to: 44}), false);
});

test('Sideways Pawns preserves lateral notation and forbids leaving a king exposed', () => {
    const game = match();
    game.state.variant = 'sideways';
    game.state.startFen = 'k3r3/8/8/8/3PP3/8/8/4K3 w - - 0 1';
    play(game, '2', 'accept', null, 1000);
    assert.throws(() => play(game, '1', 'move', 'e4f4', 1100), /illegal/);
    assert.throws(() => play(game, '1', 'move', 'd4e4', 1100), /illegal/);
    play(game, '1', 'move', 'd4c4', 1200);
    const gameView = snapshot(game, 1200);
    assert.deepEqual(gameView.history, ['d4-c4']);
    const review = importPosition(gameView.pgn, 'pgn');
    assert.equal(review.root.children[0].fen, gameView.fen);
    assert.equal(importPosition(exportReview(review), 'pgn').root.children[0].san, 'd4-c4');
});

test('Chaturanga and Shatranj use alfils, ferzes, single-step pawns, and ferz-only promotion', () => {
    for (const variant of ['shatranj', 'chaturanga']) {
        const game = match();
        game.state.variant = variant;
        play(game, '2', 'accept', null, 1000);
        assert.throws(() => play(game, '1', 'move', 'd2d4', 1100), /illegal/);
        play(game, '1', 'move', 'Be3', 1200);
        const view = snapshot(game, 1200);
        assert.equal(view.history[0], 'Bc1-e3');
        const review = importPosition(view.pgn, 'pgn');
        assert.equal(review.root.children[0].fen, view.fen);
        const promotion = variantPosition(variant, 'k7/7P/8/8/8/8/8/3K1R2 w - - 0 1');
        assert.equal(promotion.isLegal({ from: 55, to: 63, promotion: 'queen' }), true);
        assert.equal(promotion.isLegal({ from: 55, to: 63, promotion: 'rook' }), false);
        const ferz = variantPosition(variant, 'k7/8/8/8/3Q4/8/8/4K3 w - - 0 1');
        assert.equal(ferz.dests(27).has(36), true);
        assert.equal(ferz.dests(27).has(45), false);
        const edge = variantPosition(variant, 'k7/8/8/8/8/8/1B6/4K3 w - - 0 1');
        assert.deepEqual([...edge.dests(9)], [27]);
    }
});

test('Shatranj handles a bare king, an immediate reply that bares both kings, and stalemate', () => {
    const bare = variantPosition('shatranj', 'k7/8/8/8/8/8/2q5/4K3 w - - 0 1');
    assert.deepEqual(bare.variantOutcome(), { winner: 'black', reason: 'bare king' });
    const recapture = variantPosition('shatranj', 'k7/8/8/8/8/8/5q2/4K3 w - - 0 1');
    assert.equal(recapture.variantOutcome(), undefined);
    recapture.play({ from: 4, to: 13 });
    assert.deepEqual(recapture.variantOutcome(), { winner: undefined, reason: 'bare kings' });
    const stalemate = variantPosition('chaturanga', 'k7/2K5/1Q6/8/8/8/8/8 b - - 0 1');
    assert.equal(stalemate.isCheck(), false);
    assert.deepEqual(stalemate.variantOutcome(), { winner: 'white', reason: 'stalemate' });
});

test('Hoppel-Poppel distinguishes quiet moves, captures, check and PGN replay', () => {
    const game = match();
    game.state.variant = 'hoppelpoppel';
    game.state.startFen = '7k/8/5p2/8/3N4/8/8/B3K3 w - - 0 1';
    play(game, '2', 'accept', null, 1000);
    assert.throws(() => play(game, '1', 'move', 'd4e5', 1100), /illegal/);
    play(game, '1', 'move', 'Nxf6', 1200);
    const view = snapshot(game, 1200);
    assert.match(view.history[0], /^Nd4xf6\+?$/);
    assert.equal(importPosition(view.pgn, 'pgn').root.children[0].fen, view.fen);
    const check = variantPosition('hoppelpoppel', '7k/8/5N2/8/8/8/8/4K3 b - - 0 1');
    assert.equal(check.isCheck(), true);
    const pinned = variantPosition('hoppelpoppel', 'k7/8/8/8/7n/8/5R2/4K3 w - - 0 1');
    assert.equal(pinned.isLegal({ from: 13, to: 21 }), false);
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
