const { randomBytes, randomInt } = require('node:crypto');
const { db, transaction } = require('./store.cjs');
const { GameError } = require('./game.mjs');
const { ratingChange } = require('./elo.cjs');
const { colors, squareName, parseSquare, newPosition, inCheck, legalMoves, applyMove, repetitionKey } = require('./four-player-rules.cjs');
const { applyFfaMove, resolveFfaTurn, forfeitFfaSeat } = require('./four-player-ffa.cjs');
const { startBughouse, expireBughouse, resignBughouse, makeBughouseMove, bughouseView, bughouseEngineTurns } = require('./bughouse.mjs');
const { engineAvailable, bughouseMove, analyzeBughouseBoard } = require('./engine.mjs');
const { legalEngineMove } = require('./engine-variants.mjs');
const { variantPosition } = require('./variant-rules.mjs');
const { fourPlayerEngines, fourPlayerEngineAvailable, searchFourPlayer } = require('./four-player-engine.cjs');
const { firstReviewPly, replayFourPlayer } = require('./four-player-review.cjs');
const chaturaji = require('./chaturaji-rules.cjs');

const openingMs = 30_000;
const roomLifetime = 24 * 60 * 60 * 1000;
const quickLifetime = 10 * 60 * 1000;
const controls = { '3+2': [3, 2], '5+2': [5, 2], '10+5': [10, 5] };
const ratingPool = state => state.mode && state.mode !== 'teams' ? state.mode + ':' + state.control : state.control;
const engineRetryAfter = new Map();

function finish(state, winner, reason) {
    state.status = reason === 'opening timeout' || reason === 'opening resignation' ? 'cancelled' : 'finished';
    state.winner = winner;
    state.reason = reason;
}

function expire(state, now) {
    if (state.status === 'waiting' && now - state.createdAt >= (state.quick ? quickLifetime : roomLifetime)) {
        state.status = 'cancelled';
        state.reason = 'invitation expired';
        return true;
    }
    if (state.status !== 'active') return false;
    if (state.mode === 'bughouse') return expireBughouse(state, now);
    const { turn } = state.position;
    const elapsed = now - state.startedTurnAt;
    if (state.history.length < 4 && elapsed >= openingMs) {
        if (state.mode === 'chaturaji') forfeitChaturaji(state, turn, now);
        else if (state.mode === 'ffa') forfeitFfaSeat(state, turn, now, 'timeout');
        else finish(state, null, 'opening timeout');
    }
    else if (state.history.length >= 4 && elapsed >= state.clocks[turn]) {
        state.clocks[turn] = 0;
        if (state.mode === 'chaturaji') forfeitChaturaji(state, turn, now);
        else if (state.mode === 'ffa') forfeitFfaSeat(state, turn, now, 'timeout');
        else finish(state, 1 - turn % 2, 'timeout');
    } else return false;
    return true;
}

function startRoom(state, now) {
    if (!state.seats.every(Boolean)) return;
    if (state.rated) {
        for (let last = state.seats.length - 1; last > 0; last--) {
            const pick = randomInt(last + 1);
            [state.seats[last], state.seats[pick]] = [state.seats[pick], state.seats[last]];
        }
    }
    if (state.mode === 'bughouse') startBughouse(state, now);
    else if (state.mode === 'chaturaji') {
        state.position = chaturaji.newPosition();
        state.repetitions[chaturajiKey(state.position)] = 1;
    }
    else {
        state.position = newPosition(state.mode);
        state.repetitions[repetitionKey(state.position)] = 1;
    }
    state.status = 'active';
    state.startedTurnAt = now;
}

async function recordFourPlayerStart(client, code, state) {
    if (state.status !== 'active') return;
    await client.query(`INSERT INTO four_player_notifications (code, uid)
        SELECT $1, uid FROM players WHERE uid = ANY($2::bigint[]) AND discord_id ~ '^[0-9]{16,22}$'
        ON CONFLICT DO NOTHING`, [code, state.seats]);
}

