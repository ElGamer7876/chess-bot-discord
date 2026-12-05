const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { randomInt } = require('node:crypto');
const { Pool } = require('pg');
const { ratingChange } = require('./elo.cjs');
const { variants } = require('../public/variants.mjs');
const { chess960Fen } = require('./variant-rules.mjs');
const { GameError, newGame, startGame, timeControl, categories, presetNames, play, position, expire, snapshot } = require('./game.mjs');

const db = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
db.on('error', error => console.error('PostgreSQL:', error.message));

const gameQuery = `SELECT g.*, w.name AS white_name, b.name AS black_name,
    w.discord_id ~ '^[0-9]{16,22}$' AND w.preferences->>'visibility' IS DISTINCT FROM 'private' AS white_profile_visible,
    b.discord_id ~ '^[0-9]{16,22}$' AND b.preferences->>'visibility' IS DISTINCT FROM 'private' AS black_profile_visible,
    COALESCE(wvr.elo, wr.elo, 1500) AS white_elo, COALESCE(bvr.elo, br.elo, 1500) AS black_elo
    FROM games g JOIN players w ON w.uid = g.white_uid JOIN players b ON b.uid = g.black_uid
    LEFT JOIN player_ratings wr ON wr.uid = g.white_uid AND wr.category = g.state->'control'->>'category' AND NOT (g.state ? 'variant')
    LEFT JOIN player_ratings br ON br.uid = g.black_uid AND br.category = g.state->'control'->>'category' AND NOT (g.state ? 'variant')
    LEFT JOIN variant_ratings wvr ON wvr.uid = g.white_uid AND wvr.category = g.state->'control'->>'category' AND wvr.variant = g.state->>'variant'
    LEFT JOIN variant_ratings bvr ON bvr.uid = g.black_uid AND bvr.category = g.state->'control'->>'category' AND bvr.variant = g.state->>'variant'`;

async function transaction(action) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const result = await action(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function initialize() {
    await db.query(readFileSync(join(__dirname, 'schema.sql'), 'utf8'));
}

async function player(client, user) {
    const { id, name } = user || {};
    if (typeof id !== 'string' || !/^\d{16,22}$/.test(id)) {
        throw new GameError('Invalid Discord identity.');
    }
    const current = await client.query('SELECT uid, name, username FROM players WHERE discord_id = $1', [id]);
    const view = ({ uid, name, username }) => ({ uid, name, ...(username ? { username } : {}) });
    if (typeof name !== 'string' || !name.trim() || name.length > 100) {
        if (name === undefined && current.rowCount) return view(current.rows[0]);
        throw new GameError('Invalid Discord identity.');
    }
    if (current.rows[0]?.name === name) return view(current.rows[0]);
    if (current.rowCount) {
        const updated = await client.query('UPDATE players SET name = $2 WHERE discord_id = $1 RETURNING uid, name, username', [id, name]);
        if (!updated.rowCount) throw new GameError('The profile changed. Please sign in again.', 409);
        return view(updated.rows[0]);
    }
    return view((await client.query(`INSERT INTO players (discord_id, name) VALUES ($1, $2)
        ON CONFLICT (discord_id) DO UPDATE SET name = excluded.name RETURNING uid, name, username`, [id, name])).rows[0]);
}

const usernamePattern = /^(?=[A-Za-z0-9_]{3,24}$)(?=.*[A-Za-z])[A-Za-z0-9_]+$/;
async function setUsername(uid, input) {
    if (typeof input !== 'string' || !usernamePattern.test(input.trim())) {
        throw new GameError('Use 3–24 letters, digits, or underscores, with at least one letter.');
    }
    try {
        const { rows } = await db.query(`UPDATE players SET username = $2 WHERE uid = $1
            AND discord_id ~ '^[0-9]{16,22}$' RETURNING username`, [uid, input.trim()]);
        if (!rows.length) throw new GameError('Player not found.', 404);
        return rows[0];
    } catch (error) {
        if (error.code === '23505' && error.constraint === 'players_username_unique') throw new GameError('That username is already taken.', 409);
        throw error;
    }
}

async function getLocked(client, id) {
    const { rows } = await client.query(gameQuery + ' WHERE g.id = $1 FOR UPDATE OF g', [id]);
    if (!rows[0]) throw new GameError('Game not found.', 404);
    return rows[0];
}

function validId(id, label = 'a game number') {
    if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) {
        throw new GameError('Enter a valid value for ' + label + '.');
    }
    return id;
}

