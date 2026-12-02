const { randomBytes } = require('node:crypto');
const { db, transaction } = require('./store.cjs');
const { GameError } = require('./game.mjs');
const { colors, squareName, parseSquare, newPosition, inCheck, legalMoves, applyMove, repetitionKey } = require('./four-player-rules.cjs');

const openingMs = 30_000;
const roomLifetime = 24 * 60 * 60 * 1000;
const controls = { '3+2': [3, 2], '5+2': [5, 2], '10+5': [10, 5] };

function finish(state, winner, reason) {
    state.status = reason === 'opening timeout' || reason === 'opening resignation' ? 'cancelled' : 'finished';
    state.winner = winner;
    state.reason = reason;
}

function expire(state, now) {
    if (state.status === 'waiting' && now - state.createdAt >= roomLifetime) {
        state.status = 'cancelled';
        state.reason = 'invitation expired';
        return true;
    }
    if (state.status !== 'active') return false;
    const { turn } = state.position;
    const elapsed = now - state.startedTurnAt;
    if (state.history.length < 4 && elapsed >= openingMs) finish(state, null, 'opening timeout');
    else if (state.history.length >= 4 && elapsed >= state.clocks[turn]) {
        state.clocks[turn] = 0;
        finish(state, 1 - turn % 2, 'timeout');
    } else return false;
    return true;
}

function makeMove(state, input, now) {
    const { position } = state;
    const from = parseSquare(input.from);
    const to = parseSquare(input.to);
    const move = from >= 0 && to >= 0 && [...legalMoves(position, from)].find(candidate =>
        candidate.to === to && candidate.promotion === input.promotion);
    if (!move) throw new GameError('That move is illegal.');
    const { turn } = position;
    if (state.history.length >= 4) state.clocks[turn] += state.increment * 1000 - (now - state.startedTurnAt);
    const next = state.position = applyMove(position, move);
    state.startedTurnAt = now;
    const record = { from: input.from, to: input.to, color: turn, promotion: move.promotion };
    state.history.push(record);
    if (!legalMoves(next).next().value) {
        const checked = inCheck(next, next.turn);
        finish(state, checked ? 1 - next.turn % 2 : null, checked ? 'checkmate' : 'stalemate');
        return;
    }
    if (next.halfmoves === 0) state.repetitions = {};
    const key = repetitionKey(next);
    state.repetitions[key] = (state.repetitions[key] || 0) + 1;
    if (state.repetitions[key] === 3) finish(state, null, 'threefold repetition');
    else if (next.halfmoves >= 200) finish(state, null, '50-move rule');
}

function view(code, state, viewer, now, names) {
    const seat = viewer == null ? -1 : state.seats.indexOf(viewer);
    const { position, status, history } = state;
    const opening = status === 'active' && history.length < 4;
    const clocks = state.clocks.slice();
    const turn = position?.turn ?? null;
    if (status === 'active' && !opening) clocks[turn] = Math.max(0, clocks[turn] - (now - state.startedTurnAt));
    const moves = {};
    if (status === 'active' && seat === turn) {
        for (const move of legalMoves(position)) {
            const from = squareName(move.from);
            const to = squareName(move.to);
            moves[from] ??= {};
            moves[from][to] ??= [];
            if (move.promotion) moves[from][to].push(move.promotion);
        }
    }
    const checked = position && status === 'active' && inCheck(position, turn) ? turn : null;
    return { code, status, seat, turn, checked, moves, clocks, control: state.control, winner: state.winner,
        seats: state.seats.map(uid => uid ? { uid, name: names.get(uid) ?? 'Deleted player' } : null),
        board: position?.board, lastMove: history.at(-1), history: history.slice(-100), ply: history.length,
        host: seat === 0, reason: state.reason, serverTime: now,
        openingDeadline: opening ? state.startedTurnAt + openingMs : null,
        chat: seat >= 0 ? state.chat.filter(message => message.color % 2 === seat % 2) : [],
    };
}

async function roomNames(client, seats) {
    const { rows } = await client.query('SELECT uid, name FROM players WHERE uid = ANY($1::bigint[])', [seats.filter(Boolean)]);
    return new Map(rows.map(({ uid, name }) => [uid, name]));
}

async function createFourPlayer(actor, input) {
    if (!Object.hasOwn(controls, input.control)) throw new GameError('Select a time control.');
    const [minutes, increment] = controls[input.control];
    const now = Date.now();
    const code = randomBytes(16).toString('hex');
    const state = { control: input.control, status: 'waiting', createdAt: now, seats: [actor.uid, null, null, null],
        increment, clocks: Array(4).fill(minutes * 60_000), history: [], chat: [], repetitions: {} };
    await db.query('INSERT INTO four_player_rooms (code, state) VALUES ($1, $2)', [code, state]);
    return view(code, state, actor.uid, now, new Map([[actor.uid, actor.name]]));
}

async function fourPlayerRoom(code, viewer, input) {
    if (!/^[a-f0-9]{32}$/.test(code)) throw new GameError('Room not found.', 404);
    return transaction(async client => {
        const { rows } = await client.query('SELECT state FROM four_player_rooms WHERE code = $1 FOR UPDATE', [code]);
        if (!rows[0]) throw new GameError('Room not found.', 404);
        const { state } = rows[0];
        const now = Date.now();
        const expired = expire(state, now);
        const uid = viewer?.uid;
        const seat = state.seats.indexOf(uid);
        if (input && !uid) throw new GameError('Sign in to play.', 401);
        if (input && !expired) {
            if (input.operation === 'join') {
                if (seat < 0) {
                    if (state.status !== 'waiting') throw new GameError('This room is closed.', 409);
                    state.seats[state.seats.indexOf(null)] = uid;
                    if (state.seats.every(Boolean)) {
                        state.position = newPosition();
                        state.repetitions[repetitionKey(state.position)] = 1;
                        state.status = 'active';
                        state.startedTurnAt = now;
                    }
                }
            } else {
                if (seat < 0) throw new GameError('Join the room first.', 403);
                if (input.operation === 'leave' && state.status === 'waiting') {
                    if (seat === 0) {
                        state.status = 'cancelled';
                        state.reason = 'host closed room';
                    } else state.seats[seat] = null;
                } else if (input.operation === 'chat' && state.status === 'active') {
                    const message = typeof input.message === 'string' ? input.message.trim() : '';
                    if (!message || message.length > 300) throw new GameError('Enter up to 300 characters.');
                    if (state.chat.some(item => item.color === seat && now - item.at < 1200)) throw new GameError('Wait a moment between messages.', 429);
                    state.chat.push({ color: seat, at: now, message });
                    state.chat = state.chat.slice(-60);
                } else {
                    if (state.status !== 'active') throw new GameError('This game is not active.', 409);
                    if (input.operation === 'resign') {
                        if (state.history.length < 4) finish(state, null, 'opening resignation');
                        else finish(state, 1 - seat % 2, 'resignation');
                    } else if (input.operation === 'move') {
                        if (seat !== state.position.turn) throw new GameError('It is not your turn.', 409);
                        makeMove(state, input, now);
                    } else throw new GameError('Choose a room action.');
                }
            }
        }
        if (input || expired) await client.query('UPDATE four_player_rooms SET state = $2 WHERE code = $1', [code, state]);
        return view(code, state, uid, now, await roomNames(client, state.seats));
    });
}

module.exports = { createFourPlayer, fourPlayerRoom };