async function recordRoomRatings(client, state) {
    const penalty = state.penalizedSeat;
    if (!state.rated || (state.status !== 'finished' && penalty === undefined) || state.ratings) return;
    const ffa = ['ffa', 'chaturaji'].includes(state.mode);
    const args = [state.seats.filter(uid => !state.engine?.uids.includes(uid)), ratingPool(state)];
    await client.query(`INSERT INTO four_player_ratings (uid, control)
        SELECT uid, $2 FROM unnest($1::bigint[]) AS uid ORDER BY uid ON CONFLICT DO NOTHING`, args);
    const { rows } = await client.query(`SELECT uid, elo, played FROM four_player_ratings
        WHERE uid = ANY($1::bigint[]) AND control = $2 ORDER BY uid FOR UPDATE`, args);
    const scores = state.seats.map(uid => state.engine?.uids.includes(uid) ? { elo: state.engine.elo, played: 0 } :
        rows.find(row => row.uid === uid));
    const teamElo = [(scores[0].elo + scores[2].elo) / 2, (scores[1].elo + scores[3].elo) / 2];
    state.ratings = scores.map(({ elo, played }, index) => {
        if (state.engine?.uids.includes(state.seats[index]) || (penalty !== undefined && index !== penalty)) {
            return { before: elo, after: elo };
        }
        if (ffa) {
            const opponents = scores.flatMap((opponent, seat) => seat === index ? [] : [{ ...opponent, points: state.points[seat] }]);
            const rivalElo = opponents.reduce((sum, opponent) => sum + opponent.elo, 0) / opponents.length;
            const result = penalty !== undefined ? 0 : opponents.reduce((sum, opponent) =>
                sum + (state.points[index] === opponent.points ? 0.5 : Number(state.points[index] > opponent.points)), 0) / opponents.length;
            return { before: elo, after: elo + ratingChange(elo, rivalElo, result, played) };
        }
        const side = index % 2;
        const result = state.winner == null ? 0.5 : Number(side === state.winner);
        return { before: elo, after: elo + ratingChange(elo, teamElo[1 - side], result, played) };
    });
    for (const [index, uid] of state.seats.entries()) {
        if (state.engine?.uids.includes(uid) || (penalty !== undefined && index !== penalty)) continue;
        await client.query('UPDATE four_player_ratings SET elo = $3, played = played + $4 WHERE uid = $1 AND control = $2',
            [uid, args[1], state.ratings[index].after, penalty === undefined ? 1 : 0]);
    }
}

function chaturajiKey(position) {
    return JSON.stringify([position.turn, position.board, position.eliminated]);
}

function finishChaturaji(state) {
    if (!state.position.finished) return;
    const highest = Math.max(...state.position.points);
    const leaders = state.position.points.flatMap((points, seat) => points === highest ? [seat] : []);
    finish(state, leaders.length === 1 ? leaders[0] : null, 'most points');
}

function forfeitChaturaji(state, seat, now) {
    state.forfeits.push({ seat, ply: state.history.length });
    const wasTurn = seat === state.position.turn;
    state.position = chaturaji.forfeit(state.position, seat);
    state.points = state.position.points;
    state.repetitions = { [chaturajiKey(state.position)]: 1 };
    if (wasTurn) state.startedTurnAt = now;
    finishChaturaji(state);
}

