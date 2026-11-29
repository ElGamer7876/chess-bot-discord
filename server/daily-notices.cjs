const { db, validId } = require('./store.cjs');
const { GameError } = require('./game.mjs');

async function leaseDailyNotices(now = Date.now()) {
    const { rows } = await db.query(`WITH active AS (
        SELECT g.id AS game, g.state, g.white_uid, g.black_uid,
            jsonb_array_length(g.state->'history') AS ply
        FROM games g WHERE g.state->>'status' = 'active'
            AND g.state->'control'->>'category' = 'daily' AND NOT (g.state ? 'engine')
    ), turns AS (
        SELECT game, ply, CASE WHEN ply % 2 = 0 THEN white_uid ELSE black_uid END AS uid,
            CASE WHEN ply % 2 = 0 THEN black_uid ELSE white_uid END AS rival,
            COALESCE((state->>'openingDeadline')::bigint, (state->>'startedAt')::bigint +
                (CASE WHEN ply % 2 = 0 THEN state->>'whiteMs' ELSE state->>'blackMs' END)::bigint) AS deadline
        FROM active
    ), notices AS (
        SELECT t.game, t.ply, t.uid, t.deadline, p.discord_id, opponent.name AS opponent,
            CASE WHEN t.deadline <= $1::bigint + 3600000 THEN 'deadline' ELSE 'turn' END AS kind
        FROM turns t JOIN players p ON p.uid = t.uid JOIN players opponent ON opponent.uid = t.rival
        WHERE p.preferences->>'dailyReminders' = 'true' AND p.discord_id ~ '^[0-9]{16,22}$'
            AND opponent.discord_id NOT LIKE 'deleted:%'
            AND t.deadline > $1::bigint AND (t.ply > 0 OR t.deadline <= $1::bigint + 3600000)
    ), due AS (
        SELECT n.* FROM notices n LEFT JOIN daily_notifications d ON d.game_id = n.game AND d.ply = n.ply AND d.kind = n.kind
        WHERE d.finished_at IS NULL AND (d.lease_until IS NULL OR d.lease_until < now())
        ORDER BY n.deadline, n.game LIMIT 8
    ), leased AS (
        INSERT INTO daily_notifications (game_id, uid, ply, kind, lease_until)
            SELECT game, uid, ply, kind, now() + interval '1 minute' FROM due
        ON CONFLICT (game_id, ply, kind) DO UPDATE SET lease_until = excluded.lease_until
            WHERE daily_notifications.finished_at IS NULL AND daily_notifications.lease_until < now()
        RETURNING game_id, ply, kind
    )
    SELECT d.* FROM due d JOIN leased l ON l.game_id = d.game AND l.ply = d.ply AND l.kind = d.kind`, [now]);
    return rows;
}

async function finishDailyNotice({ game, uid, ply, kind, disposition } = {}) {
    if (!['done', 'retry'].includes(disposition) || !['turn', 'deadline'].includes(kind) ||
        !Number.isInteger(ply) || ply < 0 || ply > 2147483647) throw new GameError('Invalid Daily reminder result.');
    await db.query(`UPDATE daily_notifications
        SET finished_at = CASE WHEN $5 = 'done' THEN now() ELSE NULL END, lease_until = now() + interval '30 seconds'
        WHERE game_id = $1 AND uid = $2 AND ply = $3 AND kind = $4 AND finished_at IS NULL`,
    [validId(game), validId(uid, 'a UID'), ply, kind, disposition]);
}

module.exports = { leaseDailyNotices, finishDailyNotice };
