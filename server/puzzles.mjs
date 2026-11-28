import { readFileSync } from 'node:fs';
import { Chess, normalizeMove } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import { makeUci, parseUci } from 'chessops/util';
import store from './store.cjs';
import { GameError } from './game.mjs';

const { transaction } = store;
const puzzles = new Map();
for (const row of readFileSync(new URL('./puzzles.tsv', import.meta.url), 'utf8').trim().split('\n')) {
    const [id, fen, moves, elo] = row.split('\t');
    puzzles.set(id, { id, fen, line: moves.split(' '), elo: Number(elo) });
}

const puzzlePosition = puzzle => Chess.fromSetup(parseFen(puzzle.fen).unwrap()).unwrap();

function replay(puzzle, ply) {
    const position = puzzlePosition(puzzle);
    for (const move of puzzle.line.slice(0, ply)) position.play(normalizeMove(position, parseUci(move)));
    return position;
}

function view(puzzle, position, solved, correct) {
    return { id: puzzle.id, elo: puzzle.elo, fen: makeFen(position.toSetup()),
        color: puzzlePosition(puzzle).turn, solved, correct };
}

async function nextPuzzle(uid, difficulty) {
    const reference = { easy: 950, normal: 1500, hard: 2150 }[difficulty];
    if (!Number.isInteger(reference)) throw new GameError('Choose a puzzle difficulty.');
    return transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [uid]);
        const { rows } = await client.query('SELECT puzzle_id FROM puzzle_attempts WHERE uid = $1', [uid]);
        const seen = new Set(rows.map(row => row.puzzle_id));
        let selected;
        let distance = Infinity;
        for (const puzzle of puzzles.values()) {
            if (seen.has(puzzle.id)) continue;
            const difference = Math.abs(reference - puzzle.elo);
            if (difference < distance) {
                selected = puzzle;
                distance = difference;
            }
        }
        if (!selected) return { puzzle: null };
        await client.query('INSERT INTO puzzle_attempts (uid, puzzle_id) VALUES ($1, $2)', [uid, selected.id]);
        return { puzzle: view(selected, puzzlePosition(selected), false) };
    });
}

async function tryPuzzle(uid, id, notation) {
    const puzzle = puzzles.get(id);
    if (!puzzle) throw new GameError('Puzzle not found.', 404);
    if (typeof notation !== 'string' || !notation.trim() || notation.length > 30) throw new GameError('Enter a move.');
    return transaction(async client => {
        const { rows } = await client.query('SELECT ply, solved FROM puzzle_attempts WHERE uid = $1 AND puzzle_id = $2 FOR UPDATE', [uid, id]);
        const attempt = rows[0];
        if (!attempt) throw new GameError('Open the puzzle first.', 404);
        const position = replay(puzzle, attempt.ply);
        if (attempt.solved) return view(puzzle, position, true, true);
        const move = parseUci(notation.trim().toLowerCase()) || parseSan(position, notation.trim());
        if (!move || !position.isLegal(move)) throw new GameError('That move is illegal.');
        const expected = normalizeMove(position, parseUci(puzzle.line[attempt.ply]));
        const played = normalizeMove(position, move);
        const alternative = position.clone();
        alternative.play(played);
        if (makeUci(played) !== makeUci(expected) &&
            !(attempt.ply === puzzle.line.length - 1 && alternative.isCheckmate())) {
            return view(puzzle, position, false, false);
        }
        const nextPly = Math.min(attempt.ply + 2, puzzle.line.length);
        const solved = nextPly === puzzle.line.length;
        await client.query('UPDATE puzzle_attempts SET ply = $3, solved = $4 WHERE uid = $1 AND puzzle_id = $2',
            [uid, id, nextPly, solved]);
        return view(puzzle, makeUci(played) === makeUci(expected) ? replay(puzzle, nextPly) : alternative, solved, true);
    });
}

export { nextPuzzle, tryPuzzle };
