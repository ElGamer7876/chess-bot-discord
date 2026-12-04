import { makeFen } from 'chessops/fen';
import { makeUci, parseUci } from 'chessops/util';
import { normalizeMove } from 'chessops/chess';
import { parseSan } from 'chessops/san';
import store from './store.cjs';
import { GameError, position } from './game.mjs';
import { fairPlayProbe } from './engine.mjs';

const { db, transaction, validId, getLocked } = store;
const sampleLimit = 12;
const reviewers = new Set((process.env.FAIR_PLAY_REVIEWERS || '').split(',').map(id => id.trim()).filter(Boolean));

async function reportFairPlay(id, uid, reason) {
    if (!['engine', 'assistance', 'manipulation', 'other'].includes(reason)) throw new GameError('Choose a fair play reason.');
    await transaction(async client => {
        const game = await getLocked(client, validId(id));
        const rival = game.white_uid === uid ? game.black_uid : game.black_uid === uid ? game.white_uid : null;
        if (!rival || game.state.engine || !['active', 'finished'].includes(game.state.status)) {
            throw new GameError('Only players in a human game can file a report.', 403);
        }
        await client.query(`INSERT INTO fair_play_reports (game_id, reporter_uid, player_uid, reason)
            VALUES ($1, $2, $3, $4) ON CONFLICT (game_id, reporter_uid) DO NOTHING`, [id, uid, rival, reason]);
    });
}

function eligiblePosition(chess) {
    let legalChoices = 0;
    for (const squares of chess.allDests().values()) legalChoices += squares.size();
    return !chess.isCheck() && legalChoices >= 9;
}

async function scanFairPlayGame() {
    const { rows } = await db.query(`SELECT g.id, g.state, f.progress FROM games g
        LEFT JOIN fair_play_checks f ON g.id = f.game_id
        WHERE g.state->>'status' = 'finished' AND g.state->>'rated' = 'true'
          AND COALESCE(g.state->>'variant', 'standard') = 'standard'
          AND NOT (g.state ? 'engine') AND jsonb_array_length(g.state->'history') >= 28
          AND f.completed_at IS NULL ORDER BY g.id LIMIT 1`);
    const game = rows[0];
    if (!game) return;
    const moves = game.state.history;
    const progress = game.progress || { index: 10, white: [], black: [] };
    while (progress.index < moves.length) {
        const ply = progress.index++;
        const side = ply % 2 === 0 ? 'white' : 'black';
        if (progress[side].length >= sampleLimit) continue;
        const { chess } = position({ history: moves.slice(0, ply) });
        if (!eligiblePosition(chess)) continue;
        const task = fairPlayProbe(makeFen(chess.toSetup()));
        if (!task) return;
        const signal = await task;
        const played = makeUci(normalizeMove(chess, parseSan(chess, moves[ply])));
        const evaluation = signal.evaluation;
        if (signal.move && evaluation?.type === 'cp' && Math.abs(evaluation.value) < 350) {
            const best = makeUci(normalizeMove(chess, parseUci(signal.move)));
            progress[side].push({ ply, agreement: best === played, elapsed: game.state.moveTimes?.[ply] ?? null });
        }
        break;
    }
    const completed = progress.index >= moves.length || progress.white.length >= sampleLimit && progress.black.length >= sampleLimit;
    await db.query(`INSERT INTO fair_play_checks (game_id, progress, completed_at)
        VALUES ($1, $2, CASE WHEN $3 THEN now() ELSE NULL END)
        ON CONFLICT (game_id) DO UPDATE SET progress = excluded.progress, completed_at = excluded.completed_at`, [game.id, progress, completed]);
}

async function fairPlayReview(discordId) {
    if (!reviewers.has(discordId)) throw new GameError('Fair play review is available to authorized moderators.', 403);
    const [reports, signals] = await Promise.all([
        db.query(`SELECT r.game_id, r.reporter_uid, r.player_uid, p.name, r.reason, r.created_at
            FROM fair_play_reports r JOIN players p ON p.uid = r.player_uid
            ORDER BY r.created_at DESC LIMIT 100`),
        db.query(`WITH sampled AS (
            SELECT c.game_id, g.white_uid AS uid, c.progress->'white' AS moves FROM fair_play_checks c JOIN games g ON g.id = c.game_id
            WHERE c.completed_at IS NOT NULL
            UNION ALL
            SELECT c.game_id, g.black_uid, c.progress->'black' FROM fair_play_checks c JOIN games g ON g.id = c.game_id
            WHERE c.completed_at IS NOT NULL
        ), agreement AS (
            SELECT s.uid, s.game_id, count(*)::integer AS samples,
            count(*) FILTER (WHERE m->>'agreement' = 'true')::integer AS matches
            FROM sampled s CROSS JOIN LATERAL jsonb_array_elements(s.moves) AS m GROUP BY s.uid, s.game_id
            HAVING count(*) >= 8 AND count(*) FILTER (WHERE m->>'agreement' = 'true') * 10 >= count(*) * 9
        ) SELECT a.uid, p.name, array_agg(a.game_id ORDER BY a.game_id DESC) AS games,
            sum(a.matches)::integer AS matches, sum(a.samples)::integer AS samples
        FROM agreement a JOIN players p ON p.uid = a.uid WHERE p.discord_id NOT LIKE 'deleted:%'
        GROUP BY a.uid, p.name HAVING count(*) >= 2 ORDER BY max(a.game_id) DESC LIMIT 50`),
    ]);
    return { reports: reports.rows, signals: signals.rows };
}

export { reportFairPlay, scanFairPlayGame, fairPlayReview };
