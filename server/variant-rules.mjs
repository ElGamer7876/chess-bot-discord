import { parseFen } from 'chessops/fen';
import { isDrop } from 'chessops/types';
import { makeSquare } from 'chessops/util';
import { castlingSide } from 'chessops/chess';
import { defaultPosition, setupPosition } from 'chessops/variant';
import { variants } from '../public/variants.mjs';
import { DuckPosition } from './duck-rules.mjs';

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
    const rules = variants[variant].rules;
    return fen ? setupPosition(rules, parseFen(fen).unwrap()).unwrap() : defaultPosition(rules);
}

export function moveSquares(chess, move) {
    if (isDrop(move)) return [makeSquare(move.to)];
    const castle = castlingSide(chess, move);
    const to = castle ? (castle === 'h' ? 'g' : 'c') + (chess.turn === 'white' ? '1' : '8') : makeSquare(move.to);
    return [makeSquare(move.from), to];
}
