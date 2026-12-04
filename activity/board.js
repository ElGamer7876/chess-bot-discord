import { Chessground } from '@lichess-org/chessground';
import { chessgroundDests } from 'chessops/compat';
import { makeFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import { moveSquares, variantPosition } from '../server/variant-rules.mjs';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';

export function boardSettings(fen, enabled, variant) {
    let position;
    try {
        position = variantPosition(variant, fen);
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

export function reviewPosition(history, ply, variant, startFen) {
    const chess = variantPosition(variant, startFen);
    let lastMove = null;
    for (const san of history.slice(0, ply)) {
        const move = parseSan(chess, san);
        if (!move) throw new Error('Invalid move history.');
        lastMove = moveSquares(chess, move);
        chess.play(move);
    }
    return { fen: makeFen(chess.toSetup()), lastMove };
}

export { Chessground };
export { importPosition, playReviewMove, newReview, exportReview, MAX_POSITION_FILE } from './import-position.mjs';
