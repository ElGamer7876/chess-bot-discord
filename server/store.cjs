const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Pool } = require('pg');
const { GameError, newGame, timeControl, categories, presetNames, play, position, expire, snapshot } = require('./game.mjs');

const db = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
db.on('error', error => console.error('PostgreSQL:', error.message));

const gameQuery = `SELECT g.*, w.name AS white_name, b.name AS black_name,
    COALESCE(wr.elo, 1500) AS white_elo, COALESCE(br.elo, 1500) AS black_elo
    FROM games g JOIN players w ON w.uid = g.white_uid JOIN players b ON b.uid = g.black_uid
    LEFT JOIN player_ratings wr ON wr.uid = g.white_uid AND wr.category = g.state->'control'->>'category'
    LEFT JOIN player_ratings br ON br.uid = g.black_uid AND br.category = g.state->'control'->>'category'`;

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
    const current = await client.query('SELECT uid, name FROM players WHERE discord_id = $1', [id]);
    if (typeof name !== 'string' || !name.trim() || name.length > 100) {
        if (name === undefined && current.rowCount) return current.rows[0];
        throw new GameError('Invalid Discord identity.');
    }
    if (current.rows[0]?.name === name) return current.rows[0];
    if (current.rowCount) {
        const updated = await client.query('UPDATE players SET name = $2 WHERE discord_id = $1 RETURNING uid, name', [id, name]);
        if (!updated.rowCount) throw new GameError('The profile changed. Please sign in again.', 409);
        return updated.rows[0];
    }
    return (await client.query(`INSERT INTO players (discord_id, name) VALUES ($1, $2)
        ON CONFLICT (discord_id) DO UPDATE SET name = excluded.name RETURNING uid, name`, [id, name])).rows[0];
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
        if (game.state.status === 'pending' && uid !== game.white_uid && uid !== game.black_uid) {
            throw new GameError('Only the players in this challenge can view it.', 403);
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
        const ids = [game.white_uid, game.black_uid];
        await client.query(`INSERT INTO player_ratings (uid, category)
            SELECT uid, $2 FROM unnest($1::bigint[]) AS uid ORDER BY uid ON CONFLICT DO NOTHING`, [ids, category]);
        const { rows } = await client.query(`SELECT uid, elo FROM player_ratings
            WHERE uid = ANY($1::bigint[]) AND category = $2 ORDER BY uid FOR UPDATE`, [ids, category]);
        const white = rows.find(row => row.uid === game.white_uid).elo;
        const black = rows.find(row => row.uid === game.black_uid).elo;
        const score = { '1-0': 1, '0-1': 0, '1/2-1/2': 0.5 }[state.result];
        const delta = Math.round(32 * (score - 1 / (1 + 10 ** ((black - white) / 400))));
        await client.query(`UPDATE player_ratings SET played = played + 1,
            elo = elo + CASE WHEN uid = $1 THEN $4::integer ELSE -$4::integer END
            WHERE uid IN ($1, $2) AND category = $3`, [game.white_uid, game.black_uid, category, delta]);
        state.ratings = { white: { before: white, after: white + delta }, black: { before: black, after: black - delta } };
    }
    await client.query('UPDATE games SET state = $2 WHERE id = $1', [game.id, game.state]);
}

