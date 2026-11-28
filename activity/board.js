import { Chessground } from '@lichess-org/chessground';
import { Chess } from 'chessops/chess';
import { chessgroundDests } from 'chessops/compat';
import { parseFen } from 'chessops/fen';
import { parseSquare } from 'chessops/util';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';

export function boardSettings(fen, enabled) {
    const position = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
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

export function isPromotion(fen, from, to) {
    const position = parseFen(fen).unwrap();
    return (to[1] === '1' || to[1] === '8') && position.board.getRole(parseSquare(from)) === 'pawn';
}

export { Chessground };
