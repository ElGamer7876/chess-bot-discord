const { db } = require('./store.cjs');
const { GameError, categories } = require('./game.mjs');

async function liveGames(category = 'all') {
    if (category !== 'all' && !categories.includes(category)) throw new GameError('Choose a valid time category.');
    const { rows } = await db.query(`SELECT g.id, w.name AS white, b.name AS black,
        g.state->'control' AS control, g.state->>'rated' = 'true' AS rated,
        COALESCE(wr.elo, 1500) AS white_elo, COALESCE(br.elo, 1500) AS black_elo
        FROM games g JOIN players w ON w.uid = g.white_uid JOIN players b ON b.uid = g.black_uid
        LEFT JOIN player_ratings wr ON wr.uid = w.uid AND wr.category = g.state->'control'->>'category'
        LEFT JOIN player_ratings br ON br.uid = b.uid AND br.category = g.state->'control'->>'category'
        WHERE g.state->>'status' = 'active' AND NOT (g.state ? 'engine')
            AND g.state->'control'->>'untimed' IS DISTINCT FROM 'true'
            AND w.preferences->>'visibility' IS DISTINCT FROM 'private'
            AND b.preferences->>'visibility' IS DISTINCT FROM 'private'
            AND ($1 = 'all' OR g.state->'control'->>'category' = $1)
            AND jsonb_array_length(g.state->'history') > 0
        ORDER BY rated DESC NULLS LAST, LEAST(COALESCE(wr.elo, 1500), COALESCE(br.elo, 1500)) DESC, g.id DESC
        LIMIT 16`, [category]);
    return rows;
}

module.exports = { liveGames };