async function readGame(id, uid) {
    return transaction(async client => {
        const game = await getLocked(client, validId(id));
        const privateGame = game.state.privateGame || game.state.status === 'pending' ||
            (game.state.status === 'cancelled' && !game.state.history.length && game.state.challengeDeadline);
        if (privateGame && uid !== game.white_uid && uid !== game.black_uid) {
            throw new GameError('Only the players in this game can view it.', 403);
        }
        const now = Date.now();
        const previous = game.state.status;
        const current = position(game.state);
        expire(game.state, current, now);
        if (previous !== game.state.status) await saveGame(client, game);
        return snapshot(game, now, current);
    });
}

async function saveGame(client, game) {
    const { state } = game;
    if (state.rated && state.status === 'finished' && !state.ratings) {
        const { category } = state.control;
        const ids = [game.white_uid, game.black_uid].filter(uid => uid !== state.engine?.uid);
        const variant = state.variant && state.variant !== 'standard' ? [state.variant] : [];
        const table = variant.length ? 'variant_ratings' : 'player_ratings';
        await client.query(`INSERT INTO ${table} (uid, category${variant.length ? ', variant' : ''})
            SELECT uid, $2${variant.length ? ', $3' : ''} FROM unnest($1::bigint[]) AS uid ORDER BY uid ON CONFLICT DO NOTHING`, [ids, category, ...variant]);
        const { rows } = await client.query(`SELECT uid, elo, played FROM ${table}
            WHERE uid = ANY($1::bigint[]) AND category = $2 ${variant.length ? 'AND variant = $3' : ''} ORDER BY uid FOR UPDATE`, [ids, category, ...variant]);
        const whiteRating = rows.find(row => row.uid === game.white_uid);
        const blackRating = rows.find(row => row.uid === game.black_uid);
        const white = whiteRating?.elo ?? state.engine.elo;
        const black = blackRating?.elo ?? state.engine.elo;
        const score = { '1-0': 1, '0-1': 0, '1/2-1/2': 0.5 }[state.result];
        const whiteChange = whiteRating ? ratingChange(white, black, score, whiteRating.played) : 0;
        const blackChange = blackRating ? ratingChange(black, white, 1 - score, blackRating.played) : 0;
        await client.query(`UPDATE ${table} SET played = played + 1,
            elo = elo + CASE WHEN uid = $1 THEN $4::integer ELSE $5::integer END
            WHERE uid IN ($1, $2) AND category = $3 AND uid = ANY($6::bigint[]) ${variant.length ? 'AND variant = $7' : ''}`,
            [game.white_uid, game.black_uid, category, whiteChange, blackChange, ids, ...variant]);
        state.ratings = {
            white: { before: white, after: white + whiteChange },
            black: { before: black, after: black + blackChange },
        };
    }
    await client.query('UPDATE games SET state = $2 WHERE id = $1', [game.id, game.state]);
}

function seatPlayers(first, second, rated, color = 'random') {
    if (!['white', 'black', 'random'].includes(color)) throw new GameError('Choose a valid piece color.');
    const firstIsWhite = rated || color === 'random' ? randomInt(2) === 0 : color === 'white';
    return firstIsWhite ? [first, second] : [second, first];
}

