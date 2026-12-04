import { Chess, castlingSide, normalizeMove } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { ChildNode, Node, PgnParser, makePgn, startingPosition } from 'chessops/pgn';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import { makeSquare, parseUci } from 'chessops/util';
import { Antichess } from 'chessops/variant';

export const MAX_POSITION_FILE = 128 * 1024;

function positionNode(chess) {
    return {
        fen: makeFen(chess.toSetup()), turn: chess.turn, moveNumber: chess.fullmoves, rules: chess.rules,
        check: chess.isCheck(), children: [],
    };
}

function followMove(chess, move, annotations) {
    const castle = castlingSide(chess, move);
    const destination = castle ? (castle === 'h' ? 'g' : 'c') + (chess.turn === 'white' ? '1' : '8') : makeSquare(move.to);
    const san = makeSanAndPlay(chess, normalizeMove(chess, move));
    return { ...positionNode(chess), san, lastMove: [makeSquare(move.from), destination], annotations };
}

export function playReviewMove(current, notation) {
    const rules = current.rules === 'antichess' ? Antichess : Chess;
    const chess = rules.fromSetup(parseFen(current.fen).unwrap()).unwrap();
    const input = notation.trim().replace(/^0-0(?:-0)?/, castle => castle.replaceAll('0', 'O'));
    const move = parseUci(input.toLowerCase()) || parseSan(chess, input);
    if (!move || !chess.isLegal(move)) throw new Error('That move is illegal in this position.');
    const node = followMove(chess, move);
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
    if (root.rules === 'antichess') headers.set('Variant', 'Antichess');
    const moves = new Node();
    const pending = [[root, moves]];
    while (pending.length) {
        const [source, target] = pending.pop();
        for (const child of source.children) {
            const exported = new ChildNode({ ...child.annotations, san: child.san });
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
    const chess = startingPosition(game.headers).unwrap(undefined, () => { throw new Error('The PGN has an invalid starting position or variant.'); });
    if (!['chess', 'antichess'].includes(chess.rules)) throw new Error('Import a standard chess or Giveaway game.');
    const root = positionNode(chess);
    const pending = [{ source: game.moves, position: chess, target: root }];
    let moves = 0;
    while (pending.length) {
        const { source, position, target } = pending.pop();
        for (const child of source.children) {
            if (++moves > 3000) throw new Error('Import up to 3,000 moves, including variations.');
            const next = position.clone();
            const move = parseSan(next, child.data.san);
            if (!move) throw new Error('Illegal move ' + child.data.san + ' at move ' + next.fullmoves + '.');
            const node = followMove(next, move, child.data);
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
