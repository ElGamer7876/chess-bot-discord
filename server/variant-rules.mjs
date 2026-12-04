import { parseFen } from 'chessops/fen';
import { makeVariant } from 'chessops/pgn';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import { isDrop } from 'chessops/types';
import { charToRole, makeSquare, makeUci, parseSquare, parseUci, squareRank } from 'chessops/util';
import { castlingSide } from 'chessops/chess';
import { defaultPosition, setupPosition } from 'chessops/variant';
import { variants } from '../public/variants.mjs';
import { DuckPosition } from './duck-rules.mjs';
import { NoCastling, SidewaysPawns, Torpedo } from './chess-variant-rules.mjs';
import { Chaturanga, HoppelPoppel, Shatranj } from './divergent-chess-rules.mjs';

const customPositions = {
    nocastling: NoCastling, sideways: SidewaysPawns, torpedo: Torpedo,
    chaturanga: Chaturanga, shatranj: Shatranj, hoppelpoppel: HoppelPoppel,
};
const divergentPieces = {
    chaturanga: ['bishop', 'queen'], shatranj: ['bishop', 'queen'], hoppelpoppel: ['bishop', 'knight'],
};

export function pgnVariant(variant, rules) {
    return variants[variant]?.pgn || makeVariant(rules);
}

export function customPgnVariant(name) {
    if (/^duck chess$/i.test(name)) return 'duck';
    return ['duck', ...Object.keys(customPositions)].find(key => variants[key].pgn.toLowerCase() === name.toLowerCase());
}

export function chess960Fen(index) {
    if (!Number.isInteger(index) || index < 0 || index >= 960) throw new RangeError('Choose a Chess960 number from 0 to 959.');
    const rank = Array(8).fill('');
    rank[(index % 4) * 2 + 1] = 'b';
    rank[(Math.floor(index / 4) % 4) * 2] = 'b';
    const free = () => rank.flatMap((piece, file) => piece ? [] : [file]);
    rank[free()[Math.floor(index / 16) % 6]] = 'q';
    const slots = free();
    const pairs = slots.flatMap((file, at) => slots.slice(at + 1).map(other => [file, other]));
    for (const file of pairs[Math.floor(index / 96)]) rank[file] = 'n';
    free().forEach((file, at) => { rank[file] = 'rkr'[at]; });
    const black = rank.join('');
    return black + '/pppppppp/8/8/8/8/PPPPPPPP/' + black.toUpperCase() + ' w KQkq - 0 1';
}

export function variantPosition(variant = 'standard', fen, duck) {
    if (variant === 'duck') return DuckPosition.from(fen, duck);
    const custom = customPositions[variant];
    if (custom) return custom.fromSetup(fen ? parseFen(fen).unwrap() : undefined).unwrap();
    const rules = variants[variant].rules;
    return fen ? setupPosition(rules, parseFen(fen).unwrap()).unwrap() : defaultPosition(rules);
}

export function parseVariantMove(chess, notation) {
    const coordinates = notation.toLowerCase().replace(/^([a-h][1-8])-([a-h][1-8])/, '$1$2').replace(/[+#]$/, '');
    const move = parseUci(coordinates);
    if (move) return move;
    if (divergentPieces[chess.rules]) {
        const parts = /^([NBQ])([a-h]?)([1-8]?)([-x]?)([a-h][1-8])[+#]?$/.exec(notation);
        if (parts) {
            const [, piece, file, rank, capture, target] = parts;
            const role = charToRole(piece);
            if (divergentPieces[chess.rules].includes(role)) {
                const to = parseSquare(target);
                if ((capture === 'x') !== chess.board.occupied.has(to)) return undefined;
                const ctx = chess.ctx();
                const candidates = [...chess.board.pieces(chess.turn, role)].filter(from => {
                    const name = makeSquare(from);
                    return (!file || file === name[0]) && (!rank || rank === name[1]) && chess.dests(from, ctx).has(to);
                });
                return candidates.length === 1 ? { from: candidates[0], to } : undefined;
            }
        }
    }
    return parseSan(chess, notation);
}

export function recordVariantMove(chess, move) {
    const role = isDrop(move) ? undefined : chess.board.getRole(move.from);
    const divergent = divergentPieces[chess.rules]?.includes(role);
    const prefix = divergent ? { queen: 'Q', bishop: 'B', knight: 'N' }[role] : '';
    const separator = divergent && chess.board.occupied.has(move.to) ? 'x' : '-';
    const lateralPawn = chess.rules === 'sideways' && !isDrop(move) &&
        chess.board.pawn.has(move.from) && squareRank(move.from) === squareRank(move.to);
    const san = makeSanAndPlay(chess, move);
    if (!lateralPawn && !divergent) return san;
    const coordinate = makeUci(move);
    return prefix + coordinate.slice(0, 2) + separator + coordinate.slice(2) + (san.match(/[+#]$/)?.[0] || '');
}

export function moveSquares(chess, move) {
    if (isDrop(move)) return [makeSquare(move.to)];
    const castle = castlingSide(chess, move);
    const to = castle ? (castle === 'h' ? 'g' : 'c') + (chess.turn === 'white' ? '1' : '8') : makeSquare(move.to);
    return [makeSquare(move.from), to];
}
