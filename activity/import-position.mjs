import { Chess, normalizeMove } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { ChildNode, Node, PgnParser, makePgn, startingPosition } from 'chessops/pgn';
import { makeSquare } from 'chessops/util';
import { customPgnVariant, moveSquares, parseVariantMove, pgnVariant, recordVariantMove, variantPosition } from '../server/variant-rules.mjs';
import { DuckPosition, playDuckTurn } from '../server/duck-rules.mjs';
import { variants } from '../public/variants.mjs';

export const MAX_POSITION_FILE = 128 * 1024;

function positionNode(chess) {
    return {
        fen: makeFen(chess.toSetup()), turn: chess.turn, moveNumber: chess.fullmoves, rules: chess.rules,
        check: chess.isCheck(), children: [], pockets: chess.pockets, dropSquares: [...chess.dropDests()].map(makeSquare),
        duck: chess.duck === undefined ? null : makeSquare(chess.duck),
    };
}

function followMove(chess, move, annotations) {
    const lastMove = moveSquares(chess, move);
    const san = recordVariantMove(chess, normalizeMove(chess, move));
    return { ...positionNode(chess), san, lastMove, annotations };
}

function followDuckTurn(chess, notation, annotations) {
    const turn = playDuckTurn(chess, notation);
    const node = { ...positionNode(turn.next), san: turn.recorded, lastMove: moveSquares(chess, turn.move), annotations };
    return { node, next: turn.next };
}

export function playReviewMove(current, notation) {
    const input = notation.trim().replace(/^0-0(?:-0)?/, castle => castle.replaceAll('0', 'O'));
    let node;
    if (current.rules === 'duck') {
        ({ node } = followDuckTurn(DuckPosition.from(current.fen, current.duck), input));
    } else {
        const variant = Object.keys(variants).find(key => variants[key].rules === current.rules);
        const chess = variantPosition(variant, current.fen);
        const move = parseVariantMove(chess, input);
        if (!move || !chess.isLegal(move)) throw new Error('That move is illegal in this position.');
        node = followMove(chess, move);
    }
    const existing = current.children.find(child => child.san === node.san);
    if (existing) return existing;
    current.children.push(node);
    return node;
}

export function newReview() {
    return { root: positionNode(Chess.default()), result: '*' };
}

export function exportReview(review) {
    const { root, comments } = review;
    const headers = new Map(review.headers);
    if (!root.children.length || root.fen !== newReview().root.fen || root.rules !== 'chess') {
        headers.set('FEN', root.fen);
        headers.set('SetUp', '1');
    }
    const variant = pgnVariant(root.rules, root.rules);
    if (variant) headers.set('Variant', variant);
    const moves = new Node();
    const pending = [[root, moves]];
    while (pending.length) {
        const [source, target] = pending.pop();
        for (const child of source.children) {
            const annotations = { ...child.annotations, san: child.san };
            if (root.rules === 'duck') {
                const [san, duck] = child.san.split('@');
                annotations.san = san;
                if (duck && !annotations.comments?.some(comment => /\[%duck [a-h][1-8]\]/i.test(comment))) {
                    annotations.comments = [...(annotations.comments || []), '[%duck ' + duck + ']'];
                }
            }
            const exported = new ChildNode(annotations);
            target.children.push(exported);
            pending.push([child, exported]);
        }
    }
    return makePgn({ headers, moves, comments });
}

function importFen(text) {
    const setup = parseFen(text).unwrap(undefined, () => { throw new Error('Enter a valid FEN position.'); });
    return Chess.fromSetup(setup).unwrap(undefined, () => { throw new Error('The FEN does not describe a legal chess position.'); });
}

function importPgn(text) {
    const games = [];
    const parser = new PgnParser((game, error) => {
        if (error) throw new Error('That PGN exceeds the review limit.');
        games.push(game);
    }, () => new Map());
    parser.parse(text, { stream: false });
    if (games.length !== 1) throw new Error(games.length ? 'Import one PGN game at a time.' : 'Enter a PGN game.');
    const game = games[0];
    if (!game.moves.children.length && !game.headers.has('FEN')) throw new Error('The PGN has no playable moves or starting position.');
    const customVariant = customPgnVariant(game.headers.get('Variant') || '');
    const duckGame = customVariant === 'duck';
    const chess = customVariant ? variantPosition(customVariant, game.headers.get('FEN')) :
        startingPosition(game.headers).unwrap(undefined, () => { throw new Error('The PGN has an invalid starting position or variant.'); });
    if (!Object.values(variants).some(variant => variant.rules === chess.rules)) throw new Error('This PGN variant is not supported.');
    const root = positionNode(chess);
    const pending = [{ source: game.moves, position: chess, target: root }];
    let moves = 0;
    while (pending.length) {
        const { source, position, target } = pending.pop();
        for (const child of source.children) {
            if (++moves > 3000) throw new Error('Import up to 3,000 moves, including variations.');
            let next;
            let node;
            if (duckGame) {
                const duck = child.data.comments?.join(' ').match(/\[%duck ([a-h][1-8])\]/i)?.[1];
                ({ next, node } = followDuckTurn(position, child.data.san + (duck ? '@' + duck : ''), child.data));
            } else {
                next = position.clone();
                const move = parseVariantMove(next, child.data.san);
                if (!move || !next.isLegal(move)) throw new Error('Illegal move ' + child.data.san + ' at move ' + next.fullmoves + '.');
                node = followMove(next, move, child.data);
            }
            target.children.push(node);
            if (child.children.length) pending.push({ source: child, position: next, target: node });
        }
    }
    return {
        root,
        headers: game.headers,
        comments: game.comments,
        players: [game.headers.get('White'), game.headers.get('Black')],
        result: game.headers.get('Result') || '*',
        variant: customVariant || (/960|fischer/i.test(game.headers.get('Variant') || '') ? 'chess960' : undefined),
    };
}

export function importPosition(text, format) {
    const content = text.trim();
    if (!content) throw new Error('Enter a FEN position or paste a PGN game.');
    if (new TextEncoder().encode(content).byteLength > MAX_POSITION_FILE) throw new Error('Import up to 128 KB.');
    if (format === 'fen') return { root: positionNode(importFen(content)) };
    if (format === 'pgn') return importPgn(content);
    throw new Error('Choose PGN or FEN.');
}
