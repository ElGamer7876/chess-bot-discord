import { Castles, Position } from 'chessops/chess';
import { isDrop } from 'chessops/types';
import { opposite, squareFile, squareRank } from 'chessops/util';

export class ChessVariant extends Position {
    static fromSetup(setup) {
        const position = new this();
        if (setup) position.setupUnchecked(setup);
        else position.reset();
        return position.validate().map(() => position);
    }

    addEmptyPawnMove(dests, from, to, ctx) {
        if (ctx.king === undefined || this.board.occupied.has(to)) return dests;
        const occupied = this.board.occupied.without(from).with(to);
        return this.kingAttackers(ctx.king, opposite(this.turn), occupied).isEmpty() ? dests.with(to) : dests;
    }
}

export class NoCastling extends ChessVariant {
    constructor() {
        super('nocastling');
    }

    reset() {
        super.reset();
        this.castles = Castles.empty();
    }

    setupUnchecked(setup) {
        super.setupUnchecked(setup);
        this.castles = Castles.empty();
    }
}

export class Torpedo extends ChessVariant {
    constructor() {
        super('torpedo');
    }

    setupUnchecked(setup) {
        super.setupUnchecked(setup);
        const target = setup.epSquare;
        if (target === undefined || squareRank(target) < 1 || squareRank(target) > 6) return;
        const delta = this.turn === 'white' ? 8 : -8;
        if (!this.board.occupied.has(target) && !this.board.occupied.has(target + delta) &&
            this.board.pieces(opposite(this.turn), 'pawn').has(target - delta)) this.epSquare = target;
    }

    dests(from, ctx = this.ctx()) {
        const dests = super.dests(from, ctx);
        if (!this.board.pieces(this.turn, 'pawn').has(from)) return dests;
        const delta = this.turn === 'white' ? 8 : -8;
        const first = from + delta;
        const second = first + delta;
        if (second < 0 || second >= 64 || this.board.occupied.has(first)) return dests;
        return this.addEmptyPawnMove(dests, from, second, ctx);
    }

    play(move) {
        super.play(move);
        if (!isDrop(move) && move.promotion) this.epSquare = undefined;
    }
}

export class SidewaysPawns extends ChessVariant {
    constructor() {
        super('sideways');
    }

    dests(from, ctx = this.ctx()) {
        let dests = super.dests(from, ctx);
        if (!this.board.pieces(this.turn, 'pawn').has(from)) return dests;
        const file = squareFile(from);
        if (file > 0) dests = this.addEmptyPawnMove(dests, from, from - 1, ctx);
        if (file < 7) dests = this.addEmptyPawnMove(dests, from, from + 1, ctx);
        return dests;
    }
}