function makeMove(state, input, now) {
    const { position } = state;
    if (state.mode === 'chaturaji') {
        const from = chaturaji.parseSquare(input.from);
        const to = chaturaji.parseSquare(input.to);
        if (!chaturaji.legalMoves(position, from).some(move => move.to === to)) throw new GameError('That move is illegal.');
        const turn = position.turn;
        if (state.history.length >= 4) state.clocks[turn] += state.increment * 1000 - (now - state.startedTurnAt);
        state.position = chaturaji.applyMove(position, { from, to });
        state.points = state.position.points;
        state.history.push({ from: input.from, to: input.to, color: turn });
        state.startedTurnAt = now;
        const key = chaturajiKey(state.position);
        if (state.position.irreversible || state.position.bonus) state.repetitions = {};
        state.repetitions[key] = (state.repetitions[key] || 0) + 1;
        const survivors = [0, 1, 2, 3].filter(seat => !state.position.eliminated.includes(seat));
        if (!state.position.finished && (state.repetitions[key] >= 3 || state.position.halfmoves >= 50 * survivors.length)) {
            const deadKings = state.position.board.filter(piece => piece?.dead && piece.role === 'k').length;
            for (const seat of survivors) state.position.points[seat] += 2 + Math.floor(deadKings * 3 / survivors.length);
            state.position.finished = true;
        }
        finishChaturaji(state);
        return;
    }
    const from = parseSquare(input.from);
    const to = parseSquare(input.to);
    const move = from >= 0 && to >= 0 && [...legalMoves(position, from)].find(candidate =>
        candidate.to === to && candidate.promotion === input.promotion);
    if (!move) throw new GameError('That move is illegal.');
    const { turn } = position;
    if (state.history.length >= 4) state.clocks[turn] += state.increment * 1000 - (now - state.startedTurnAt);
    if (state.mode === 'ffa') {
        applyFfaMove(state, move);
        resolveFfaTurn(state, now);
        return;
    }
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

function view(code, state, viewer, now, players) {
    const seat = viewer == null ? -1 : state.seats.indexOf(viewer);
    const { position, status, history } = state;
    const opening = position && status === 'active' && history.length < 4;
    const clocks = state.clocks.slice();
    const turn = position?.turn ?? null;
    if (position && status === 'active' && !opening) clocks[turn] = Math.max(0, clocks[turn] - (now - state.startedTurnAt));
    const moves = {};
    if (position && status === 'active' && seat === turn) {
        const rules = state.mode === 'chaturaji' ? chaturaji : { legalMoves, squareName };
        for (const move of rules.legalMoves(position)) {
            const from = rules.squareName(move.from);
            const to = rules.squareName(move.to);
            moves[from] ??= {};
            moves[from][to] ??= [];
            if (move.promotion) moves[from][to].push(move.promotion);
        }
    }
    const checked = position && status === 'active' && state.mode !== 'chaturaji' && inCheck(position, turn) ? turn : null;
    return { code, status, seat, turn, checked, moves, clocks, control: state.control, winner: state.winner,
        seats: state.seats.map(uid => uid ? (players.get(uid) || { uid, name: 'Deleted player' }) : null),
        board: position?.board, lastMove: history.at(-1), history: history.slice(-100), ply: history.length,
        host: 'owner' in state ? !!viewer && state.owner === viewer : seat === 0,
        rated: state.rated === true, public: state.visibility === 'public', quick: state.quick === true,
        mode: state.mode || 'teams', engine: state.engine?.id,
        ...(state.mode === 'bughouse' && bughouseView(state, seat, now)),
        ...(['ffa', 'chaturaji'].includes(state.mode) && { points: state.points, eliminated: position?.eliminated || [], resigned: position?.resigned || [] }),
        ratings: state.ratings || null, reason: state.reason, serverTime: now,
        ...(status === 'finished' && { firstReviewPly: firstReviewPly(state) }),
        openingDeadline: opening ? state.startedTurnAt + openingMs : null,
        chat: seat >= 0 ? state.chat.filter(message => state.mode === 'chaturaji' || message.color % 2 === seat % 2) : [],
    };
}

async function roomPlayers(client, state) {
    const { rows } = await client.query(`SELECT p.uid, p.name, COALESCE(r.elo, 1500) AS elo FROM players p
        LEFT JOIN four_player_ratings r ON r.uid = p.uid AND r.control = $2 WHERE p.uid = ANY($1::bigint[])`,
        [state.seats.filter(Boolean), ratingPool(state)]);
    return new Map(rows.map(player => [player.uid, state.engine?.uids.includes(player.uid) ?
        { ...player, elo: state.engine.elo, bot: true } : player]));
}

async function createFourPlayer(actor, input) {
    const state = roomState(actor, input);
    if (input.bots === true) return createBotRoom(actor, state, input);
    return transaction(async client => {
        await lockActivePlayer(client, actor.uid);
        const code = randomBytes(16).toString('hex');
        await client.query('INSERT INTO four_player_rooms (code, state) VALUES ($1, $2)', [code, state]);
        return view(code, state, actor.uid, state.createdAt, await roomPlayers(client, state));
    });
}

async function lockActivePlayer(client, uid) {
    await client.query('SELECT pg_advisory_xact_lock(2, 1)');
    const { rowCount } = await client.query(`SELECT uid FROM players
        WHERE uid = $1 AND discord_id NOT LIKE 'deleted:%' AND discord_id NOT LIKE 'engine:%'`, [uid]);
    if (!rowCount) throw new GameError('Sign in with Discord again.', 401);
}

async function createBotRoom(actor, state, input) {
    const bughouse = state.mode === 'bughouse';
    const engine = bughouse ? { id: 'fairy-stockfish', name: 'Fairy-Stockfish' } : fourPlayerEngines[state.mode];
    if (!engine) throw new GameError('A bot is not available for this mode yet.', 503);
    if (input.engine !== undefined && input.engine !== engine.id) {
        throw new GameError('This mode uses ' + engine.name + '.');
    }
    const { customElo, minElo, maxElo } = input;
    const range = minElo !== undefined || maxElo !== undefined;
    if (customElo !== undefined && (!Number.isInteger(customElo) || customElo < 600 || customElo > 3190)) {
        throw new GameError('Choose a custom Elo between 600 and 3190.');
    }
    if (range && (customElo !== undefined || !Number.isInteger(minElo) || !Number.isInteger(maxElo) ||
        minElo < 600 || maxElo > 3190 || minElo > maxElo)) {
        throw new GameError('Choose a minimum and maximum Elo between 600 and 3190.');
    }
    if (state.rated && (customElo !== undefined || range)) {
        throw new GameError('Rated games use a matched opponent.');
    }
    const strength = range ? 'range:' + minElo + ':' + maxElo :
        customElo !== undefined ? 'custom:' + customElo : 'matched';
    if (!(bughouse ? engineAvailable('bughouse') : fourPlayerEngineAvailable(state.mode))) {
        throw new GameError('The engine for this mode is temporarily unavailable.', 503);
    }
    state.visibility ??= 'private';
    return transaction(async client => {
        await lockActivePlayer(client, actor.uid);
        await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [(-BigInt(actor.uid)).toString()]);
        const now = Date.now();
        const existing = await client.query(`SELECT code, state FROM four_player_rooms
            WHERE state->>'status' = 'active' AND state ? 'engine' AND state->>'owner' = $1
            AND state->>'mode' = $2 AND state->>'control' = $3 AND (state->>'rated')::boolean = $4
            AND state->>'visibility' = $5 FOR UPDATE`, [actor.uid, state.mode, state.control, state.rated, state.visibility]);
        for (const room of existing.rows) {
            if (!expire(room.state, now)) {
                if ((room.state.engine.strength || 'matched') === strength) {
                    return view(room.code, room.state, actor.uid, now, await roomPlayers(client, room.state));
                }
                continue;
            }
            await recordRoomRatings(client, room.state);
            await client.query('UPDATE four_player_rooms SET state = $2 WHERE code = $1', [room.code, room.state]);
        }
        const { rows: bots } = await client.query(`INSERT INTO players (discord_id, name)
            SELECT 'engine:' || $1 || ':' || lower(seat), $2 || ' ' || seat FROM unnest(ARRAY['A','B','C']) AS seat
            ORDER BY seat ON CONFLICT (discord_id) DO UPDATE SET name = EXCLUDED.name RETURNING uid`, [state.mode, engine.name]);
        const rating = await client.query('SELECT elo FROM four_player_ratings WHERE uid = $1 AND control = $2', [actor.uid, ratingPool(state)]);
        const uids = bots.map(bot => bot.uid);
        const elo = range ? randomInt(minElo, maxElo + 1) : customElo ?? rating.rows[0]?.elo ?? 1500;
        state.engine = { id: engine.id, uids, elo, strength, lastAt: now };
        state.seats = [actor.uid, ...uids];
        startRoom(state, now);
        const code = randomBytes(16).toString('hex');
        await client.query('INSERT INTO four_player_rooms (code, state) VALUES ($1, $2)', [code, state]);
        await recordFourPlayerStart(client, code, state);
        return view(code, state, actor.uid, now, await roomPlayers(client, state));
    });
}