async function changeGame(actor, input, id) {
    if (!input || typeof input.requestId !== 'string' || !/^[\w-]{12,80}$/.test(input.requestId)) {
        throw new GameError('Invalid request ID.');
    }
    const operation = input.operation;
    if (!['challenge', 'accept', 'decline', 'cancel', 'move', 'draw', 'claim', 'resign'].includes(operation)) {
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
                const { rows } = await client.query("SELECT uid FROM players WHERE uid = $1 AND discord_id NOT LIKE 'deleted:%'",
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
            if (previous.operation !== operation || (id && previous.game_id !== id)) {
                throw new GameError('This request was already used for another action.', 409);
            }
            return snapshot(await getLocked(client, previous.game_id), Date.now());
        }

        let game;
        let now = Date.now();
        if (operation === 'challenge') {
            if (input.rated !== undefined && typeof input.rated !== 'boolean') throw new GameError('Choose rated or casual.');
            const control = timeControl(input);
            const created = await client.query('INSERT INTO games (white_uid, black_uid, state) VALUES ($1, $2, $3) RETURNING id',
                [user.uid, rival.uid, newGame(control.minutes, control.increment, control, input.rated === true)]);
            game = await getLocked(client, created.rows[0].id);
        } else {
            game = await getLocked(client, validId(id));
            now = Date.now();
            const hasMove = typeof input.move === 'string' && input.move.trim() && input.move.length <= 30;
            if (operation === 'move' && !hasMove) throw new GameError('Enter a move.');
            play(game, user.uid, operation, hasMove ? input.move.trim() : null, now);
            await saveGame(client, game);
        }
        await client.query('INSERT INTO game_requests (actor, request_id, operation, game_id) VALUES ($1, $2, $3, $4)',
            [user.uid, input.requestId, operation, game.id]);
        return snapshot(game, now);
    });
}

async function recentGames(uid, publicOnly = false) {
    const { rows } = await db.query(`${gameQuery}
        WHERE (g.white_uid = $1 OR g.black_uid = $1)
        AND (NOT $2::boolean OR g.state->>'status' IN ('active', 'finished')) ORDER BY g.id DESC LIMIT 25`, [uid, publicOnly]);
    return rows.map(game => ({
        id: game.id, white: game.white_name, black: game.black_name,
        status: game.state.status, result: game.state.result, control: game.state.control || null, rated: game.state.rated === true,
    }));
}

async function ratings(uid) {
    const { rows } = await db.query('SELECT category, elo, played FROM player_ratings WHERE uid = $1', [uid]);
    return categories.map(category => rows.find(row => row.category === category) || { category, elo: 1500, played: 0 });
}

const preferenceOptions = {
    theme: ['device', 'light', 'dark', 'system'],
    board: ['device', 'lichess', 'green'],
    pace: presetNames,
    visibility: ['public', 'private'],
};
const defaultPreferences = {
    theme: 'device', board: 'device', pace: 'rapid', visibility: 'public',
    coordinates: true, legalMoves: true, animation: true, rated: false,
    discoverable: true, friendRequests: true, confirmResign: false,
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
        const value = Object.hasOwn(preferences || {}, key) ? preferences[key] : undefined;
        if (preferenceOptions[key] ? !preferenceOptions[key].includes(value) : typeof value !== 'boolean') {
            throw new GameError('Choose valid profile and game settings.');
        }
        accepted[key] = value;
    }
    const { rowCount } = await db.query(`UPDATE players SET bio = $2, preferences = $3
        WHERE uid = $1 AND discord_id NOT LIKE 'deleted:%'`, [uid, bio.trim(), accepted]);
    if (!rowCount) throw new GameError('Player not found.', 404);
    return { bio: bio.trim(), preferences: accepted };
}

async function publicProfile(id, viewer) {
    const uid = validId(id, 'a UID');
    const { rows } = await db.query(`SELECT uid, name, bio, preferences->>'visibility' AS visibility
        FROM players WHERE uid = $1 AND discord_id NOT LIKE 'deleted:%'`, [uid]);
    const account = rows[0];
    if (!account) throw new GameError('Player not found.', 404);
    if (account.visibility === 'private' && viewer !== uid) throw new GameError('This player’s profile is private.', 403);
    const [scores, games, totals] = await Promise.all([
        ratings(uid), recentGames(uid, viewer !== uid),
        db.query(`SELECT count(*)::integer AS played,
            count(*) FILTER (WHERE state->>'result' = '1/2-1/2')::integer AS draws,
            count(*) FILTER (WHERE (white_uid = $1 AND state->>'result' = '1-0')
                OR (black_uid = $1 AND state->>'result' = '0-1'))::integer AS wins
            FROM games WHERE (white_uid = $1 OR black_uid = $1) AND state->>'status' = 'finished'`, [uid]),
    ]);
    const { played, draws, wins } = totals.rows[0];
    return { uid, name: account.name, bio: account.bio, ratings: scores, games,
        record: { played, wins, draws, losses: played - wins - draws } };
}

