const { db, transaction, createGame } = require('./store.cjs');
const { GameError, timeControl, presetNames } = require('./game.mjs');

const activeWindow = "interval '90 seconds'";

async function lobbyCounts() {
    const [games, queue] = await Promise.all([
        db.query(`SELECT g.state->'control'->>'preset' AS preset, count(DISTINCT seat.uid)::integer AS count
            FROM games g CROSS JOIN LATERAL (VALUES (g.white_uid), (g.black_uid)) AS seat(uid)
            JOIN players p ON p.uid = seat.uid
            WHERE g.state->>'status' = 'active' AND g.state->'control'->>'preset' IS NOT NULL
              AND p.discord_id NOT LIKE 'engine:%' AND p.discord_id NOT LIKE 'deleted:%'
            GROUP BY g.state->'control'->>'preset'`),
        db.query(`SELECT preset, count(*)::integer AS count FROM lobby_queue
            WHERE game_id IS NULL AND touched_at >= now() - ${activeWindow} GROUP BY preset`),
    ]);
    return Object.fromEntries(presetNames.map(preset => [preset, {
        playing: games.rows.find(row => row.preset === preset)?.count || 0,
        waiting: queue.rows.find(row => row.preset === preset)?.count || 0,
    }]));
}

async function lobbyAction(uid, input = {}) {
    const action = input.action;
    if (action === 'leave' || action === 'ack') {
        if (action === 'ack') {
            if (typeof input.game !== 'string' || !/^[1-9]\d{0,18}$/.test(input.game)) throw new GameError('Invalid game number.');
            await db.query('DELETE FROM lobby_queue WHERE uid = $1 AND game_id::text = $2', [uid, input.game]);
            return {};
        }
        const { rows } = await db.query('DELETE FROM lobby_queue WHERE uid = $1 RETURNING game_id', [uid]);
        return rows[0]?.game_id ? { game: rows[0].game_id } : {};
    }
    if (action === 'poll') {
        const { rows } = await db.query(`UPDATE lobby_queue SET touched_at = now() WHERE uid = $1
            AND (game_id IS NOT NULL OR touched_at >= now() - ${activeWindow}) RETURNING preset, rated, color, game_id`, [uid]);
        if (!rows[0]) return {};
        return rows[0].game_id ? { game: rows[0].game_id } : lobbyAction(uid, { ...rows[0], action: 'join', polling: true });
    }
    if (action !== 'join' || !presetNames.includes(input.preset) || typeof input.rated !== 'boolean' ||
        !['white', 'black', 'random'].includes(input.color)) throw new GameError('Choose a time control and game type.');
    const { preset, rated } = input;
    const color = rated ? 'random' : input.color;
    const control = timeControl({ preset });
    return transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock(2, 0)');
        const identity = await client.query("SELECT 1 FROM players WHERE uid = $1 AND discord_id NOT LIKE 'deleted:%' FOR KEY SHARE", [uid]);
        if (!identity.rowCount) throw new GameError('Sign in with Discord again.', 401);
        const previous = (await client.query('SELECT game_id, preset, rated, color FROM lobby_queue WHERE uid = $1 FOR UPDATE', [uid])).rows[0];
        if (previous?.game_id) return { game: previous.game_id };
        if (input.polling && (!previous || previous.preset !== preset || previous.rated !== rated || previous.color !== color)) return {};
        const { rows } = await client.query('SELECT elo FROM player_ratings WHERE uid = $1 AND category = $2', [uid, control.category]);
        const elo = rows[0]?.elo ?? 1500;
        const rival = (await client.query(`SELECT q.uid, q.color FROM lobby_queue q
            JOIN players p ON p.uid = q.uid WHERE q.uid <> $1 AND q.preset = $2 AND q.rated = $3
              AND q.game_id IS NULL AND q.touched_at >= now() - ${activeWindow}
              AND p.discord_id NOT LIKE 'deleted:%'
              AND ($4 = 'random' OR q.color = 'random' OR q.color <> $4)
              AND (NOT $3 OR abs(q.elo - $5) <= LEAST(600, 200 + extract(epoch FROM now() - q.joined_at) * 10))
            ORDER BY q.joined_at LIMIT 1 FOR UPDATE OF q`, [uid, preset, rated, color, elo])).rows[0];
        if (!rival) {
            await client.query(`INSERT INTO lobby_queue (uid, preset, rated, color, elo) VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (uid) DO UPDATE SET preset = excluded.preset, rated = excluded.rated, elo = excluded.elo,
                    color = excluded.color, touched_at = now(), joined_at = CASE
                        WHEN lobby_queue.preset = excluded.preset AND lobby_queue.rated = excluded.rated
                        AND lobby_queue.color = excluded.color AND lobby_queue.touched_at >= now() - ${activeWindow}
                        THEN lobby_queue.joined_at ELSE now() END`, [uid, preset, rated, color, elo]);
            return { waiting: preset };
        }
        const chosen = color === 'random' && rival.color !== 'random' ?
            (rival.color === 'white' ? 'black' : 'white') : color;
        const game = await createGame(client, uid, rival.uid, control, { rated, color: chosen, active: true });
        await client.query('UPDATE lobby_queue SET game_id = $2 WHERE uid = $1', [rival.uid, game.id]);
        await client.query(`INSERT INTO lobby_queue (uid, preset, rated, color, elo, game_id) VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (uid) DO UPDATE SET game_id = excluded.game_id`, [uid, preset, rated, color, elo, game.id]);
        return { game: game.id };
    });
}

module.exports = { lobbyCounts, lobbyAction };