function roomState(actor, input, quick = false) {
    if (!Object.hasOwn(controls, input.control)) throw new GameError('Select a time control.');
    if (input.rated !== undefined && typeof input.rated !== 'boolean') throw new GameError('Choose rated or casual.');
    if (input.visibility !== undefined && !['public','private'].includes(input.visibility)) throw new GameError('Choose public or private.');
    const mode = input.mode ?? 'teams';
    if (!['teams', 'ffa', 'bughouse', 'chaturaji'].includes(mode)) throw new GameError('Choose a supported four-player mode.');
    const [minutes, increment] = controls[input.control];
    return { control: input.control, status: 'waiting', createdAt: Date.now(), seats: [actor.uid, null, null, null],
        owner: quick ? null : actor.uid, visibility: quick ? 'public' : input.visibility, rated: input.rated === true, quick, mode,
        ...(['ffa', 'chaturaji'].includes(mode) && { points: [0, 0, 0, 0], forfeits: [] }),
        increment, clocks: Array(4).fill(minutes * 60_000), history: [], chat: [], repetitions: {} };
}

async function listFourPlayer() {
    const { rows } = await db.query(`SELECT code, state FROM four_player_rooms WHERE state->>'status' = 'waiting'
        AND state->>'visibility' = 'public' AND NOT (state->>'quick' = 'true')
        AND (state->>'createdAt')::bigint > $1 ORDER BY (state->>'createdAt')::bigint DESC LIMIT 30`,
        [Date.now() - roomLifetime]);
    return rows.map(({ code, state }) => ({ code, control: state.control, mode: state.mode || 'teams',
        rated: state.rated === true, occupied: state.seats.filter(Boolean).length }));
}

