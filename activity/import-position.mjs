import { Chess, castlingSide } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { PgnParser, startingPosition } from 'chessops/pgn';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import { makeSquare } from 'chessops/util';

export const MAX_POSITION_FILE = 128 * 1024;

function positionNode(chess) {
    return {
        fen: makeFen(chess.toSetup()), turn: chess.turn, moveNumber: chess.fullmoves, rules: chess.rules,
        check: chess.isCheck(), children: [],
    };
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
            const castle = castlingSide(next, move);
            const destination = castle ? (castle === 'h' ? 'g' : 'c') + (next.turn === 'white' ? '1' : '8') : makeSquare(move.to);
            const san = makeSanAndPlay(next, move);
            const node = { ...positionNode(next), san, lastMove: [makeSquare(move.from), destination] };
            target.children.push(node);
            if (child.children.length) pending.push({ source: child, position: next, target: node });
        }
    }
    return {
        root,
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
