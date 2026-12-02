import { spawn } from 'node:child_process';
import { constants, accessSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomInt } from 'node:crypto';
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import store from './store.cjs';
import { GameError, play, position, snapshot, timeControl } from './game.mjs';

const { db, transaction, createGame, getLocked, saveGame, readGame } = store;

const binary = process.env.CHESS_ENGINE_PATH || '/srv/apps/chess-bot/engine/stockfish';
let busy = false;

function engineAvailable() {
    try {
        accessSync(binary, constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

function search(fen, elo, ms) {
    if (!engineAvailable()) throw new GameError('Stockfish is temporarily unavailable.', 503);
    if (busy) throw new GameError('Stockfish is busy. Please try again shortly.', 503);
    busy = true;
    return new Promise((resolve, reject) => {
        const engine = spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        const lines = createInterface({ input: engine.stdout });
        let completed = false;
        let evaluation = null;
        let verified = false;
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
            if (line === 'id name Stockfish 19') verified = true;
            if (line === 'uciok') {
                if (!verified) return finish(new GameError('Stockfish 19 is required.', 503));
                send('setoption name Threads value 1');
                send('setoption name Hash value 16');
                if (elo !== undefined && elo >= 1320) {
                    send('setoption name UCI_LimitStrength value true');
                    send('setoption name UCI_Elo value ' + Math.min(3190, elo));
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
                        line: line.match(/\bpv (.*)$/)?.[1].split(' ').slice(0, 10) || [],
                    };
                }
            } else if (line.startsWith('bestmove ')) {
                const candidate = line.split(' ')[1];
                const move = /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(candidate) ? candidate : null;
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
    if (!engineAvailable()) throw new GameError('Stockfish is temporarily unavailable.', 503);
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
        const { rows } = await client.query('SELECT elo FROM player_ratings WHERE uid = $1 AND category = $2', [actor.uid, control.category]);
        const elo = range ? randomInt(minElo, maxElo + 1) : customElo ?? rows[0]?.elo ?? 1500;
        await client.query(`INSERT INTO players (discord_id, name) VALUES ('engine:stockfish19', 'Stockfish 19')
            ON CONFLICT (discord_id) DO NOTHING`);
        const engine = (await client.query("SELECT uid FROM players WHERE discord_id = 'engine:stockfish19'")).rows[0];
        const game = await createGame(client, actor.uid, engine.uid, control, {
            rated, color: input.color ?? 'random', active: true, engine: { uid: engine.uid, elo },
        });
        return snapshot(game, Date.now());
    });
}

async function playEngineTurn() {
    if (busy || !engineAvailable()) return;
    const { rows } = await db.query(`SELECT id, state FROM games WHERE state->>'status' = 'active' AND state ? 'engine'
        AND state->'engine'->>'uid' = (CASE WHEN jsonb_array_length(state->'history') % 2 = 0 THEN white_uid ELSE black_uid END)::text
        ORDER BY (state->>'startedAt')::bigint LIMIT 1`);
    if (!rows[0]) return;
    const { id, state } = rows[0];
    if (busy) return;
    const fen = makeFen(position(state).chess.toSetup());
    const response = await search(fen, state.engine.elo, 180);
    if (!response.move) return;
    await transaction(async client => {
        const game = await getLocked(client, id);
        if (game.state.status !== 'active' || game.state.history.length !== state.history.length) return;
        const draw = state.history.length >= 12 && game.state.drawOffer && response.evaluation?.type === 'cp' &&
            Math.abs(response.evaluation.value) <= 35;
        play(game, state.engine.uid, draw ? 'draw' : 'move', response.move, Date.now());
        await saveGame(client, game);
    });
}

async function analyzeGame(id, uid, requestedPly) {
    const game = await readGame(id, uid);
    if (game.variant !== 'standard') throw new GameError('Stockfish analysis is available for standard chess.', 409);
    if (game.status !== 'finished') throw new GameError('Analysis opens when the game is finished.', 409);
    const ply = requestedPly === undefined ? game.history.length : Number(requestedPly);
    if (!Number.isInteger(ply) || ply < 0 || ply > game.history.length) throw new GameError('Choose a valid position.');
    const { chess } = position({ history: game.history.slice(0, ply) });
    return { ply, ...await analyzeChess(chess) };
}

function analyzeChess(chess) {
    if (chess.isEnd()) return { turn: chess.turn, terminal: true, move: null, evaluation: null };
    return search(makeFen(chess.toSetup()), undefined, 650).then(result => ({ turn: chess.turn, ...result }));
}

function analyzePosition(fen) {
    if (typeof fen !== 'string' || fen.length > 120 || /[\r\n]/.test(fen)) throw new GameError('Enter a valid FEN position.');
    const chess = parseFen(fen).chain(setup => Chess.fromSetup(setup)).unwrap(undefined, () => {
        throw new GameError('Enter a legal standard chess position.');
    });
    return analyzeChess(chess);
}

export { engineAvailable, botGame, playEngineTurn, analyzeGame, analyzePosition, fairPlayProbe };
