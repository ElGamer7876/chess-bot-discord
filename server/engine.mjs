import { spawn, spawnSync } from 'node:child_process';
import { constants, accessSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomInt } from 'node:crypto';
import store from './store.cjs';
import { GameError, play, position, snapshot, timeControl } from './game.mjs';
import { engineFen, fairyVariants, legalEngineMove, normalizeEngineMove } from './engine-variants.mjs';
import { variantPosition } from './variant-rules.mjs';
import { variants } from '../public/variants.mjs';

const { db, transaction, createGame, getLocked, saveGame, readGame } = store;

const binary = process.env.CHESS_ENGINE_PATH || '/srv/apps/chess-bot/engine/stockfish';
const fairyBinary = process.env.CHESS_FAIRY_ENGINE_PATH || '/srv/apps/chess-bot/engine/fairy-stockfish';
let busy = false;
let fairySupport;

function advertisedVariants(line) {
    return line.split(' var ').slice(1);
}

function engineAvailable(variant = 'standard') {
    if (!Object.hasOwn(variants, variant)) return false;
    try {
        const fairy = fairyVariants[variant];
        accessSync(fairy ? fairyBinary : binary, constants.X_OK);
        if (!fairy) return true;
        const modified = statSync(fairyBinary).mtimeMs;
        if (fairySupport?.modified !== modified) {
            const probe = spawnSync(fairyBinary, [], { input: 'uci\nquit\n', encoding: 'utf8', timeout: 2000, windowsHide: true });
            const lines = probe.stdout?.split(/\r?\n/) || [];
            const option = lines.find(line => line.startsWith('option name UCI_Variant '));
            if (probe.status !== 0 || !option || !lines.some(line => /^id name Fairy-Stockfish\b/i.test(line))) return false;
            fairySupport = { modified, names: new Set(advertisedVariants(option)) };
        }
        return fairySupport.names.has(fairy);
    } catch {
        return false;
    }
}