async function createGame(client, first, second, control, options) {
    const { rated, color, active, engine, variant = 'standard' } = options;
    if (!Object.hasOwn(variants, variant)) throw new GameError('Choose a supported chess variant.');
    if (rated && control.untimed) throw new GameError('Untimed games are casual.');
    const [white, black] = seatPlayers(first, second, rated, color);
    const state = newGame(control.minutes, control.increment, control, rated);
    if (variant !== 'standard') state.variant = variant;
    if (variant === 'chess960') state.startFen = chess960Fen(randomInt(960));
    if (options.privateGame) state.privateGame = true;
    if (!control.untimed) {
        state.openingGraceMs = control.days ? control.days * 86_400_000 :
            { bullet: 20_000, blitz: 30_000, rapid: 45_000, classical: 60_000 }[control.category];
    }
    state.moveTimes = [];
    if (active) startGame(state, Date.now());
    else {
        state.challengerUid = first;
        state.challengeDeadline = Date.now() + (control.days || control.untimed ? 86_400_000 : 600_000);
    }
    if (engine) state.engine = engine;
    const { rows } = await client.query('INSERT INTO games (white_uid, black_uid, state) VALUES ($1, $2, $3) RETURNING id',
        [white, black, state]);
    if (active) await recordStart(client, rows[0].id, [white, black]);
    return getLocked(client, rows[0].id);
}

async function recordStart(client, game, players) {
    await client.query(`INSERT INTO game_notifications (game_id, uid)
        SELECT $1, uid FROM players WHERE uid = ANY($2::bigint[]) AND discord_id ~ '^[0-9]{16,22}$'
        ON CONFLICT DO NOTHING`, [game, players]);
}

async function checkChallengeRecipient(client, requester, recipient) {
    const { rows } = await client.query(`SELECT COALESCE(preferences->>'incomingChallenges', 'everyone') AS policy,
        EXISTS (SELECT 1 FROM friendships
            WHERE first_uid = LEAST($1::bigint, $2::bigint) AND second_uid = GREATEST($1::bigint, $2::bigint) AND accepted) AS friend
        FROM players WHERE uid = $2 AND discord_id ~ '^[0-9]{16,22}$'`, [requester, recipient]);
    const target = rows[0];
    if (!target || target.policy === 'nobody' || target.policy === 'friends' && !target.friend) {
        throw new GameError('This player is not accepting challenges from you.', 403);
    }
}

