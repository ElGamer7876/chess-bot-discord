import { Chessground } from '@lichess-org/chessground';
import { chessgroundDests } from 'chessops/compat';
import { makeFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import { makeSquare } from 'chessops/util';
import { playDuckTurn, prepareDuckMove } from '../server/duck-rules.mjs';
import { moveSquares, variantPosition } from '../server/variant-rules.mjs';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';

export function boardSettings(fen, enabled, variant, duck) {
    let position;
    try {
        position = variantPosition(variant, fen, duck);
    } catch (error) {
        if (enabled) throw error;
    }
    return {
        turnColor: position?.turn || (fen.split(' ')[1] === 'b' ? 'black' : 'white'),
        check: position?.isCheck() || false,
        movable: {
            color: enabled ? position.turn : undefined,
            free: false,
            dests: enabled ? chessgroundDests(position) : new Map(),
        },
        draggable: { enabled },
        selectable: { enabled },
    };
}

export function previewDuckMove(fen, duck, notation) {
    return prepareDuckMove(variantPosition('duck', fen, duck), notation);
}

export function duckDrawable(square) {
    return { enabled: false, autoShapes: square ? [{
        orig: square,
        customSvg: { html: '<text x="50" y="73" text-anchor="middle" font-size="70">🦆</text>' },
    }] : [] };
}

export function reviewPosition(history, ply, variant, startFen) {
    let chess = variantPosition(variant, startFen);
    let lastMove = null;
    for (const san of history.slice(0, ply)) {
        if (variant === 'duck') {
            const turn = playDuckTurn(chess, san);
            lastMove = moveSquares(chess, turn.move);
            chess = turn.next;
            continue;
        }
        const move = parseSan(chess, san);
        if (!move) throw new Error('Invalid move history.');
        lastMove = moveSquares(chess, move);
        chess.play(move);
    }
    return { fen: makeFen(chess.toSetup()), lastMove, duck: chess.duck === undefined ? null : makeSquare(chess.duck) };
}

export { Chessground };
export { importPosition, playReviewMove, newReview, exportReview, MAX_POSITION_FILE } from './import-position.mjs';