function search(fen, elo, ms, variant = 'standard') {
    if (!engineAvailable(variant)) throw new GameError('The engine for this variant is temporarily unavailable.', 503);
    if (busy) throw new GameError('Stockfish is busy. Please try again shortly.', 503);
    busy = true;
    return new Promise((resolve, reject) => {
        const fairy = fairyVariants[variant];
        const engine = spawn(fairy ? fairyBinary : binary, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        const lines = createInterface({ input: engine.stdout });
        let completed = false;
        let evaluation = null;
        let verified = false;
        let supported = false;
        let strength = null;
        const send = line => engine.stdin.write(line + '\n');
        const finish = (error, result) => {
            if (completed) return;
            completed = true;
            clearTimeout(timeout);
            lines.close();
            engine.kill();
            busy = false;
            if (error) reject(error);
            else resolve(result);
        };
        const timeout = setTimeout(() => finish(new GameError('Stockfish did not respond in time.', 503)), 6000);
        engine.on('error', () => finish(new GameError('Stockfish could not start.', 503)));
        engine.stdin.on('error', () => finish(new GameError('Stockfish could not receive the position.', 503)));
        engine.on('close', () => finish(new GameError('Stockfish did not finish the search.', 503)));
        lines.on('line', line => {
            if (fairy ? /^id name Fairy-Stockfish\b/i.test(line) : line === 'id name Stockfish 19') verified = true;
            if (fairy && line.startsWith('option name UCI_Variant ')) {
                supported = advertisedVariants(line).includes(fairy);
            }
            const eloLimits = /^option name UCI_Elo type spin default \d+ min (\d+) max (\d+)$/.exec(line);
            if (eloLimits) strength = eloLimits.slice(1).map(Number);
            if (line === 'uciok') {
                if (!verified || (fairy && !supported)) return finish(new GameError('The installed engine does not support this variant.', 503));
                send('setoption name Threads value 1');
                send('setoption name Hash value 16');
                if (fairy) send('setoption name UCI_Variant value ' + fairy);
                if (variant === 'chess960') send('setoption name UCI_Chess960 value true');
                if (elo !== undefined && strength && elo >= strength[0]) {
                    send('setoption name UCI_LimitStrength value true');
                    send('setoption name UCI_Elo value ' + Math.min(strength[1], elo));
                } else if (elo !== undefined) {
                    send('setoption name Skill Level value ' + Math.max(0, Math.round((elo - 900) / 150)));
                }
                send('isready');
            } else if (line === 'readyok') {
                send('position fen ' + fen);
                send('go movetime ' + ms);
            } else if (line.startsWith('info depth ')) {
                const score = /\bscore (cp|mate) (-?\d+)\s/.exec(line);
                if (score && !/\b(?:upperbound|lowerbound)\b/.test(line)) {
                    evaluation = {
                        type: score[1], value: Number(score[2]),
                        line: line.match(/\bpv (.*)$/)?.[1].split(' ').slice(0, 10)
                            .map(move => normalizeEngineMove(move, variant)).filter(Boolean) || [],
                    };
                }
            } else if (line.startsWith('bestmove ')) {
                const candidate = line.split(' ')[1];
                const move = normalizeEngineMove(candidate, variant);
                finish(null, { move, evaluation });
            }
        });
        send('uci');
    });
}

function fairPlayProbe(fen) {
    return busy || !engineAvailable() ? null : search(fen, undefined, 240);
}

async function botGame(actor, input = {}) {
    const variant = input.variant ?? 'standard';
    if (!Object.hasOwn(variants, variant)) throw new GameError('Choose a supported chess variant.');
    if (!engineAvailable(variant)) throw new GameError('The engine for this variant is temporarily unavailable.', 503);
    const control = timeControl(input);
    const { customElo, minElo, maxElo } = input;
    if (customElo !== undefined && (!Number.isInteger(customElo) || customElo < 600 || customElo > 3190)) {
        throw new GameError('Choose a custom Elo between 600 and 3190.');
    }
    const range = minElo !== undefined || maxElo !== undefined;
    if (range && (customElo !== undefined || !Number.isInteger(minElo) || !Number.isInteger(maxElo) ||
        minElo < 600 || maxElo > 3190 || minElo > maxElo)) {
        throw new GameError('Choose a minimum and maximum Stockfish Elo between 600 and 3190.');
    }
    const rated = customElo === undefined && !range && input.rated === true;
    return transaction(async client => {
        const { rows } = variant === 'standard' ?
            await client.query('SELECT elo FROM player_ratings WHERE uid = $1 AND category = $2', [actor.uid, control.category]) :
            await client.query('SELECT elo FROM variant_ratings WHERE uid = $1 AND category = $2 AND variant = $3', [actor.uid, control.category, variant]);
        const elo = range ? randomInt(minElo, maxElo + 1) : customElo ?? rows[0]?.elo ?? 1500;
        const engineName = fairyVariants[variant] ? 'Fairy-Stockfish' : 'Stockfish 19';
        const engineId = fairyVariants[variant] ? 'engine:fairy-stockfish' : 'engine:stockfish19';
        await client.query('INSERT INTO players (discord_id, name) VALUES ($1, $2) ON CONFLICT (discord_id) DO NOTHING', [engineId, engineName]);
        const engine = (await client.query('SELECT uid FROM players WHERE discord_id = $1', [engineId])).rows[0];
        const game = await createGame(client, actor.uid, engine.uid, control, {
            rated, variant, color: input.color ?? 'random', active: true, engine: { uid: engine.uid, elo },
        });
        return snapshot(game, Date.now());
    });
}

async function playEngineTurn() {
    if (busy) return;
    const enabled = Object.keys(variants).filter(engineAvailable);
    if (!enabled.length) return;
    const { rows } = await db.query(`SELECT id, state FROM games WHERE state->>'status' = 'active' AND state ? 'engine'
        AND state->'engine'->>'uid' = (CASE WHEN jsonb_array_length(state->'history') % 2 = 0 THEN white_uid ELSE black_uid END)::text
        AND COALESCE(state->>'variant', 'standard') = ANY($1::text[])
        ORDER BY (state->>'startedAt')::bigint LIMIT 1`, [enabled]);
    if (!rows[0]) return;
    const { id, state } = rows[0];
    if (busy) return;
    const variant = state.variant || 'standard';
    const { chess } = position(state);
    const response = await search(engineFen(chess, variant), state.engine.elo, 180, variant);
    const move = legalEngineMove(chess, variant, response.move);
    if (!move) return;
    await transaction(async client => {
        const game = await getLocked(client, id);
        if (game.state.status !== 'active' || game.state.history.length !== state.history.length) return;
        const draw = state.history.length >= 12 && game.state.drawOffer && response.evaluation?.type === 'cp' &&
            Math.abs(response.evaluation.value) <= 35;
        play(game, state.engine.uid, draw ? 'draw' : 'move', move, Date.now());
        await saveGame(client, game);
    });
}

async function analyzeGame(id, uid, requestedPly) {
    const game = await readGame(id, uid);
    if (game.status !== 'finished') throw new GameError('Analysis opens when the game is finished.', 409);
    const ply = requestedPly === undefined ? game.history.length : Number(requestedPly);
    if (!Number.isInteger(ply) || ply < 0 || ply > game.history.length) throw new GameError('Choose a valid position.');
    const { chess } = position({ variant: game.variant, startFen: game.startFen, history: game.history.slice(0, ply) });
    return { ply, ...await analyzeChess(chess, game.variant) };
}

function analyzeChess(chess, variant = 'standard') {
    if (chess.isEnd() || chess.variantOutcome()) return { turn: chess.turn, terminal: true, move: null, evaluation: null };
    return search(engineFen(chess, variant), undefined, 650, variant).then(result => ({
        turn: chess.turn, ...result, move: legalEngineMove(chess, variant, result.move),
    }));
}

function analyzePosition(fen, variant = 'standard', duck) {
    if (typeof variant !== 'string' || !Object.hasOwn(variants, variant)) throw new GameError('Choose a supported chess variant.');
    if (typeof fen !== 'string' || !fen.trim() || fen.length > 240 || /[\r\n]/.test(fen) ||
        (duck != null && (variant !== 'duck' || typeof duck !== 'string' || !/^[a-h][1-8]$/.test(duck)))) {
        throw new GameError('Enter a valid FEN position.');
    }
    let chess;
    try {
        chess = variantPosition(variant, fen, duck);
    } catch {
        throw new GameError('Enter a legal position for the selected variant.');
    }
    return analyzeChess(chess, variant);
}

export { engineAvailable, botGame, playEngineTurn, analyzeGame, analyzePosition, fairPlayProbe };
