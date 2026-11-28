const { createHash } = require('node:crypto');
const { db, transaction, validId } = require('./store.cjs');
const { GameError } = require('./game.mjs');

async function listSoundPacks({ owner, query = '', before }) {
    if (typeof query !== 'string' || query.length > 100) throw new GameError('Use up to 100 characters to search.');
    if (before !== undefined) validId(before, 'a sound pack ID');
    const limit = 18;
    const { rows } = await db.query(`SELECT s.id, p.name AS author, s.manifest->>'name' AS name,
        s.manifest->>'description' AS description, s.published
        FROM sound_packs s JOIN players p ON p.uid = s.author_uid
        WHERE CASE WHEN $1::bigint IS NULL THEN s.published ELSE s.author_uid = $1 END
            AND p.discord_id NOT LIKE 'deleted:%'
            AND ($2 = '' OR strpos(lower(s.manifest->>'name'), lower($2)) > 0 OR strpos(lower(p.name), lower($2)) > 0)
            AND ($3::bigint IS NULL OR s.id < $3)
        ORDER BY s.id DESC LIMIT $4`, [owner || null, query.trim(), before || null, limit + 1]);
    return { packs: rows.slice(0, limit), next: rows.length > limit ? rows[limit - 1].id : null };
}

async function soundPack(id, viewer) {
    const { rows } = await db.query(`SELECT s.manifest FROM sound_packs s JOIN players p ON p.uid = s.author_uid
        WHERE s.id = $1 AND (s.published OR s.author_uid = $2) AND p.discord_id NOT LIKE 'deleted:%'`,
        [validId(id, 'a sound pack ID'), viewer || null]);
    if (!rows[0]) throw new GameError('Sound pack not found.', 404);
    return rows[0].manifest;
}

async function publishSoundPack(uid, manifest) {
    const hash = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    return transaction(async client => {
        const owner = await client.query("SELECT 1 FROM players WHERE uid = $1 AND discord_id NOT LIKE 'deleted:%' FOR UPDATE", [uid]);
        if (!owner.rowCount) throw new GameError('Sign in with Discord again.', 401);
        const existing = await client.query(`UPDATE sound_packs SET published = true
            WHERE author_uid = $1 AND content_hash = $2 RETURNING id`, [uid, hash]);
        if (existing.rowCount) return existing.rows[0];
        const quota = await client.query('SELECT count(*)::integer AS count FROM sound_packs WHERE author_uid = $1', [uid]);
        if (quota.rows[0].count >= 10) throw new GameError('You can save at most 10 community sound packs.', 409);
        const { rows } = await client.query(`INSERT INTO sound_packs (author_uid, content_hash, manifest)
            VALUES ($1, $2, $3) RETURNING id`, [uid, hash, manifest]);
        return rows[0];
    });
}

async function setSoundPackVisibility(uid, id, published) {
    if (typeof published !== 'boolean') throw new GameError('Choose whether to publish the sound pack.');
    const result = await db.query('UPDATE sound_packs SET published = $3 WHERE author_uid = $1 AND id = $2',
        [uid, validId(id, 'a sound pack ID'), published]);
    if (!result.rowCount) throw new GameError('Sound pack not found.', 404);
}

module.exports = { listSoundPacks, soundPack, publishSoundPack, setSoundPackVisibility };