async function fourPlayerCounts(mode = 'chaturaji') {
    if (!['teams', 'ffa', 'bughouse', 'chaturaji'].includes(mode)) throw new GameError('Choose a supported four-player mode.');
    const { rows } = await db.query(`SELECT r.state->>'control' AS control, r.state->>'status' AS status,
        count(*)::integer AS count FROM four_player_rooms r
        CROSS JOIN LATERAL jsonb_array_elements_text(r.state->'seats') AS seat(uid)
        JOIN players p ON p.uid::text = seat.uid
        WHERE r.state->>'mode' = $1 AND r.state->>'visibility' = 'public'
          AND r.state->>'status' IN ('active', 'waiting') AND p.discord_id ~ '^[0-9]{16,22}$'
          AND (r.state->>'status' <> 'waiting' OR (r.state->>'createdAt')::bigint > $2)
        GROUP BY 1, 2`, [mode, Date.now() - quickLifetime]);
    return Object.fromEntries(Object.keys(controls).map(control => [control, {
        playing: rows.find(row => row.control === control && row.status === 'active')?.count || 0,
        waiting: rows.find(row => row.control === control && row.status === 'waiting')?.count || 0,
    }]));
}

async function recentFourPlayer(uid) {
    const { rows } = await db.query(`SELECT code, state FROM four_player_rooms
        WHERE (state->'seats') ? $1
        ORDER BY (state->>'status' IN ('active', 'waiting')) DESC,
            (state->>'createdAt')::bigint DESC LIMIT 25`, [uid]);
    return rows.map(({ code, state }) => ({ code, mode: state.mode || 'teams', status: state.status,
        control: state.control, rated: state.rated === true, winner: state.winner, reason: state.reason }));
}

async function matchFourPlayer(actor, input) {
    if (input.bots === true) throw new GameError('Use Play with bots for a game against the engine.');
    const candidate = roomState(actor, input, true);
    return transaction(async client => {
        await lockActivePlayer(client, actor.uid);
        const now = Date.now();
        for (;;) {
        const { rows } = await client.query(`SELECT code, state FROM four_player_rooms
            WHERE state->>'quick' = 'true' AND state->>'control' = $1 AND (state->>'rated')::boolean = $2
              AND COALESCE(state->>'mode', 'teams') = $5
              AND ((state->>'status' = 'waiting' AND (state->>'createdAt')::bigint > $3) OR
                (state->>'status' = 'active' AND (state->'seats') ? $4))
            ORDER BY (state->'seats') ? $4 DESC, (state->>'createdAt')::bigint ASC LIMIT 1 FOR UPDATE`,
            [candidate.control, candidate.rated, now - quickLifetime, actor.uid, candidate.mode]);
        const existing = rows[0];
        const code = existing?.code || randomBytes(16).toString('hex');
        const state = existing?.state || candidate;
        if (existing) {
            if (expire(state, now)) {
                await recordRoomRatings(client, state);
                await client.query('UPDATE four_player_rooms SET state = $2 WHERE code = $1', [code, state]);
                if (state.status !== 'active' && state.status !== 'waiting') continue;
            }
            else if (!state.seats.includes(actor.uid)) {
                state.seats[state.seats.indexOf(null)] = actor.uid;
                startRoom(state, now);
                await client.query('UPDATE four_player_rooms SET state = $2 WHERE code = $1', [code, state]);
                await recordFourPlayerStart(client, code, state);
            }
        } else await client.query('INSERT INTO four_player_rooms (code, state) VALUES ($1, $2)', [code, state]);
        return view(code, state, actor.uid, now, await roomPlayers(client, state));
        }
    });
}