async function changeGame(actor, input, id) {
    if (!input || typeof input.requestId !== 'string' || !/^[\w-]{12,80}$/.test(input.requestId)) {
        throw new GameError('Invalid request ID.');
    }
    const operation = input.operation;
    if (!['challenge', 'accept', 'decline', 'cancel', 'move', 'draw', 'reject_draw', 'claim', 'abort', 'resign', 'rematch'].includes(operation)) {
        throw new GameError('Unknown action.');
    }
    return transaction(async client => {
        let user;
        let rival;
        if (operation === 'challenge') {
            // Serialize reciprocal challenges while assigning the initiator's UID first.
            await client.query('SELECT pg_advisory_xact_lock(1, 0)');
            user = await player(client, actor);
            if (input.rivalUid !== undefined) {
                const { rows } = await client.query("SELECT uid FROM players WHERE uid = $1 AND discord_id NOT LIKE 'deleted:%' AND discord_id NOT LIKE 'engine:%'",
                    [validId(input.rivalUid, 'a UID')]);
                rival = rows[0];
                if (!rival) throw new GameError('No player has that UID.', 404);
            } else if (input.rival && actor.id !== input.rival.id) {
                rival = await player(client, input.rival);
            }
            if (!rival || user.uid === rival.uid) throw new GameError('Choose another player.');
        } else {
            user = await player(client, actor);
        }
        await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [user.uid]);
        const request = await client.query('SELECT game_id, operation FROM game_requests WHERE actor = $1 AND request_id = $2',
            [user.uid, input.requestId]);
        const previous = request.rows[0];
        if (previous) {
            if (previous.operation !== operation || (id && operation !== 'rematch' && previous.game_id !== id)) {
                throw new GameError('This request was already used for another action.', 409);
            }
            const saved = await getLocked(client, previous.game_id);
            if (operation === 'rematch' && saved.state.rematchOf !== id) {
                throw new GameError('This request was already used for another game.', 409);
            }
            return snapshot(saved, Date.now());
        }

        let game;
        let now = Date.now();
        if (operation === 'challenge') {
            if (input.rated !== undefined && typeof input.rated !== 'boolean') throw new GameError('Choose rated or casual.');
            const control = timeControl(input);
            await checkChallengeRecipient(client, user.uid, rival.uid);
            game = await createGame(client, user.uid, rival.uid, control, {
                rated: input.rated === true, color: input.color ?? 'white', variant: input.variant,
            });
        } else if (operation === 'rematch') {
            const source = await getLocked(client, validId(id));
            const wasWhite = user.uid === source.white_uid;
            if (!wasWhite && user.uid !== source.black_uid) throw new GameError('Only the players can request a rematch.', 403);
            if (source.state.status !== 'finished' || source.state.engine || !source.state.control) {
                throw new GameError('A rematch is available after a completed human game.', 409);
            }
            if (source.state.rematchId) {
                game = await getLocked(client, source.state.rematchId);
                const previousStatus = game.state.status;
                expire(game.state, position(game.state), now);
                if (previousStatus !== game.state.status) await saveGame(client, game);
                if (game.state.status === 'cancelled') game = undefined;
            }
            if (!game) {
                const opponent = wasWhite ? source.black_uid : source.white_uid;
                await checkChallengeRecipient(client, user.uid, opponent);
                game = await createGame(client, user.uid, opponent, source.state.control, {
                    rated: source.state.rated, color: wasWhite ? 'black' : 'white', variant: source.state.variant, privateGame: source.state.privateGame,
                });
                game.state.rematchOf = source.id;
                source.state.rematchId = game.id;
                await saveGame(client, game);
                await saveGame(client, source);
            }
        } else {
            game = await getLocked(client, validId(id));
            now = Date.now();
            const hasMove = typeof input.move === 'string' && input.move.trim() && input.move.length <= 30;
            if (operation === 'move' && !hasMove) throw new GameError('Enter a move.');
            const wasPending = game.state.status === 'pending';
            play(game, user.uid, operation, hasMove ? input.move.trim() : null, now);
            await saveGame(client, game);
            if (wasPending && game.state.status === 'active') await recordStart(client, game.id, [game.white_uid, game.black_uid]);
        }
        await client.query('INSERT INTO game_requests (actor, request_id, operation, game_id) VALUES ($1, $2, $3, $4)',
            [user.uid, input.requestId, operation, game.id]);
        return snapshot(game, now);
    });
}

async function recentGames(uid, publicOnly = false) {
    const { rows } = await db.query(`${gameQuery}
        WHERE (g.white_uid = $1 OR g.black_uid = $1)
        AND (NOT $2::boolean OR g.state->>'status' IN ('active', 'finished') AND g.state->>'privateGame' IS DISTINCT FROM 'true')
        ORDER BY (NOT $2::boolean AND g.state->>'status' IN ('active', 'pending')) DESC, g.id DESC LIMIT 25`, [uid, publicOnly]);
    return rows.map(game => ({
        id: game.id, white: game.white_name, black: game.black_name,
        status: game.state.status, result: game.state.result, control: game.state.control || null, rated: game.state.rated === true,
        ...(game.state.status === 'pending' && game.state.challengeDeadline ? { challengeDeadline: game.state.challengeDeadline } : {}),
    }));
}

async function ratings(uid, variant = 'standard') {
    if (!Object.hasOwn(variants, variant)) throw new GameError('Choose a supported chess variant.');
    const { rows } = variant === 'standard' ?
        await db.query('SELECT category, elo, played FROM player_ratings WHERE uid = $1', [uid]) :
        await db.query('SELECT category, elo, played FROM variant_ratings WHERE uid = $1 AND variant = $2', [uid, variant]);
    return categories.map(category => rows.find(row => row.category === category) || { category, elo: 1500, played: 0 });
}

