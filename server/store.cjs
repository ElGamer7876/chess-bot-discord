const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Pool } = require('pg');
const { GameError, newGame, play, position, expire, snapshot } = require('./game.mjs');

const db = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
db.on('error', error => console.error('PostgreSQL:', error.message));

const gameQuery = `SELECT g.*, w.name AS white_name, b.name AS black_name
    FROM games g JOIN players w ON w.uid = g.white_uid JOIN players b ON b.uid = g.black_uid`;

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
            const { minutes, increment } = input;
            if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180 ||
                !Number.isInteger(increment) || increment < 0 || increment > 60) {
                throw new GameError('Choose 1–180 minutes and an increment of 0–60 seconds.');
            }
            const created = await client.query('INSERT INTO games (white_uid, black_uid, state) VALUES ($1, $2, $3) RETURNING id',
                [user.uid, rival.uid, newGame(minutes, increment)]);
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

async function recentGames(uid) {
    const { rows } = await db.query(`${gameQuery}
        WHERE g.white_uid = $1 OR g.black_uid = $1 ORDER BY g.id DESC LIMIT 25`, [uid]);
    return rows.map(game => ({
        id: game.id, white: game.white_name, black: game.black_name,
        status: game.state.status, result: game.state.result,
    }));
}

async function removeProfile(identity) {
    await transaction(async client => {
        const result = await client.query(
            "UPDATE players SET discord_id = 'deleted:' || uid::text, name = 'Deleted player' WHERE discord_id = $1 AND uid = $2 RETURNING uid",
            [identity.id, identity.uid],
        );
        if (!result.rowCount) throw new GameError('The profile is already unavailable.', 404);
        await client.query('DELETE FROM game_requests WHERE actor = $1', [identity.uid]);
    });
}

module.exports = { db, initialize, player, readGame, changeGame, recentGames, removeProfile };
