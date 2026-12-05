const { spawn } = require('node:child_process');
const { accessSync, constants } = require('node:fs');
const { legalMoves, parseSquare } = require('./chaturaji-rules.cjs');

const enginePath = process.env.CHESS_CHATURAJI_ENGINE_PATH || '/srv/apps/chess-bot/engine/chaturaji';
const weightsPath = process.env.CHESS_CHATURAJI_WEIGHTS_PATH || '/srv/apps/chess-bot/engine/chaturaji.nnue';
const colors = 'rbyg';
let searching = false;

function available() {
    try {
        accessSync(enginePath, constants.X_OK);
        accessSync(weightsPath, constants.R_OK);
        return true;
    } catch {
        return false;
    }
}

function fen(position, ply = 0) {
    if (!Array.isArray(position?.board) || position.board.length !== 64 ||
        !Array.isArray(position.points) || position.points.length !== 4 ||
        position.points.some(point => !Number.isSafeInteger(point) || point < 0) ||
        !Number.isInteger(position.turn) || position.turn < 0 || position.turn > 3 ||
        !Number.isSafeInteger(ply) || ply < 0) throw new Error('Invalid Chaturaji position.');
    const ranks = [];
    for (let y = 7; y >= 0; y--) {
        let row = '';
        let empty = 0;
        for (let x = 0; x < 8; x++) {
            const piece = position.board[y * 8 + x];
            if (!piece) { empty++; continue; }
            if (!Number.isInteger(piece.color) || piece.color < 0 || piece.color > 3 || !/^[pnbrk]$/.test(piece.role)) {
                throw new Error('Invalid Chaturaji piece.');
            }
            if (empty) { row += empty; empty = 0; }
            row += (piece.dead ? '*' : '') + colors[piece.color] + piece.role.toUpperCase();
        }
        if (empty) row += empty;
        ranks.push(row);
    }
    return ranks.join('/') + ' ' + position.points.join('/') + ' ' + colors[position.turn] + ' ' + ply;
}

function findMove(position, notation) {
    if (!/^[a-h][1-8][a-h][1-8]$/.test(notation)) return null;
    const from = parseSquare(notation.slice(0, 2));
    const to = parseSquare(notation.slice(2, 4));
    return legalMoves(position, from).find(move => move.to === to) || null;
}

function search(position, elo, ply = 0) {
    if (searching) return null;
    if (!available()) return Promise.reject(new Error('The Chaturaji engine is unavailable.'));
    const encoded = fen(position, ply);
    const iterations = Math.max(16, Math.min(800, Math.round((elo - 600) / 3)));
    searching = true;
    return new Promise((resolve, reject) => {
        let output = '';
        let settled = false;
        const child = spawn(enginePath, [encoded, String(iterations), weightsPath], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        const finish = (error, move) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            searching = false;
            if (error) reject(error); else resolve(move);
        };
        const timer = setTimeout(() => { child.kill(); finish(new Error('The Chaturaji engine timed out.')); }, 5000);
        child.on('error', error => finish(error));
        child.stdout.on('data', chunk => {
            output += chunk.toString();
            if (output.length > 4096) { child.kill(); finish(new Error('The Chaturaji engine returned too much output.')); }
        });
        child.on('close', code => {
            if (code !== 0) return finish(new Error('The Chaturaji engine could not search this position.'));
            const candidate = output.trim().split(/\s+/).at(-1)?.toLowerCase();
            if (candidate === 'resign') return finish(null, 'resign');
            const move = findMove(position, candidate);
            if (!move) return finish(new Error('The Chaturaji engine returned an illegal move.'));
            finish(null, move);
        });
    });
}

module.exports = { available, fen, findMove, search };