async function fourPlayerRoom(code, viewer, input) {
    if (!/^[a-f0-9]{32}$/.test(code)) throw new GameError('Room not found.', 404);
    return transaction(async client => {
        if (input?.operation === 'join' && viewer?.uid) await lockActivePlayer(client, viewer.uid);
        const { rows } = await client.query('SELECT state FROM four_player_rooms WHERE code = $1 FOR UPDATE', [code]);
        if (!rows[0]) throw new GameError('Room not found.', 404);
        const { state } = rows[0];
        const now = Date.now();
        const expired = expire(state, now);
        const uid = viewer?.uid;
        const seat = state.seats.indexOf(uid);
        if (seat < 0 && state.visibility === 'private' && state.status !== 'waiting') throw new GameError('Only the players can view this private game.', 403);
        if (input && !uid) throw new GameError('Sign in to play.', 401);
        if (input && !expired) {
            if (input.operation === 'join') {
                if (state.quick && seat < 0) throw new GameError('Join a quick pairing from the four-player lobby.', 403);
                if (seat < 0) {
                    if (state.status !== 'waiting') throw new GameError('This room is closed.', 409);
                    state.seats[state.seats.indexOf(null)] = uid;
                    startRoom(state, now);
                    await recordFourPlayerStart(client, code, state);
                }
            } else {
                if (seat < 0) throw new GameError('Join the room first.', 403);
                if (input.operation === 'leave' && state.status === 'waiting') {
                    if ('owner' in state ? state.owner === uid : seat === 0) {
                        state.status = 'cancelled';
                        state.reason = 'host closed room';
                    } else state.seats[seat] = null;
                } else if (input.operation === 'chat' && state.status === 'active' && state.mode !== 'ffa') {
                    const message = typeof input.message === 'string' ? input.message.trim() : '';
                    if (!message || message.length > 300) throw new GameError('Enter up to 300 characters.');
                    if (state.chat.some(item => item.color === seat && now - item.at < 1200)) throw new GameError('Wait a moment between messages.', 429);
                    state.chat.push({ color: seat, at: now, message });
                    state.chat = state.chat.slice(-60);
                } else {
                    if (state.status !== 'active') throw new GameError('This game is not active.', 409);
                    if (input.operation === 'resign') {
                        if (state.mode === 'bughouse') resignBughouse(state, seat, now);
                        else if (state.mode === 'chaturaji') {
                            if (state.position.eliminated.includes(seat)) throw new GameError('You are already out of the game.', 409);
                            forfeitChaturaji(state, seat, now);
                        } else if (state.mode === 'ffa') {
                            if (state.position.eliminated.includes(seat) || state.position.resigned.includes(seat)) {
                                throw new GameError('You are already out of the game.', 409);
                            }
                            forfeitFfaSeat(state, seat, now, 'resignation');
                        } else if (state.history.length < 4) finish(state, null, 'opening resignation');
                        else finish(state, 1 - seat % 2, 'resignation');
                    } else if (state.mode === 'bughouse' && ['move', 'drop'].includes(input.operation)) {
                        makeBughouseMove(state, seat, input, now);
                    } else if (input.operation === 'move') {
                        if (seat !== state.position.turn) throw new GameError('It is not your turn.', 409);
                        makeMove(state, input, now);
                    } else throw new GameError('Choose a room action.');
                }
            }
        }
        if (input || expired) {
            await recordRoomRatings(client, state);
            await client.query('UPDATE four_player_rooms SET state = $2 WHERE code = $1', [code, state]);
        }
        return view(code, state, uid, now, await roomPlayers(client, state));
    });
}