async function expireGames() {
    const { rows } = await db.query(`SELECT id FROM games WHERE state->>'status' = 'active'
        AND (state->>'startedAt')::bigint + ((CASE WHEN jsonb_array_length(state->'history') % 2 = 0
            THEN state->>'whiteMs' ELSE state->>'blackMs' END))::bigint <= $1
        ORDER BY id LIMIT 50`, [Date.now()]);
    for (const { id } of rows) await readGame(id);
}

const friendshipQuery = `SELECT p.uid, p.name, CASE WHEN f.accepted THEN 'friend'
    WHEN f.requested_by = $1 THEN 'outgoing' WHEN f.requested_by IS NOT NULL THEN 'incoming' END AS relationship
    FROM players p`;

async function friends(uid) {
    const { rows } = await db.query(friendshipQuery + `
        JOIN friendships f ON (f.first_uid = $1 AND f.second_uid = p.uid) OR (f.second_uid = $1 AND f.first_uid = p.uid)
        WHERE p.discord_id NOT LIKE 'deleted:%' ORDER BY lower(p.name), p.uid`, [uid]);
    return rows;
}

async function findPlayers(uid, query) {
    if (typeof query !== 'string' || !query.trim() || query.length > 100) throw new GameError('Enter a name or UID.');
    const search = query.trim();
    if (search.length < 2 && !/^\d$/.test(search)) throw new GameError('Enter at least two letters or an exact UID.');
    const { rows } = await db.query(friendshipQuery + `
        LEFT JOIN friendships f ON f.first_uid = LEAST(p.uid, $1) AND f.second_uid = GREATEST(p.uid, $1)
        WHERE p.uid <> $1 AND p.discord_id NOT LIKE 'deleted:%'
            AND (p.preferences->>'discoverable' IS DISTINCT FROM 'false' OR f.accepted)
            AND (p.uid::text = $2 OR (length($2) >= 2 AND strpos(lower(p.name), lower($2)) > 0))
        ORDER BY (p.uid::text = $2) DESC, lower(p.name), p.uid LIMIT 20`, [uid, search]);
    return rows;
}

async function changeFriend(uid, target, operation) {
    validId(target, 'a UID');
    if (uid === target) throw new GameError('Choose another player.');
    if (!['request', 'accept', 'remove'].includes(operation)) throw new GameError('Unknown friendship action.');
    const pair = BigInt(uid) < BigInt(target) ? [uid, target] : [target, uid];
    return transaction(async client => {
        const active = await client.query(`SELECT uid, preferences FROM players WHERE uid IN ($1, $2) AND discord_id NOT LIKE 'deleted:%'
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
        const result = await client.query(
            "UPDATE players SET discord_id = 'deleted:' || uid::text, name = 'Deleted player', bio = '', preferences = '{}' WHERE discord_id = $1 AND uid = $2 RETURNING uid",
            [identity.id, identity.uid],
        );
        if (!result.rowCount) throw new GameError('The profile is already unavailable.', 404);
        await client.query('DELETE FROM game_requests WHERE actor = $1', [identity.uid]);
        await client.query('DELETE FROM friendships WHERE first_uid = $1 OR second_uid = $1', [identity.uid]);
        await client.query('DELETE FROM sound_packs WHERE author_uid = $1', [identity.uid]);
    });
}

module.exports = { db, initialize, player, readGame, changeGame, recentGames, ratings, expireGames,
    transaction, validId, accountSettings, updateSettings, publicProfile, friends, findPlayers, changeFriend, removeProfile };
