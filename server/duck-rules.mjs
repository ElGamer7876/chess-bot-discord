import { Position, normalizeMove, pseudoDests } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import { isDrop } from 'chessops/types';
import { makeSquare, opposite, parseSquare, parseUci } from 'chessops/util';

export class DuckPosition extends Position {
    constructor() {
        super('duck');
    }

    static from(fen, duck) {
        const position = new DuckPosition();
        if (fen) position.setupUnchecked(parseFen(fen).unwrap());
        else position.reset();
        position.duck = duck == null ? undefined : parseSquare(duck);
        if (duck != null && (position.duck === undefined || position.board.occupied.has(position.duck))) {
            throw new Error('The duck must occupy an empty square.');
        }
        return position;
    }

    clone() {
        const copy = super.clone();
        copy.duck = this.duck;
        return copy;
    }

    kingAttackers() {
        return SquareSet.empty();
    }

    dests(square, ctx = this.ctx()) {
        if (this.duck === undefined) return pseudoDests(this, square, ctx);
        const occupied = this.board.occupied;
        this.board.occupied = occupied.with(this.duck);
        try {
            return pseudoDests(this, square, ctx).without(this.duck);
        } finally {
            this.board.occupied = occupied;
        }
    }

    hasInsufficientMaterial() {
        return false;
    }

    isVariantEnd() {
        return this.board.king.size() < 2;
    }

    variantOutcome() {
        if (this.isVariantEnd()) return { winner: opposite(this.turn) };
        if (!this.hasDests()) return { winner: this.turn };
    }
}

export function prepareDuckMove(position, notation) {
    const input = notation.trim().replace(/^0-0(?:-0)?/, value => value.replaceAll('0', 'O'));
    const parsed = parseUci(input.toLowerCase()) || parseSan(position, input);
    if (!parsed || isDrop(parsed) || !position.isLegal(parsed)) throw new Error('That piece move is illegal.');
    const move = normalizeMove(position, parsed);
    const next = position.clone();
    const san = makeSanAndPlay(next, move).replace(/[+#]$/, '');
    const placements = next.isVariantEnd() ? [] : [...next.board.occupied.complement()]
        .filter(square => square !== next.duck).map(makeSquare);
    return { next, move, san, placements, fen: makeFen(next.toSetup()) };
}

export function playDuckTurn(position, notation) {
    const [pieceMove, duck, ...additional] = notation.split('@');
    if (additional.length) throw new Error('Use move@square, for example e2e4@d5.');
    const prepared = prepareDuckMove(position, pieceMove);
    if (prepared.next.isVariantEnd()) {
        if (duck !== undefined) throw new Error('Capturing the king ends the game before the duck moves.');
        return { ...prepared, recorded: prepared.san };
    }
    const target = duck?.toLowerCase();
    if (!prepared.placements.includes(target)) throw new Error('Move the duck to a different empty square, for example e2e4@d5.');
    prepared.next.duck = parseSquare(target);
    return { ...prepared, recorded: prepared.san + '@' + target };
}