async function leaderboard(category = 'rapid', mode = 'standard') {
    const four = ['teams', 'ffa', 'bughouse', 'chaturaji'].includes(mode);
    if ((!four && !Object.hasOwn(variants, mode)) || !(four ? ['3+2', '5+2', '10+5'] : categories).includes(category)) {
        throw new GameError('Choose a valid leaderboard and time control.');
    }
    const control = four && mode !== 'teams' ? mode + ':' + category : category;
    const variant = !four && mode !== 'standard';
    const table = four ? 'four_player_ratings' : variant ? 'variant_ratings' : 'player_ratings';
    const column = four ? 'control' : 'category';
    const { rows } = await db.query(`SELECT p.uid, p.name, r.elo, r.played
        FROM ${table} r JOIN players p ON p.uid = r.uid
        WHERE r.${column} = $1 ${variant ? 'AND r.variant = $2' : ''} AND r.played > 0 AND p.discord_id ~ '^[0-9]{16,22}$'
            AND p.preferences->>'visibility' IS DISTINCT FROM 'private'
        ORDER BY r.elo DESC, r.uid LIMIT 50`, variant ? [control, mode] : [control]);
    let rank = 0;
    return rows.map((row, index) => {
        if (row.elo !== rows[index - 1]?.elo) rank = index + 1;
        return { rank, ...row };
    });
}

const preferenceOptions = {
    theme: ['device', 'light', 'dark', 'system'],
    board: ['device', 'lichess', 'green'],
    pace: presetNames,
    visibility: ['public', 'private'],
    moveConfirmation: ['never', 'daily', 'always'],
    incomingChallenges: ['everyone', 'friends', 'nobody'],
};
const defaultPreferences = {
    theme: 'device', board: 'device', pace: 'rapid', visibility: 'public',
    coordinates: true, legalMoves: true, animation: true, rated: false,
    discoverable: true, friendRequests: true, confirmResign: false, premoves: true, discordNotices: true,
    moveConfirmation: 'never',
    incomingChallenges: 'everyone',
    dailyReminders: false,
};

async function accountSettings(uid) {
    const { rows } = await db.query("SELECT bio, preferences FROM players WHERE uid = $1 AND discord_id NOT LIKE 'deleted:%'", [uid]);
    if (!rows[0]) throw new GameError('Player not found.', 404);
    return { bio: rows[0].bio, preferences: { ...defaultPreferences, ...rows[0].preferences } };
}

async function updateSettings(uid, input) {
    const { bio, preferences } = input || {};
    if (typeof bio !== 'string' || bio.length > 300 || bio.includes('\0')) throw new GameError('Use up to 300 characters for your bio.');
    const accepted = {};
    for (const key of Object.keys(defaultPreferences)) {
        if (['moveConfirmation', 'incomingChallenges', 'dailyReminders'].includes(key) && !Object.hasOwn(preferences || {}, key)) continue;
        const value = Object.hasOwn(preferences || {}, key) ? preferences[key] : undefined;
        if (preferenceOptions[key] ? !preferenceOptions[key].includes(value) : typeof value !== 'boolean') {
            throw new GameError('Choose valid profile and game settings.');
        }
        accepted[key] = value;
    }
    const { rowCount, rows } = await db.query(`UPDATE players SET bio = $2, preferences = preferences || $3::jsonb
        WHERE uid = $1 AND discord_id NOT LIKE 'deleted:%' RETURNING preferences`, [uid, bio.trim(), accepted]);
    if (!rowCount) throw new GameError('Player not found.', 404);
    return { bio: bio.trim(), preferences: { ...defaultPreferences, ...rows[0].preferences } };
}

