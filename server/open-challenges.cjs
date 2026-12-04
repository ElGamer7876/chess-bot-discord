const { randomBytes } = require('node:crypto');
const { GameError, timeControl } = require('./game.mjs');
const { db, player, transaction, createGame } = require('./store.cjs');
const { variants } = require('../public/variants.mjs');

const query = `SELECT c.*, p.name AS creator, c.expires_at <= now() AS expired
    FROM open_challenges c JOIN players p ON p.uid = c.creator_uid
    WHERE c.code = $1 AND p.discord_id NOT LIKE 'deleted:%'`;

function view(row, uid) {
    return {
        code: row.code, creator: row.creator, creatorUid: row.creator_uid, control: row.control,
        rated: row.rated, color: row.color, variant: row.variant, listed: row.listed,
        private: row.private_game, mine: uid === row.creator_uid,
        status: row.game_id ? 'accepted' : row.cancelled_at ? 'cancelled' : row.expired ? 'expired' : 'open',
        game: row.game_id, expiresAt: row.expires_at,
    };
}

function codeValue(code) {
    if (typeof code !== 'string' || !/^[a-f0-9]{32}$/.test(code)) throw new GameError('Challenge not found.', 404);
    return code;
}

async function createOpenChallenge(actor, input) {
    if (typeof input.requestId !== 'string' || !/^[\w-]{12,80}$/.test(input.requestId)) throw new GameError('Invalid request ID.');
    const control = timeControl(input);
    const rated = input.rated ?? false;
    const listed = input.listed ?? false;
    if (typeof listed !== 'boolean') throw new GameError('Choose whether to list the game in the lobby.');
    const variant = input.variant ?? 'standard';
    if (!Object.hasOwn(variants, variant)) throw new GameError('Choose a supported variant.');
    const color = rated === true ? 'random' : input.color ?? 'random';
    if (typeof rated !== 'boolean' || rated && control.untimed || !['random', 'white', 'black'].includes(color)) {
        throw new GameError('Choose a valid color and game type.');
    }
    return transaction(async client => {
        const owner = await player(client, actor);
        await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [owner.uid]);
        const existing = (await client.query('SELECT code FROM open_challenges WHERE creator_uid = $1 AND request_id = $2',
            [owner.uid, input.requestId])).rows[0];
        const code = existing?.code || randomBytes(16).toString('hex');
        if (!existing) {
            const duration = control.days || control.untimed ? 86_400_000 : 600_000;
            await client.query(`INSERT INTO open_challenges (code, creator_uid, request_id, control, rated, color, expires_at, variant, listed, private_game)
                VALUES ($1, $2, $3, $4, $5, $6, now() + $7::integer * interval '1 millisecond', $8, $9, NOT $9)`,
            [code, owner.uid, input.requestId, control, rated, color, duration, variant, listed]);
        }
        return view((await client.query(query, [code])).rows[0], owner.uid);
    });
}

async function openChallenge(code, uid) {
    const row = (await db.query(query, [codeValue(code)])).rows[0];
    if (!row) throw new GameError('Challenge not found.', 404);
    return view(row, uid);
}

async function listedChallenges() {
    const { rows } = await db.query(`SELECT c.code, c.control, c.rated, c.variant, p.name AS creator,
        COALESCE(v.elo, r.elo, 1500) AS elo, COALESCE(v.played, r.played, 0) < 20 AS provisional
        FROM open_challenges c JOIN players p ON p.uid = c.creator_uid
        LEFT JOIN player_ratings r ON c.variant = 'standard' AND r.uid = p.uid AND r.category = c.control->>'category'
        LEFT JOIN variant_ratings v ON v.variant = c.variant AND v.uid = p.uid AND v.category = c.control->>'category'
        WHERE c.listed AND c.expires_at > now() AND c.cancelled_at IS NULL
          AND c.game_id IS NULL AND p.discord_id NOT LIKE 'deleted:%'
        ORDER BY c.expires_at, c.code LIMIT 40`);
    return rows.map(({ code, creator, control, rated, variant, elo, provisional }) =>
        ({ code, creator, control, rated, variant, elo: control.untimed ? null : elo, provisional }));
}

async function changeOpenChallenge(actor, code, action) {
    if (!['accept', 'cancel'].includes(action)) throw new GameError('Choose an action for this challenge.');
    return transaction(async client => {
        const { uid } = await player(client, actor);
        const row = (await client.query(query + ' FOR UPDATE OF c', [codeValue(code)])).rows[0];
        if (!row) throw new GameError('Challenge not found.', 404);
        if (action === 'cancel') {
            if (uid !== row.creator_uid) throw new GameError('Only the creator can cancel this challenge.', 403);
            if (row.game_id) throw new GameError('This challenge has already started.', 409);
            await client.query('UPDATE open_challenges SET cancelled_at = COALESCE(cancelled_at, now()) WHERE code = $1', [code]);
            return view({ ...row, cancelled_at: true }, uid);
        }
        if (uid === row.creator_uid) throw new GameError('Share the link so another player can join.', 409);
        if (row.accepted_by === uid) return view(row, uid);
        if (row.expired || row.cancelled_at || row.game_id) throw new GameError('This challenge is no longer open.', 409);
        const game = await createGame(client, row.creator_uid, uid, row.control, {
            rated: row.rated, color: row.color, active: true, variant: row.variant, privateGame: row.private_game,
        });
        await client.query('UPDATE open_challenges SET game_id = $2, accepted_by = $3 WHERE code = $1', [code, game.id, uid]);
        return view({ ...row, game_id: game.id }, uid);
    });
}

module.exports = { createOpenChallenge, openChallenge, changeOpenChallenge, listedChallenges };
