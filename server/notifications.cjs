const { db, validId } = require('./store.cjs');
const { GameError } = require('./game.mjs');

const noticeQuery = `SELECT n.game_id AS game, n.uid, p.discord_id AS discord_id,
    CASE WHEN g.white_uid = n.uid THEN 'white' ELSE 'black' END AS color,
    CASE WHEN g.white_uid = n.uid THEN b.name ELSE w.name END AS opponent
    FROM game_notifications n JOIN games g ON n.game_id = g.id
    JOIN players p ON p.uid = n.uid JOIN players w ON w.uid = g.white_uid JOIN players b ON b.uid = g.black_uid`;

async function webNotices(uid) {
    const { rows } = await db.query(noticeQuery + `
        WHERE n.uid = $1 AND n.read_at IS NULL AND g.state->>'status' = 'active'
        AND n.created_at >= now() - interval '1 day' ORDER BY n.game_id DESC LIMIT 5`, [uid]);
    return rows.map(({ game, color, opponent }) => ({ game, color, opponent }));
}

async function readNotice(uid, game) {
    await db.query('UPDATE game_notifications SET read_at = now() WHERE game_id = $1 AND uid = $2', [validId(game), uid]);
}

async function leaseDiscordNotices() {
    const { rows } = await db.query(`WITH due AS (${noticeQuery}
        WHERE n.dm_finished_at IS NULL AND (n.dm_lease IS NULL OR n.dm_lease < now())
          AND p.discord_id ~ '^[0-9]{16,22}$' AND p.preferences->>'discordNotices' IS DISTINCT FROM 'false'
          AND g.state->>'status' = 'active' AND n.created_at >= now() - interval '15 minutes'
        ORDER BY n.game_id LIMIT 8 FOR UPDATE OF n SKIP LOCKED)
        UPDATE game_notifications n SET dm_lease = now() + interval '1 minute' FROM due
        WHERE n.game_id = due.game AND n.uid = due.uid
        RETURNING due.game, due.uid, due.discord_id, due.color, due.opponent`);
    return rows;
}

async function finishDiscordNotice({ game, uid, disposition } = {}) {
    if (!['done', 'retry'].includes(disposition)) throw new GameError('Invalid notification result.');
    await db.query(`UPDATE game_notifications
        SET dm_finished_at = CASE WHEN $3 = 'done' THEN now() ELSE NULL END, dm_lease = now() + interval '30 seconds'
        WHERE game_id = $1 AND uid = $2 AND dm_finished_at IS NULL`,
        [validId(game), validId(uid, 'a UID'), disposition]);
}

async function leaseFourPlayerNotices() {
    const { rows } = await db.query(`WITH due AS (
        SELECT n.code, n.uid, p.discord_id, r.state->>'mode' AS mode
        FROM four_player_notifications n JOIN players p ON p.uid = n.uid
        JOIN four_player_rooms r ON r.code = n.code
        WHERE n.dm_finished_at IS NULL AND (n.dm_lease IS NULL OR n.dm_lease < now())
            AND p.discord_id ~ '^[0-9]{16,22}$' AND p.preferences->>'discordNotices' IS DISTINCT FROM 'false'
            AND r.state->>'status' = 'active' AND n.created_at >= now() - interval '15 minutes'
        ORDER BY n.created_at LIMIT 8 FOR UPDATE OF n SKIP LOCKED)
        UPDATE four_player_notifications n SET dm_lease = now() + interval '1 minute' FROM due
        WHERE n.code = due.code AND n.uid = due.uid
        RETURNING due.code, due.uid, due.discord_id, due.mode`);
    return rows;
}

async function finishFourPlayerNotice({ code, uid, disposition } = {}) {
    if (typeof code !== 'string' || !/^[a-f0-9]{32}$/.test(code) || !['done', 'retry'].includes(disposition)) {
        throw new GameError('Invalid notification result.');
    }
    await db.query(`UPDATE four_player_notifications
        SET dm_finished_at = CASE WHEN $3 = 'done' THEN now() ELSE NULL END, dm_lease = now() + interval '30 seconds'
        WHERE code = $1 AND uid = $2 AND dm_finished_at IS NULL`, [code, validId(uid, 'a UID'), disposition]);
}

module.exports = { webNotices, readNotice, leaseDiscordNotices, finishDiscordNotice, leaseFourPlayerNotices, finishFourPlayerNotice };