async function playBughouseEngineTurn() {
    if (!engineAvailable('bughouse')) return;
    const { rows } = await db.query(`SELECT code, state FROM four_player_rooms
        WHERE state->>'status' = 'active' AND state ? 'engine' AND state->>'mode' = 'bughouse'
        ORDER BY (state->'engine'->>'lastAt')::bigint, code LIMIT 1`);
    if (!rows.length) return;
    const { code, state } = rows[0];
    let turn;
    let move;
    if (!expire(state, Date.now())) {
        for (const candidate of bughouseEngineTurns(state)) {
            const position = variantPosition('crazyhouse', candidate.fen);
            if (!position.hasDests()) continue; // A teammate may still send a piece to this board.
            const search = bughouseMove(candidate.fen, state.engine.elo);
            if (!search) return;
            move = legalEngineMove(position, 'bughouse', await search);
            if (move) {
                turn = candidate;
                break;
            }
        }
    }
    await transaction(async client => {
        const result = await client.query('SELECT state FROM four_player_rooms WHERE code = $1 FOR UPDATE', [code]);
        const fresh = result.rows[0]?.state;
        if (fresh?.status !== 'active' || fresh.engine?.lastAt !== state.engine.lastAt) return;
        const now = Date.now();
        if (!expire(fresh, now) && turn) {
            const board = fresh.boards[turn.board];
            if (board.fen === turn.fen && board.turnAt === turn.turnAt) {
                makeBughouseMove(fresh, fresh.seats.indexOf(turn.uid), { operation: 'move', move }, now);
            }
        }
        fresh.engine.lastAt = now;
        await recordRoomRatings(client, fresh);
        await client.query('UPDATE four_player_rooms SET state = $2 WHERE code = $1', [code, fresh]);
    });
}

async function playFourPlayerEngineTurn() {
    const now = Date.now();
    for (const [code, retryAt] of engineRetryAfter) if (retryAt <= now) engineRetryAfter.delete(code);
    const { rows } = await db.query(`SELECT code, state FROM four_player_rooms
        WHERE state->>'status' = 'active' AND state ? 'engine' AND state->>'mode' IN ('teams', 'ffa', 'chaturaji')
        AND (NOT (code = ANY($3::text[])) OR (state->>'startedTurnAt')::bigint +
            CASE WHEN jsonb_array_length(state->'history') < 4 THEN $1
                ELSE (state->'clocks'->>((state->'position'->>'turn')::int))::bigint END <= $2)
        AND ((state->'engine'->'uids') ? (state->'seats'->>((state->'position'->>'turn')::int))
            OR (state->>'startedTurnAt')::bigint + CASE WHEN jsonb_array_length(state->'history') < 4 THEN $1
                ELSE (state->'clocks'->>((state->'position'->>'turn')::int))::bigint END <= $2)
        ORDER BY (state->'engine'->>'lastAt')::bigint, code LIMIT 1`, [openingMs, now, [...engineRetryAfter.keys()]]);
    if (!rows.length) return;
    const { code, state } = rows[0];
    const { turn } = state.position;
    const before = state.startedTurnAt;
    const ply = state.history.length;
    let move;
    let searchError;
    if (!expire(state, now)) {
        if (state.engine.id !== fourPlayerEngines[state.mode].id || !fourPlayerEngineAvailable(state.mode)) {
            searchError = new Error('The configured four-player engine is unavailable.');
        } else try {
            move = await searchFourPlayer(state);
        } catch (error) {
            searchError = error;
        }
    }
    await transaction(async client => {
        const result = await client.query('SELECT state FROM four_player_rooms WHERE code = $1 FOR UPDATE', [code]);
        const fresh = result.rows[0]?.state;
        if (fresh?.status !== 'active' || fresh.engine?.lastAt !== state.engine.lastAt) return;
        const now = Date.now();
        if (!expire(fresh, now) && move && fresh.startedTurnAt === before && fresh.history.length === ply &&
            fresh.position.turn === turn && fresh.engine.uids.includes(fresh.seats[turn]) &&
            (fresh.mode === 'chaturaji' ? chaturajiKey(fresh.position) === chaturajiKey(state.position) :
                repetitionKey(fresh.position) === repetitionKey(state.position))) {
            if (move === 'resign' && fresh.mode === 'chaturaji') forfeitChaturaji(fresh, turn, now);
            else if (move === 'resign') forfeitFfaSeat(fresh, turn, now, 'resignation');
            else {
                const name = fresh.mode === 'chaturaji' ? chaturaji.squareName : squareName;
                makeMove(fresh, { from: name(move.from), to: name(move.to), promotion: move.promotion }, now);
            }
        }
        fresh.engine.lastAt = now;
        await recordRoomRatings(client, fresh);
        await client.query('UPDATE four_player_rooms SET state = $2 WHERE code = $1', [code, fresh]);
    });
    if (searchError) {
        engineRetryAfter.set(code, Date.now() + 10_000);
        throw searchError;
    }
    engineRetryAfter.delete(code);
}

