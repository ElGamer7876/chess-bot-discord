const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { renderAsync } = require('@resvg/resvg-js');
const { GameError } = require('./game.mjs');
const { square: fourSquare, squareName: fourSquareName } = require('./four-player-rules.cjs');

const css = readFileSync(require.resolve('@lichess-org/chessground/assets/chessground.cburnett.css'), 'utf8');
const roles = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
const pieces = [...css.matchAll(/piece\.(\w+)\.(white|black)\s*\{[^}]*base64,([A-Za-z0-9+/=]+)/g)]
    .map(([, role, color, encoded]) => {
        const symbol = roles[role];
        const id = color === 'white' ? symbol.toUpperCase() : symbol;
        const body = Buffer.from(encoded, 'base64').toString('utf8').replace(/^<svg[^>]*>|<\/svg>$/g, '');
        return '<symbol id="' + id + '" viewBox="0 0 45 45">' + body + '</symbol>';
    }).join('');
const files = 'abcdefghijklmn';
const margin = 18;
const light = '#f0d9b5';
const dark = '#b58863';
const colors = ['#b82b3d', '#2453b1', '#e9b929', '#26845b'];
const roleCode = /^[pnbrqk]$/;
const squareCode = /^[a-n](?:[1-9]|1[0-4])$/;
const fontPath = join(__dirname, '..', 'public', 'assets', 'Manrope.ttf');
const duckShape = '<symbol id="duck" viewBox="0 0 45 45"><path d="M6 25c5 0 8 1 11 2-1-4 1-7 5-9v-3a7 7 0 0 1 14 0l7 3-7 2c-1 9-6 15-15 15C12 35 7 31 6 25z" fill="#ffcb45" stroke="#653c12" stroke-width="1.5"/><circle cx="31" cy="14" r="1.3" fill="#2e241b"/><path d="M14 28q5 5 10 0" fill="none" stroke="#b87829" stroke-width="1.6" stroke-linecap="round"/></symbol>';

function fromFen(value) {
    if (typeof value !== 'string' || value.length > 250) throw new GameError('Invalid board position.');
    const ranks = value.split(/[ \[]/, 1)[0].replaceAll('~', '').split('/');
    if (ranks.length !== 8 || ranks.some(rank => !/^[1-8pnbrqkPNBRQK]+$/.test(rank))) throw new GameError('Invalid board position.');
    const rows = ranks.map(rank => [...rank].flatMap(symbol => /[1-8]/.test(symbol) ? Array(Number(symbol)).fill(null) : [symbol]));
    if (rows.some(row => row.length !== 8)) throw new GameError('Invalid board position.');
    return rows.reverse().flat();
}

function rect(x, y, size, fill) {
    return '<rect x="' + x + '" y="' + y + '" width="' + size + '" height="' + size + '" fill="' + fill + '"/>';
}

function label(x, y, value) {
    return '<text x="' + x + '" y="' + y + '" fill="#f1eee9" font-size="12" font-weight="700" text-anchor="middle">' + value + '</text>';
}

async function renderBoardImage(input = {}) {
    if (!input || typeof input !== 'object') throw new GameError('Invalid board position.');
    const four = Array.isArray(input.board);
    const board = four ? input.board : fromFen(input.fen);
    if (four && (![64, 196].includes(board.length) || board.some(piece => piece !== null &&
        (!piece || !Number.isInteger(piece.color) || !colors[piece.color] || typeof piece.role !== 'string' || !roleCode.test(piece.role))))) {
        throw new GameError('Invalid four-player board position.');
    }
    const side = four && board.length === 196 ? 14 : 8;
    const squareSize = four ? 40 : 64;
    const width = side * squareSize + margin * 2;
    const flipped = !four && input.orientation === 'black';
    const highlights = new Set(Array.isArray(input.lastMove) ? input.lastMove.slice(0, 2).filter(
        item => typeof item === 'string' && squareCode.test(item)) : []);
    const contents = [rect(0, 0, width, '#2e2b28')];
    for (let row = 0; row < side; row++) {
        const rank = flipped ? row : side - 1 - row;
        for (let column = 0; column < side; column++) {
            const file = flipped ? side - 1 - column : column;
            const index = side === 14 ? fourSquare(file, rank) : rank * side + file;
            if (index < 0) continue;
            const name = side === 14 ? fourSquareName(index) : files[file] + (rank + 1);
            const x = margin + column * squareSize;
            const y = margin + row * squareSize;
            const shade = (file + rank) % 2 === 0 ? dark : light;
            contents.push(rect(x, y, squareSize, highlights.has(name) ? (shade === dark ? '#bea546' : '#ecdc77') : shade));
            const piece = board[index];
            const symbol = four ? piece?.role : piece;
            const id = !four && input.duck === name ? 'duck' : symbol;
            if (!id) continue;
            const color = four && (piece.dead ? '#827b72' : colors[piece.color]);
            if (color) {
                contents.push('<circle cx="' + (x + squareSize / 2) + '" cy="' + (y + squareSize / 2) +
                    '" r="' + (squareSize / 2 - 4) + '" fill="' + color + '" opacity=".68"/>');
            }
            const inset = four ? 6 : 3;
            contents.push('<use xlink:href="#' + (four ? id.toUpperCase() : id) + '" x="' + (x + inset) +
                '" y="' + (y + inset) + '" width="' + (squareSize - 2 * inset) + '" height="' + (squareSize - 2 * inset) + '"/>');
        }
        const coordinate = margin + row * squareSize + squareSize / 2;
        contents.push(label(margin / 2, coordinate + 4, rank + 1));
        contents.push(label(coordinate, width - 5, files[flipped ? side - 1 - row : row]));
    }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + width +
        '" height="' + width + '"><defs>' + pieces + duckShape + '</defs>' + contents.join('') + '</svg>';
    return (await renderAsync(svg, { font: { loadSystemFonts: false, fontFiles: [fontPath], defaultFontFamily: 'Manrope' } })).asPng();
}

module.exports = { renderBoardImage };

