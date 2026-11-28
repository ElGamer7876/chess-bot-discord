const { db, transaction, validId } = require('./store.cjs');
const { GameError } = require('./game.mjs');

async function access(client, game, uid, lock = '') {
    const { rowCount } = await client.query(`SELECT 1 FROM games WHERE id = $1 AND (white_uid = $2 OR black_uid = $2)
        AND state->>'status' IN ('active', 'finished') AND NOT (state ? 'engine')` + lock, [validId(game), uid]);
    if (!rowCount) throw new GameError('Chat is available to both players in an accepted game.', 403);
}

async function readChat(game, uid) {
    await access(db, game, uid);
    const { rows } = await db.query(`SELECT m.id, p.name, m.body, m.created_at
        FROM game_messages m JOIN players p ON p.uid = m.sender_uid
        WHERE m.game_id = $1 ORDER BY m.id DESC LIMIT 60`, [game]);
    return rows.reverse();
}

async function postChat(game, uid, message) {
    if (typeof message !== 'string' || !message.trim() || message.length > 500 || message.includes('\0')) {
        throw new GameError('Write a message of up to 500 characters.');
    }
    return transaction(async client => {
        await access(client, game, uid, ' FOR UPDATE');
        const { rows } = await client.query(`SELECT count(*)::integer AS count FROM game_messages
            WHERE game_id = $1 AND sender_uid = $2 AND created_at > now() - interval '10 seconds'`, [game, uid]);
        if (rows[0].count >= 5) throw new GameError('Wait a moment before sending another message.', 429);
        await client.query('INSERT INTO game_messages (game_id, sender_uid, body) VALUES ($1, $2, $3)', [game, uid, message.trim()]);
    });
}

module.exports = { readChat, postChat };
