const { spawn, spawnSync } = require('node:child_process');
const { accessSync, constants, statSync } = require('node:fs');
const { createInterface } = require('node:readline');
const { legalMoves, parseSquare, squareName } = require('./four-player-rules.cjs');
const chaturajiEngine = require('./chaturaji-engine.cjs');

const fourPlayerEngines = {
    teams: {
        id: '4pchess-teams', name: '4pChess', identity: /^id name 4pChess\b/m,
        path: process.env.CHESS_TEAMS_ENGINE_PATH || '/srv/apps/chess-bot/engine/four-player-teams',
    },
    ffa: {
        id: 'stockfish-4pc-ffa', name: '4PC FFA', identity: /^id name FFA-Engine\b/m,
        path: process.env.CHESS_FFA_ENGINE_PATH || '/srv/apps/chess-bot/engine/four-player-ffa',
    },
    chaturaji: { id: 'flutteraji', name: 'Flutteraji' },
};
const probes = new Map();
let searching = false;
const seats = [0, 1, 2, 3];
const colors = 'rbyg';

function fen4(position, points = [0, 0, 0, 0]) {
    const { board, castles, enPassant, eliminated = [], resigned = [] } = position;
    const header = [
        colors[position.turn].toUpperCase(),
        seats.map(seat => Number(eliminated.includes(seat))).join(','),
        castles.map(rights => Number(Boolean(rights & 2))).join(','),
        castles.map(rights => Number(Boolean(rights & 1))).join(','),
        points.map(Math.round).join(','),
        position.halfmoves,
    ];
    const attributes = [];
    if (enPassant.length) {
        const targets = seats.map(seat => {
            const ep = enPassant.find(entry => entry.color === seat);
            return ep ? "'" + squareName(ep.to) + ':' + squareName(ep.pawn) + "'" : "''";
        });
        attributes.push("'enPassant':(" + targets.join(',') + ')');
    }
    if (resigned.length) attributes.push("'resigned':(" + seats.map(seat => resigned.includes(seat)).join(',') + ')');
    if (attributes.length) header.push('{' + attributes.join(',') + '}');
    const rows = [];
    for (let rank = 14; rank >= 1; rank--) {
        const cells = [];
        let empty = 0;
        for (let file = 0; file < 14; file++) {
            const index = parseSquare(String.fromCharCode(97 + file) + rank);
            const piece = board[index];
            if (index !== -1 && !piece) {
                empty++;
                continue;
            }
            if (empty) cells.push(empty);
            empty = 0;
            cells.push(index === -1 ? 'x' : (piece.dead ? 'd' : '') + colors[piece.color] +
                (piece.promoted && piece.role === 'q' ? 'D' : piece.role.toUpperCase()));
        }
        if (empty) cells.push(empty);
        rows.push(cells.join(','));
    }
    return header.concat(rows.join('/')).join('-');
}

function matchEngineMove(position, notation) {
    const match = /^([a-n](?:1[0-4]|[1-9]))-?([a-n](?:1[0-4]|[1-9]))(?:=?([qrbnd]))?$/i.exec(notation);
    if (!match) return null;
    const [, origin, target, role] = match.map(part => part?.toLowerCase());
    const from = parseSquare(origin);
    const to = parseSquare(target);
    const promotion = role === 'd' ? 'q' : role;
    return [...legalMoves(position, from)].find(move =>
        (move.to === to || move.rook === to) && move.promotion === promotion) || null;
}

function fourPlayerEngineAvailable(mode) {
    if (mode === 'chaturaji') return chaturajiEngine.available();
    const engine = fourPlayerEngines[mode];
    if (!engine) return false;
    try {
        accessSync(engine.path, constants.X_OK);
        const modified = statSync(engine.path).mtimeMs;
        if (probes.get(mode)?.modified !== modified) {
            const result = spawnSync(engine.path, [], {
                input: 'uci\nquit\n', encoding: 'utf8', timeout: 2000, windowsHide: true,
            });
            probes.set(mode, { modified, ready: result.status === 0 && engine.identity.test(result.stdout) &&
                /^uciok\r?$/m.test(result.stdout) });
        }
        return probes.get(mode).ready;
    } catch {
        return false;
    }
}

function searchFourPlayer(state, analysis = false) {
    if (state.mode === 'chaturaji') return chaturajiEngine.search(state.position, analysis ? 2000 : state.engine.elo, state.history.length);
    if (searching) return null;
    const { position, mode, points, engine } = state;
    const config = fourPlayerEngines[mode];
    const fen = fen4(position, points);
    const milliseconds = analysis ? 650 : Math.max(40, Math.min(480, Math.round((engine.elo - 600) / 5)));
    searching = true;
    return new Promise((resolve, reject) => {
        const child = spawn(config.path, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        const lines = createInterface({ input: child.stdout });
        let finished = false;
        let positioned = false;
        let principal;
        let evaluation = null;
        const send = command => child.stdin.write(command + '\n');
        const finish = (error, move) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            lines.close();
            child.kill();
            searching = false;
            if (error) reject(error);
            else resolve(move);
        };
        const timer = setTimeout(() => finish(new Error(config.name + ' did not answer in time.')), 5000);
        child.on('error', finish);
        child.stdin.on('error', finish);
        child.on('exit', () => finish(new Error(config.name + ' closed without a move.')));
        lines.on('line', line => {
            if (line === 'uciok') {
                send('setoption name Hash value 16');
                send('position fen ' + fen);
                positioned = true;
                send('isready');
            } else if (line === 'readyok' && positioned) {
                send(!analysis && engine.elo < 1000 ? 'go depth 1' : 'go movetime ' + milliseconds);
            } else if (/^info string (?:invalid|bad fen)/i.test(line)) {
                finish(new Error(config.name + ' rejected the board position.'));
            } else if (line.startsWith('info ')) {
                const candidate = /\bpv\s+(\S+)/.exec(line);
                if (candidate) principal = matchEngineMove(position, candidate[1]) || principal;
                const score = /\bscore\s+(?:(cp|mate)\s+)?(-?\d+)\b/.exec(line);
                if (score && !/\b(?:upperbound|lowerbound)\b/.test(line)) {
                    evaluation = { type: score[1] || 'cp', value: Number(score[2]) };
                }
            } else if (line.startsWith('bestmove ')) {
                const candidate = line.split(/\s+/)[1];
                const move = matchEngineMove(position, candidate) || principal;
                if (analysis && (move || /^(?:resign|none|\(none\)|0000)$/.test(candidate))) {
                    finish(null, { move, evaluation });
                } else if (move || (mode === 'ffa' && candidate === 'resign')) finish(null, move || 'resign');
                else finish(new Error(config.name + ' returned no legal move.'));
            }
        });
        send('uci');
    });
}

module.exports = { fourPlayerEngines, fourPlayerEngineAvailable, searchFourPlayer, fen4, matchEngineMove };

