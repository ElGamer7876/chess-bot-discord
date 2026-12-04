import { Chessground } from '@lichess-org/chessground';
import { Chess, castlingSide } from 'chessops/chess';
import { Antichess } from 'chessops/variant';
import { chessgroundDests } from 'chessops/compat';
import { makeFen, parseFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import { makeSquare } from 'chessops/util';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';

export function boardSettings(fen, enabled, variant) {
    const rules = variant === 'giveaway' ? Antichess : Chess;
    const position = rules.fromSetup(parseFen(fen).unwrap()).unwrap();
    return {
        turnColor: position.turn,
        check: position.isCheck(),
        movable: {
            color: enabled ? position.turn : undefined,
            free: false,
            dests: enabled ? chessgroundDests(position) : new Map(),
        },
        draggable: { enabled },
        selectable: { enabled },
    };
}

export function reviewPosition(history, ply, variant) {
    const chess = variant === 'giveaway' ? Antichess.default() : Chess.default();
    let lastMove = null;
    for (const san of history.slice(0, ply)) {
        const move = parseSan(chess, san);
        if (!move) throw new Error('Invalid move history.');
        const castle = castlingSide(chess, move);
        const target = castle ? (castle === 'h' ? 'g' : 'c') + (chess.turn === 'white' ? '1' : '8') : makeSquare(move.to);
        lastMove = [makeSquare(move.from), target];
        chess.play(move);
    }
    return { fen: makeFen(chess.toSetup()), lastMove };
}

export { Chessground };
export { importPosition, playReviewMove, newReview, exportReview, MAX_POSITION_FILE } from './import-position.mjs';