async function publicProfile(id, viewer) {
    const byUsername = typeof id === 'string' && id.startsWith('@');
    const key = byUsername ? id.slice(1) : validId(id, 'a UID');
    if (byUsername && !usernamePattern.test(key)) throw new GameError('Player not found.', 404);
    const match = byUsername ? 'lower(p.username) = lower($1)' : 'p.uid = $1';
    const { rows } = await db.query(`SELECT p.uid, p.name, p.bio, p.username, p.preferences->>'visibility' AS visibility,
        p.preferences->>'friendRequests' IS DISTINCT FROM 'false' AS accepts_requests,
        p.preferences->>'incomingChallenges' IS DISTINCT FROM 'nobody' AS accepts_challenges,
        CASE WHEN f.accepted THEN 'friend' WHEN f.requested_by = $2 THEN 'outgoing'
             WHEN f.requested_by IS NOT NULL THEN 'incoming' END AS relationship
        FROM players p
        LEFT JOIN friendships f ON $2::bigint IS NOT NULL AND f.first_uid = LEAST(p.uid, $2) AND f.second_uid = GREATEST(p.uid, $2)
        WHERE ${match} AND p.discord_id NOT LIKE 'deleted:%' AND p.discord_id NOT LIKE 'engine:%'`, [key, viewer ?? null]);
    const account = rows[0];
    if (!account) throw new GameError('Player not found.', 404);
    const uid = account.uid;
    if (account.visibility === 'private' && viewer !== uid) throw new GameError('This player’s profile is private.', 403);
    const [scores, games, totals, headToHead, variantScores, fourScores] = await Promise.all([
        ratings(uid), recentGames(uid, viewer !== uid),
        db.query(`SELECT count(*)::integer AS played,
            count(*) FILTER (WHERE state->>'result' = '1/2-1/2')::integer AS draws,
            count(*) FILTER (WHERE (white_uid = $1 AND state->>'result' = '1-0')
                OR (black_uid = $1 AND state->>'result' = '0-1'))::integer AS wins
            FROM games WHERE (white_uid = $1 OR black_uid = $1) AND state->>'status' = 'finished'
                AND ($2::boolean OR state->>'privateGame' IS DISTINCT FROM 'true')`, [uid, viewer === uid]),
        viewer && viewer !== uid ? sharedGameRecord(uid, viewer) : null,
        db.query('SELECT variant, category, elo, played FROM variant_ratings WHERE uid = $1', [uid]),
        db.query('SELECT control, elo, played FROM four_player_ratings WHERE uid = $1', [uid]),
    ]);
    const { played, draws, wins } = totals.rows[0];
    const friendship = viewer && viewer !== uid ?
        { relationship: account.relationship, canRequest: account.accepts_requests,
            ...(account.accepts_challenges ? {} : { canChallenge: false }) } : null;
    return { uid, name: account.name, username: account.username, bio: account.bio, ratings: scores,
        variantRatings: variantScores.rows, fourPlayerRatings: fourScores.rows, games,
        record: { played, wins, draws, losses: played - wins - draws }, headToHead, friendship };
}

async function sharedGameRecord(opponent, viewer) {
    const pair = `((g.white_uid = $1 AND g.black_uid = $2) OR (g.white_uid = $2 AND g.black_uid = $1))
        AND g.state->>'status' = 'finished' AND g.state->>'result' IN ('1-0', '0-1', '1/2-1/2')`;
    const [scores, recent] = await Promise.all([
        db.query(`SELECT COALESCE(g.state->'control'->>'category',
                CASE WHEN g.state->'control'->>'untimed' = 'true' THEN 'untimed' ELSE 'other' END) AS category,
            count(*)::integer AS played,
            count(*) FILTER (WHERE g.state->>'result' = '1/2-1/2')::integer AS draws,
            count(*) FILTER (WHERE (g.white_uid = $1 AND g.state->>'result' = '1-0')
                OR (g.black_uid = $1 AND g.state->>'result' = '0-1'))::integer AS wins
            FROM games g WHERE ${pair} GROUP BY 1`, [viewer, opponent]),
        db.query(`${gameQuery} WHERE ${pair} ORDER BY g.id DESC LIMIT 10`, [viewer, opponent]),
    ]);
    return {
        scores: scores.rows.map(score => ({ ...score, losses: score.played - score.draws - score.wins })),
        games: recent.rows.map(({ id, white_name: white, black_name: black, state }) => ({
            id, white, black, result: state.result, control: state.control || null, rated: state.rated === true,
        })),
    };
}

