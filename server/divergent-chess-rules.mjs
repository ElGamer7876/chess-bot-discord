import { bishopAttacks, kingAttacks, knightAttacks } from 'chessops/attacks';
import { Castles, pseudoDests } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import { isDrop } from 'chessops/types';
import { opposite, squareFile, squareRank } from 'chessops/util';
import { ChessVariant } from './chess-variant-rules.mjs';

const ferzAttacks = square => kingAttacks(square).intersect(bishopAttacks(square, SquareSet.empty()));
function alfilAttacks(square) {
    const rank = squareRank(square);
    let ranks = SquareSet.empty();
    if (rank <= 5) ranks = ranks.union(SquareSet.fromRank(rank + 2));
    if (rank >= 2) ranks = ranks.union(SquareSet.fromRank(rank - 2));
    return bishopAttacks(square, SquareSet.empty()).intersect(ranks);
}

class DivergentChess extends ChessVariant {
    dests(from, ctx = this.ctx()) {
        const piece = this.board.get(from);
        if (!piece || piece.color !== this.turn || ctx.variantEnd) return SquareSet.empty();
        const destinations = this.pseudoVariantDests(from, piece.role, ctx).diff(this.board.pieces(opposite(this.turn), 'king'));
        let legal = SquareSet.empty();
        for (const to of destinations) {
            if (piece.role === 'king' && this.board[this.turn].has(to)) {
                legal = legal.with(to); // pseudoDests already tested the castling path and destination.
                continue;
            }
            const king = piece.role === 'king' ? to : ctx.king;
            if (king === undefined) continue;
            const capture = piece.role === 'pawn' && to === this.epSquare && squareFile(from) !== squareFile(to) ?
                to + (this.turn === 'white' ? -8 : 8) : to;
            const occupied = this.board.occupied.without(from).without(capture).with(to);
            if (this.kingAttackers(king, opposite(this.turn), occupied).without(capture).isEmpty()) legal = legal.with(to);
        }
        return legal;
    }

    hasInsufficientMaterial(color) {
        return this.board[color].diff(this.board.king).isEmpty();
    }
}

class HistoricalChess extends DivergentChess {
    reset() {
        this.setupUnchecked(parseFen('rnbkqbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBKQBNR w - - 0 1').unwrap());
    }

    setupUnchecked(setup) {
        super.setupUnchecked(setup);
        this.castles = Castles.empty();
        this.epSquare = undefined;
    }

    kingAttackers(square, attacker, occupied) {
        return super.kingAttackers(square, attacker, occupied).diff(this.board.queen.union(this.board.bishop))
            .union(ferzAttacks(square).intersect(this.board.queen))
            .union(alfilAttacks(square).intersect(this.board.bishop))
            .intersect(this.board[attacker]).intersect(occupied);
    }

    pseudoVariantDests(from, role, ctx) {
        if (role === 'queen') return ferzAttacks(from).diff(this.board[this.turn]);
        if (role === 'bishop') return alfilAttacks(from).diff(this.board[this.turn]);
        const standard = pseudoDests(this, from, ctx);
        const doubleStep = from + (this.turn === 'white' ? 16 : -16);
        return role === 'pawn' && doubleStep >= 0 && doubleStep < 64 ? standard.without(doubleStep) : standard;
    }

    isLegal(move, ctx) {
        return (isDrop(move) || !move.promotion || move.promotion === 'queen') && super.isLegal(move, ctx);
    }

    variantOutcome(ctx = this.ctx()) {
        if (this.isStalemate(ctx)) return { winner: opposite(this.turn), reason: 'stalemate' };
    }
}

export class Shatranj extends HistoricalChess {
    constructor() {
        super('shatranj');
    }

    variantOutcome(ctx = this.ctx()) {
        const opponent = opposite(this.turn);
        if (this.hasInsufficientMaterial(this.turn)) {
            if (this.hasInsufficientMaterial(opponent)) return { winner: undefined, reason: 'bare kings' };
            const material = this.board[opponent].diff(this.board.king);
            const lastPiece = material.singleSquare();
            if (lastPiece === undefined || ctx.king === undefined || !this.dests(ctx.king, ctx).has(lastPiece)) {
                return { winner: opponent, reason: 'bare king' };
            }
        }
        return super.variantOutcome(ctx);
    }
}

export class Chaturanga extends HistoricalChess {
    constructor() {
        super('chaturanga');
    }

}

export class HoppelPoppel extends DivergentChess {
    constructor() {
        super('hoppelpoppel');
    }

    kingAttackers(square, attacker, occupied) {
        return super.kingAttackers(square, attacker, occupied).diff(this.board.knight.union(this.board.bishop))
            .union(bishopAttacks(square, occupied).intersect(this.board.knight))
            .union(knightAttacks(square).intersect(this.board.bishop))
            .intersect(this.board[attacker]).intersect(occupied);
    }

    pseudoVariantDests(from, role, ctx) {
        if (role !== 'knight' && role !== 'bishop') return pseudoDests(this, from, ctx);
        const diagonal = bishopAttacks(from, this.board.occupied);
        const jump = knightAttacks(from);
        const quiet = role === 'knight' ? jump : diagonal;
        const capture = role === 'knight' ? diagonal : jump;
        return quiet.diff(this.board.occupied).union(capture.intersect(this.board[opposite(this.turn)]));
    }
}
