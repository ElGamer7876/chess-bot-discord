import { normalizeMove } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import { isDrop } from 'chessops/types';
import { makeSquare, opposite, roleToChar } from 'chessops/util';
import { GameError } from './game.mjs';
import { moveSquares, parseVariantMove, variantPosition } from './variant-rules.mjs';

const boardSeats = [[0, 1], [3, 2]];
const team = seat => seat % 2;
const opening = 30_000;
const pocketRoles = ['pawn', 'knight', 'bishop', 'rook', 'queen'];
const activeSeat = (position, board) => boardSeats[board][position.turn === 'white' ? 0 : 1];

function startBughouse(state, now) {
    const fen = makeFen(variantPosition('crazyhouse').toSetup());
    state.boards = Array.from({length: 2}, () => ({ fen, turnAt: now, ply: 0 }));
}

function boardTimer(state, board, now) {
    const info = state.boards[board];
    const position = variantPosition('crazyhouse', info.fen);
    const seat = activeSeat(position, board);
    const openingTurn = info.ply < 2;
    const deadline = info.turnAt + (openingTurn ? opening : state.clocks[seat]);
    return { info, position, seat, openingTurn, deadline, milliseconds: Math.max(0, deadline - now) };
}

function finishBughouse(state, now, winner, reason, status = 'finished') {
    for (const index of [0, 1]) {
        const clock = boardTimer(state, index, now);
        if (!clock.openingTurn) state.clocks[clock.seat] = clock.milliseconds;
    }
    Object.assign(state, { status, winner, reason });
}

function expireBughouse(state, now) {
    const timers = [0, 1].map(board => boardTimer(state, board, now))
        .filter(clock => clock.deadline <= now).sort((a, b) => a.deadline - b.deadline);
    const [first, second] = timers;
    if (!first) return false;
    if (first.openingTurn) finishBughouse(state, first.deadline, null, 'opening timeout', 'cancelled');
    else {
        const tie = second?.deadline === first.deadline && team(first.seat) !== team(second.seat);
        finishBughouse(state, first.deadline, tie ? null : 1 - team(first.seat), tie ? 'simultaneous timeout' : 'timeout');
    }
    return true;
}

function resignBughouse(state, seat, now) {
    if (state.boards.some(board => board.ply < 2)) finishBughouse(state, now, null, 'opening resignation', 'cancelled');
    else finishBughouse(state, now, 1 - team(seat), 'resignation');
}

function bughouseEngineTurns(state) {
    return state.boards.map(({ fen, turnAt }, board) => ({
        board, fen, turnAt, uid: state.seats[boardSeats[board][fen.split(' ')[1] === 'w' ? 0 : 1]],
    })).filter(turn => state.engine.uids.includes(turn.uid)).sort((a, b) => a.turnAt - b.turnAt);
}

function isBughouseMate(position) {
    if (!position.isCheckmate()) return false;
    const withReserve = position.clone();
    withReserve.pockets[withReserve.turn].knight++;
    return withReserve.dropDests().isEmpty();
}

function capturedPiece(position, move) {
    if (isDrop(move) || position.board[position.turn].has(move.to)) return undefined;
    const target = position.board.get(move.to);
    if (target) return target.promoted ? 'pawn' : target.role;
    if (move.to === position.epSquare && position.board.pawn.has(move.from)) return 'pawn';
}

function makeBughouseMove(state, seat, input, now) {
    const board = Math.floor(seat / 2);
    const { info, position, seat: turn, openingTurn, milliseconds } = boardTimer(state, board, now);
    if (seat !== turn) throw new GameError('It is not your turn on this board.', 409);
    const notation = input.operation === 'drop' ?
        (typeof input.piece === 'string' && typeof input.to === 'string' ? input.piece + '@' + input.to : '') :
        typeof input.move === 'string' ? input.move : typeof input.from === 'string' && typeof input.to === 'string' ?
            input.from + input.to + (typeof input.promotion === 'string' ? input.promotion : '') : '';
    const parsed = parseVariantMove(position, notation.trim());
    if (!parsed || !position.isLegal(parsed) || (input.operation === 'drop' && !isDrop(parsed))) {
        throw new GameError('That move or drop is illegal on your board.');
    }
    const move = normalizeMove(position, parsed);
    const color = position.turn;
    const captured = capturedPiece(position, move);
    const squares = moveSquares(position, move);
    const notationBase = makeSanAndPlay(position, move).replace(/[+#]$/, '');
    if (captured) {
        position.pockets[color][captured]--;
        const teammate = state.boards[1 - board];
        const partnerPosition = variantPosition('crazyhouse', teammate.fen);
        partnerPosition.pockets[opposite(color)][captured]++;
        teammate.fen = makeFen(partnerPosition.toSetup());
    }
    if (!openingTurn) state.clocks[seat] = milliseconds + state.increment * 1000;
    const mate = isBughouseMate(position);
    const lastMove = { board, color: seat, san: notationBase + (mate ? '#' : position.isCheck() ? '+' : ''),
        squares, ...(captured && { passedPiece: captured }) };
    Object.assign(info, { fen: makeFen(position.toSetup()), turnAt: now, ply: info.ply + 1, lastMove });
    state.history.push(lastMove);
    if (mate) finishBughouse(state, now, team(seat), 'checkmate on board ' + (board === 0 ? 'A' : 'B'));
}

function bughouseView(state, viewer, now) {
    const clocks = state.clocks.slice();
    const boards = state.boards?.map((_, board) => {
        const { info, position, seat, openingTurn, deadline, milliseconds } = boardTimer(state, board, now);
        const active = state.status === 'active';
        if (active && !openingTurn) clocks[seat] = milliseconds;
        const moves = {};
        const drops = {};
        if (active && viewer === seat) {
            for (const [from, squares] of position.allDests()) {
                const targets = [...squares].map(to => moveSquares(position, { from, to })[1]);
                if (targets.length) moves[makeSquare(from)] = targets;
            }
            for (const role of pocketRoles) {
                if (!position.pockets[position.turn][role]) continue;
                const squares = [...position.dropDests()].filter(to => position.isLegal({ role, to }));
                if (squares.length) drops[roleToChar(role)] = squares.map(makeSquare);
            }
        }
        return { fen: info.fen, lastMove: info.lastMove?.squares, seats: boardSeats[board], turn: seat, check: position.isCheck(),
            openingDeadline: active && openingTurn ? deadline : null, moves, drops, pockets: position.pockets };
    });
    return { boards, clocks };
}

export { startBughouse, expireBughouse, resignBughouse, makeBughouseMove, bughouseView, bughouseEngineTurns };