async function expireGames() {
    const { rows } = await db.query(`SELECT id, white_uid FROM games WHERE
        (state->>'status' = 'pending' AND (state->>'challengeDeadline')::bigint <= $1)
        OR (state->>'status' = 'active' AND COALESCE((state->>'openingDeadline')::bigint, (state->>'startedAt')::bigint +
            (CASE WHEN jsonb_array_length(state->'history') % 2 = 0
            THEN state->>'whiteMs' ELSE state->>'blackMs' END)::bigint) <= $1)
        ORDER BY id LIMIT 50`, [Date.now()]);
    for (const { id, white_uid } of rows) await readGame(id, white_uid);
}

const friendshipQuery = `SELECT p.uid, p.name, p.username, CASE WHEN f.accepted THEN 'friend'
    WHEN f.requested_by = $1 THEN 'outgoing' WHEN f.requested_by IS NOT NULL THEN 'incoming' END AS relationship,
    p.preferences->>'friendRequests' IS DISTINCT FROM 'false' AS accepts_requests,
    p.preferences->>'incomingChallenges' IS DISTINCT FROM 'nobody' AS accepts_challenges
    FROM players p`;

function friendshipPerson({ username, accepts_requests: canRequest, accepts_challenges: canChallenge, ...person }) {
    return { ...person, ...(username ? { username } : {}), ...(canRequest ? {} : { canRequest: false }),
        ...(canChallenge ? {} : { canChallenge: false }) };
}

async function friends(uid) {
    const { rows } = await db.query(friendshipQuery + `
        JOIN friendships f ON (f.first_uid = $1 AND f.second_uid = p.uid) OR (f.second_uid = $1 AND f.first_uid = p.uid)
        WHERE p.discord_id NOT LIKE 'deleted:%' ORDER BY lower(p.name), p.uid`, [uid]);
    return rows.map(friendshipPerson);
}

async function pendingFriends(uid) {
    const { rows } = await db.query(`SELECT count(*)::int AS incoming FROM friendships WHERE NOT accepted
        AND (first_uid = $1 OR second_uid = $1) AND requested_by <> $1`, [uid]);
    return rows[0];
}

async function findPlayers(uid, query) {
    if (typeof query !== 'string' || !query.trim() || query.length > 100) throw new GameError('Enter a name or UID.');
    const raw = query.trim();
    const handle = raw.startsWith('@');
    const search = handle ? raw.slice(1) : raw;
    if (handle && !/^[a-z0-9_]{2,24}$/i.test(search)) throw new GameError('Enter at least two username characters.');
    if (search.length < 2 && !/^\d$/.test(search)) throw new GameError('Enter at least two letters or an exact UID.');
    const { rows } = await db.query(friendshipQuery + `
        LEFT JOIN friendships f ON f.first_uid = LEAST(p.uid, $1) AND f.second_uid = GREATEST(p.uid, $1)
        WHERE p.uid <> $1 AND p.discord_id NOT LIKE 'deleted:%' AND p.discord_id NOT LIKE 'engine:%'
            AND (p.preferences->>'discoverable' IS DISTINCT FROM 'false' OR f.accepted)
            AND ((length($2) >= 2 AND strpos(lower(p.username), lower($2)) = 1) OR (NOT $3 AND
                (p.uid::text = $2 OR (length($2) >= 2 AND strpos(lower(p.name), lower($2)) > 0))))
        ORDER BY (p.uid::text = $2 AND NOT $3) DESC, (lower(p.username) = lower($2)) DESC NULLS LAST,
            (strpos(lower(p.username), lower($2)) = 1) DESC NULLS LAST, lower(p.name), p.uid LIMIT 20`, [uid, search, handle]);
    return rows.map(friendshipPerson);
}