async function reviewFourPlayerRoom(code, viewer, query) {
    if (!/^[a-f0-9]{32}$/.test(code)) throw new GameError('Room not found.', 404);
    const { rows } = await db.query('SELECT state FROM four_player_rooms WHERE code = $1', [code]);
    if (!rows.length) throw new GameError('Room not found.', 404);
    const { state } = rows[0];
    if (state.visibility === 'private' && !state.seats.includes(viewer.uid)) {
        throw new GameError('Only the players can review this private game.', 403);
    }
    if (state.status !== 'finished') throw new GameError('Analysis opens when the game is finished.', 409);
    const ply = query.ply === undefined ? state.history.length : Number(query.ply);
    if (!Number.isInteger(ply) || ply < firstReviewPly(state) || ply > state.history.length) {
        throw new GameError('Choose a position from the available move history.');
    }
    const replay = replayFourPlayer(state, ply);
    const mode = state.mode || 'teams';
    const lastMove = replay.history.at(-1) ?? null;
    const result = { ply, lastMove, ...(mode === 'bughouse' ? {
        boards: bughouseView({ ...replay, status: 'finished' }, -1, 0).boards,
    } : {
        board: replay.position.board, turn: replay.position.turn,
        points: replay.points, eliminated: replay.position.eliminated, resigned: replay.position.resigned || [],
    }) };
    if (query.evaluate !== 'true') return result;
    if (mode === 'bughouse') {
        const board = query.board === undefined ? 0 : Number(query.board);
        if (board !== 0 && board !== 1) throw new GameError('Choose board A or board B.');
        return { ...result, engine: 'Fairy-Stockfish', analyzedBoard: board,
            suggested: await analyzeBughouseBoard(replay.boards[board].fen) };
    }
    if (!fourPlayerEngineAvailable(mode)) throw new GameError('The engine for this mode is temporarily unavailable.', 503);
    if (mode === 'chaturaji') {
        if (replay.position.finished || !chaturaji.legalMoves(replay.position).length) {
            return { ...result, engine: 'Flutteraji', suggested: { move: null, evaluation: null } };
        }
        const search = searchFourPlayer({ ...replay, mode }, true);
        if (!search) throw new GameError('The chess engine is busy. Please try again shortly.', 503);
        const move = await search;
        if (move === 'resign') return { ...result, engine: 'Flutteraji', suggested: { move: 'Resign', evaluation: null, squares: [] } };
        const squares = [chaturaji.squareName(move.from), chaturaji.squareName(move.to)];
        return { ...result, engine: 'Flutteraji', suggested: { evaluation: null, squares, move: squares.join('–') } };
    }
    if (legalMoves(replay.position).next().done ||
        (mode === 'ffa' && new Set([...replay.position.eliminated, ...replay.position.resigned]).size >= 3)) {
        return { ...result, engine: fourPlayerEngines[mode].name, suggested: { move: null, evaluation: null } };
    }
    const search = searchFourPlayer({ ...replay, mode }, true);
    if (!search) throw new GameError('The chess engine is busy. Please try again shortly.', 503);
    const { move, evaluation } = await search;
    return { ...result, engine: fourPlayerEngines[mode].name, suggested: { evaluation,
        squares: move ? [squareName(move.from), squareName(move.to)] : [],
        move: move ? squareName(move.from) + '–' + squareName(move.to) + (move.promotion ? '=' + move.promotion.toUpperCase() : '') : null },
    };
}

module.exports = { createFourPlayer, fourPlayerRoom, listFourPlayer, fourPlayerCounts, recentFourPlayer, matchFourPlayer, playBughouseEngineTurn,
    playFourPlayerEngineTurn, reviewFourPlayerRoom };

