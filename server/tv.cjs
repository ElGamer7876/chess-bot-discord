const { db } = require('./store.cjs');
const { GameError, categories } = require('./game.mjs');

async function liveGames(category = 'all') {
    if (category !== 'all' && !categories.includes(category)) throw new GameError('Choose a valid time category.');
    const { rows } = await db.query(`SELECT g.id, w.name AS white, b.name AS black,
        g.state->'control' AS control, g.state->>'rated' = 'true' AS rated, g.state->>'variant' AS variant,
        COALESCE(wv.elo, wr.elo, 1500) AS white_elo, COALESCE(bv.elo, br.elo, 1500) AS black_elo
        FROM games g JOIN players w ON w.uid = g.white_uid JOIN players b ON b.uid = g.black_uid
        LEFT JOIN player_ratings wr ON wr.uid = w.uid AND wr.category = g.state->'control'->>'category' AND NOT (g.state ? 'variant')
        LEFT JOIN player_ratings br ON br.uid = b.uid AND br.category = g.state->'control'->>'category' AND NOT (g.state ? 'variant')
        LEFT JOIN variant_ratings wv ON wv.uid = w.uid AND wv.category = g.state->'control'->>'category' AND wv.variant = g.state->>'variant'
        LEFT JOIN variant_ratings bv ON bv.uid = b.uid AND bv.category = g.state->'control'->>'category' AND bv.variant = g.state->>'variant'
        WHERE g.state->>'status' = 'active' AND NOT (g.state ? 'engine')
            AND g.state->>'privateGame' IS DISTINCT FROM 'true'
            AND g.state->'control'->>'untimed' IS DISTINCT FROM 'true'
            AND w.preferences->>'visibility' IS DISTINCT FROM 'private'
            AND b.preferences->>'visibility' IS DISTINCT FROM 'private'
            AND ($1 = 'all' OR g.state->'control'->>'category' = $1)
            AND jsonb_array_length(g.state->'history') > 0
        ORDER BY rated DESC NULLS LAST, LEAST(COALESCE(wv.elo, wr.elo, 1500), COALESCE(bv.elo, br.elo, 1500)) DESC, g.id DESC
        LIMIT 16`, [category]);
    return rows;
}

async function liveFourPlayerGames() {
    const { rows } = await db.query(`SELECT room.code, room.state->>'mode' AS mode,
        room.state->>'control' AS control, room.state->>'rated' = 'true' AS rated,
        array_agg(player.name ORDER BY seat.ordinality) AS players
        FROM four_player_rooms room
        CROSS JOIN LATERAL jsonb_array_elements_text(room.state->'seats') WITH ORDINALITY AS seat(uid, ordinality)
        JOIN players player ON player.uid::text = seat.uid
        WHERE room.state->>'status' = 'active' AND room.state->>'visibility' = 'public'
            AND NOT (room.state ? 'engine') AND jsonb_array_length(room.state->'history') > 0
            AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements_text(room.state->'seats') AS member(uid)
                LEFT JOIN players account ON account.uid::text = member.uid
                WHERE account.uid IS NULL OR account.discord_id !~ '^[0-9]{16,22}$'
                    OR account.preferences->>'visibility' = 'private'
            )
        GROUP BY room.code, room.state ORDER BY (room.state->>'createdAt')::bigint DESC LIMIT 16`);
    return rows;
}

module.exports = { liveGames, liveFourPlayerGames };