async function changeFriend(uid, target, operation) {
    validId(target, 'a UID');
    if (uid === target) throw new GameError('Choose another player.');
    if (!['request', 'accept', 'remove'].includes(operation)) throw new GameError('Unknown friendship action.');
    const pair = BigInt(uid) < BigInt(target) ? [uid, target] : [target, uid];
    return transaction(async client => {
        const active = await client.query(`SELECT uid, preferences FROM players WHERE uid IN ($1, $2) AND discord_id NOT LIKE 'deleted:%'
            AND discord_id NOT LIKE 'engine:%'
            ORDER BY uid FOR UPDATE`, pair);
        if (active.rowCount !== 2) throw new GameError('Player not found.', 404);
        if (operation === 'request') {
            if (active.rows.find(row => row.uid === target).preferences.friendRequests === false) {
                throw new GameError('This player has turned off friend requests.', 403);
            }
            await client.query(`INSERT INTO friendships (first_uid, second_uid, requested_by) VALUES ($1, $2, $3)
                ON CONFLICT DO NOTHING`, [...pair, uid]);
        } else if (operation === 'accept') {
            const result = await client.query(`UPDATE friendships SET accepted = true WHERE first_uid = $1 AND second_uid = $2
                AND (requested_by <> $3 OR accepted)`, [...pair, uid]);
            if (!result.rowCount) throw new GameError('There is no incoming request to accept.', 409);
        } else {
            await client.query('DELETE FROM friendships WHERE first_uid = $1 AND second_uid = $2', pair);
        }
    });
}

async function removeProfile(identity) {
    await transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock(2, 1)');
        const rooms = await client.query(`SELECT code, state FROM four_player_rooms
            WHERE (state->'seats') ? $1 ORDER BY code FOR UPDATE`, [identity.uid]);
        const result = await client.query(
            "UPDATE players SET discord_id = 'deleted:' || uid::text, name = 'Deleted player', username = NULL, bio = '', preferences = '{}' WHERE discord_id = $1 AND uid = $2 RETURNING uid",
            [identity.id, identity.uid],
        );
        if (!result.rowCount) throw new GameError('The profile is already unavailable.', 404);
        for (const room of rooms.rows) {
            const state = room.state;
            const seat = state.seats.indexOf(identity.uid);
            state.chat = (state.chat || []).filter(message => message.color !== seat);
            if (state.status === 'waiting') {
                state.seats[seat] = null;
                if (state.owner === identity.uid) {
                    state.status = 'cancelled';
                    state.reason = 'host closed room';
                }
            }
            await client.query('UPDATE four_player_rooms SET state = $2 WHERE code = $1', [room.code, state]);
        }
        await client.query('DELETE FROM game_requests WHERE actor = $1', [identity.uid]);
        await client.query('DELETE FROM friendships WHERE first_uid = $1 OR second_uid = $1', [identity.uid]);
        await client.query('DELETE FROM sound_packs WHERE author_uid = $1', [identity.uid]);
        await client.query('DELETE FROM lobby_queue WHERE uid = $1', [identity.uid]);
        await client.query('DELETE FROM game_messages WHERE sender_uid = $1', [identity.uid]);
        await client.query('DELETE FROM puzzle_attempts WHERE uid = $1', [identity.uid]);
        await client.query('DELETE FROM game_notifications WHERE uid = $1', [identity.uid]);
        await client.query('DELETE FROM four_player_notifications WHERE uid = $1', [identity.uid]);
        await client.query('DELETE FROM daily_notifications WHERE uid = $1', [identity.uid]);
        await client.query('DELETE FROM fair_play_reports WHERE reporter_uid = $1 OR player_uid = $1', [identity.uid]);
    });
}

module.exports = { db, initialize, player, readGame, changeGame, recentGames, ratings, leaderboard, expireGames,
    transaction, validId, createGame, getLocked, saveGame, accountSettings, updateSettings, publicProfile, setUsername,
    friends, pendingFriends, findPlayers, changeFriend, removeProfile };
