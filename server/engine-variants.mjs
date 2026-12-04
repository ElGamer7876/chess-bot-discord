import { makeFen } from 'chessops/fen';
import { makeSquare } from 'chessops/util';
import { playDuckTurn } from './duck-rules.mjs';
import { parseVariantMove } from './variant-rules.mjs';

export const fairyVariants = Object.freeze({
    crazyhouse: 'crazyhouse',
    kingofthehill: 'kingofthehill',
    '3check': '3check',
    giveaway: 'antichess',
    atomic: 'atomic',
    horde: 'horde',
    racingkings: 'racingkings',
    duck: 'duck',
    nocastling: 'nocastle',
    torpedo: 'torpedo',
    sideways: 'pawnsideways',
    shatranj: 'shatranj',
    chaturanga: 'chaturanga',
    hoppelpoppel: 'hoppelpoppel',
});

export function engineFen(position, variant) {
    const fen = makeFen(position.toSetup());
    if (variant !== 'duck' || position.duck === undefined) return fen;
    const [board, ...fields] = fen.split(' ');
    const ranks = board.split('/');
    const square = makeSquare(position.duck);
    const rank = 8 - Number(square[1]);
    const file = square.charCodeAt(0) - 97;
    const expanded = ranks[rank].replace(/[1-8]/g, empty => '.'.repeat(Number(empty)));
    ranks[rank] = (expanded.slice(0, file) + '*' + expanded.slice(file + 1))
        .replace(/\.+/g, empty => String(empty.length));
    return [ranks.join('/'), ...fields].join(' ');
}

export function normalizeEngineMove(raw, variant) {
    const duck = variant === 'duck' && /^([a-h][1-8][a-h][1-8][qrbn]?),[a-h][1-8]([a-h][1-8])$/i.exec(raw);
    if (duck) return duck[1].toLowerCase() + '@' + duck[2].toLowerCase();
    if (/^[pnbrq]@[a-h][1-8]$/i.test(raw)) return raw[0].toUpperCase() + raw.slice(1).toLowerCase();
    return /^[a-h][1-8][a-h][1-8][qrbnk]?$/i.test(raw) ? raw.toLowerCase() : null;
}

export function legalEngineMove(position, variant, move) {
    if (!move) return null;
    if (variant === 'duck') {
        try {
            const turn = playDuckTurn(position, move);
            return turn.next.isVariantEnd() ? move.split('@')[0] : move;
        } catch {
            const capture = move.split('@')[0];
            try {
                return playDuckTurn(position, capture).next.isVariantEnd() ? capture : null;
            } catch {
                return null;
            }
        }
    }
    const parsed = parseVariantMove(position, move);
    return parsed && position.isLegal(parsed) ? move : null;
}
