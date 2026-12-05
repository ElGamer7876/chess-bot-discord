import { variants } from '/variants.mjs?v=3';
import { createDuckPlacement } from '/duck-board.js?v=1';

const byId = id => document.getElementById(id);

export function createPositionReview({ boardLibrary, renderSquares, promotionMove, api, signedIn }) {
    let imported;
    let line = [];
    let ply = 0;
    let ground;
    let version = 0;
    let selected;
    let promotion;
    let duckMove;
    let flipped = false;
    const orientation = () => flipped ? 'black' : 'white';
    const renderDuckPlacement = createDuckPlacement(byId('imported-board-view'), byId('import-duck-tray'), placeDuck);

    function placeDuck(square) {
        if (duckMove?.placements.includes(square)) tryMove(duckMove.notation + '@' + square);
    }

    function label(position, move) {
        return position.moveNumber + (position.turn === 'white' ? '. ' : '… ') + move.san;
    }

    function boardConfig(current) {
        const variant = Object.keys(variants).find(key => variants[key].rules === current.rules);
        return boardLibrary().boardSettings(current.fen, !promotion && !duckMove, variant, current.duck);
    }

    function renderFallback(current, config) {
        const fallback = byId('imported-fallback');
        renderSquares(fallback, duckMove?.fen ?? current.fen, true,
            { color: 'white', flipped, selected, select: selectSquare, duck: duckMove ? null : current.duck });
        const legal = config.movable.dests.get(selected) || [];
        for (const button of fallback.children) button.toggleAttribute('data-legal', legal.includes(button.dataset.square));
    }

    function selectSquare(square) {
        if (duckMove) return placeDuck(square);
        const current = line[ply];
        const config = boardConfig(current);
        const dests = config.movable.dests;
        if (dests.get(selected)?.includes(square)) return moveOnBoard(selected, square);
        selected = dests.has(square) && selected !== square ? square : undefined;
        renderFallback(current, config);
        if (selected) byId('imported-fallback').querySelector('[data-square="' + selected + '"]')?.focus();
    }

    function tryMove(notation) {
        const feedback = byId('import-move-feedback');
        try {
            const current = line[ply];
            const library = boardLibrary();
            notation = notation.trim();
            if (current.rules === 'duck' && !notation.includes('@')) {
                const preview = library.previewDuckMove(current.fen, current.duck, notation);
                if (preview.placements.length) {
                    duckMove = { notation, fen: preview.fen, duck: current.duck, placements: preview.placements };
                    promotion = selected = undefined;
                    const picker = byId('import-duck-square');
                    picker.replaceChildren(new Option('Select a square', ''),
                        ...preview.placements.map(square => new Option(square, square)));
                    showPosition();
                    picker.focus({ preventScroll: true });
                    return;
                }
            }
            const child = library.playReviewMove(current, notation);
            byId('import-move').value = '';
            advance(child);
        } catch (error) {
            showPosition();
            feedback.textContent = error.message;
        }
    }

    function moveOnBoard(from, to) {
        const current = line[ply];
        if (promotionMove(current.fen, from, to)) {
            const forcedRole = variants[current.rules]?.promotion;
            if (forcedRole) return tryMove(from + to + forcedRole);
            promotion = from + to;
            selected = undefined;
            showPosition();
            byId('import-promotion-role').focus();
        } else tryMove(from + to);
    }

    function showPosition() {
        const current = line[ply];
        const library = boardLibrary();
        if (!current || !library) return;
        version++;
        byId('import-analysis').hidden = false;
        byId('import-analysis-result').textContent = '';
        byId('import-analyze').disabled = !!duckMove;
        byId('import-move-feedback').textContent = '';
        byId('import-move').placeholder = 'Nf3 or g1f3';
        byId('import-move-form').hidden = !!duckMove;
        byId('import-duck-place').hidden = !duckMove;
        byId('import-promotion').hidden = !promotion;
        const king = byId('import-promotion-role').querySelector('[value=k]');
        king.hidden = king.disabled = current.rules !== 'antichess';
        if (king.disabled && byId('import-promotion-role').value === 'k') byId('import-promotion-role').value = 'q';
        const movement = boardConfig(current);
        const config = {
            ...movement, fen: duckMove?.fen ?? current.fen, orientation: orientation(), lastMove: current.lastMove || [],
            drawable: current.rules === 'duck' ? library.duckDrawable(duckMove ? null : current.duck) : { enabled: true, autoShapes: [] },
        };
        config.movable.events = { after: moveOnBoard };
        if (ground) ground.set(config);
        byId('imported-board-view').hidden = false;
        if (!ground) ground = library.Chessground(byId('imported-board'), config);
        renderFallback(current, movement);
        renderDuckPlacement(duckMove, orientation());
        const players = imported.players?.filter(Boolean).join(' vs. ');
        byId('import-description').textContent = [players, imported.result === '*' ? '' : imported.result,
            duckMove ? 'Place the duck' : current.turn === 'white' ? 'White to move' : 'Black to move'].filter(Boolean).join(' · ');
        byId('import-first').disabled = byId('import-previous').disabled = ply === 0;
        byId('import-next').disabled = byId('import-last').disabled = !current.children.length;
        const continuation = byId('import-continuations');
        continuation.hidden = !current.children.length;
        byId('import-branches').replaceChildren(...current.children.map(child => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label(current, child);
            button.addEventListener('click', () => advance(child));
            return button;
        }));
        byId('import-history').replaceChildren(...line.slice(1, ply + 1).map((position, index) => {
            const item = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label(line[index], position);
            button.setAttribute('aria-current', String(index + 1 === ply));
            button.addEventListener('click', () => go(index + 1));
            item.append(button);
            return item;
        }));
        byId('import-history').scrollTop = byId('import-history').scrollHeight;
    }

    function go(target) {
        ply = target;
        selected = promotion = duckMove = undefined;
        showPosition();
    }

    function advance(child) {
        if (!child) return;
        line.splice(ply + 1, line.length, child);
        go(ply + 1);
    }

    function showReview(review) {
        imported = review;
        line = [imported.root];
        byId('import-position-panel').hidden = false;
        go(0);
    }

    function importText(text, format) {
        const library = boardLibrary();
        if (!library) throw new Error('The board is still loading. Try again in a moment.');
        showReview(library.importPosition(text, format));
        byId('import-feedback').textContent = format === 'pgn' ? 'Game loaded.' : 'Position loaded.';
    }

    byId('import-position').addEventListener('submit', event => {
        event.preventDefault();
        try {
            importText(byId('import-source').value, byId('import-format').value);
        } catch (error) {
            byId('import-feedback').textContent = error.message;
        }
    });
    byId('import-file').addEventListener('change', async event => {
        const input = event.currentTarget;
        const file = input.files[0];
        if (!file) return;
        try {
            const library = boardLibrary();
            if (!library) throw new Error('The board is still loading. Try again in a moment.');
            if (file.size > library.MAX_POSITION_FILE) throw new Error('Import up to 128 KB.');
            const text = await file.text();
            const format = file.name.toLowerCase().endsWith('.fen') ? 'fen' : 'pgn';
            importText(text, format);
            byId('import-format').value = format;
            byId('import-source').value = text;
        } catch (error) {
            byId('import-feedback').textContent = error.message;
        } finally {
            input.value = '';
        }
    });

    byId('import-first').addEventListener('click', () => go(0));
    byId('import-reset').addEventListener('click', () => showReview(boardLibrary().newReview()));
    byId('import-flip').addEventListener('click', event => {
        flipped = !flipped;
        event.currentTarget.setAttribute('aria-pressed', String(flipped));
        showPosition();
    });
    byId('import-move-form').addEventListener('submit', event => {
        event.preventDefault();
        tryMove(byId('import-move').value);
    });
    byId('import-promotion').addEventListener('submit', event => {
        event.preventDefault();
        if (promotion) tryMove(promotion + byId('import-promotion-role').value);
    });
    byId('import-duck-place').addEventListener('submit', event => {
        event.preventDefault();
        placeDuck(byId('import-duck-square').value);
    });
    byId('import-duck-cancel').addEventListener('click', () => {
        duckMove = undefined;
        showPosition();
    });
    byId('import-export').addEventListener('click', () => {
        const pgn = boardLibrary().exportReview(imported);
        const link = document.createElement('a');
        const url = URL.createObjectURL(new Blob([pgn], { type: 'application/x-chess-pgn' }));
        link.href = url;
        link.download = 'analysis.pgn';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    byId('import-analyze').addEventListener('click', async event => {
        const button = event.currentTarget;
        const result = byId('import-analysis-result');
        if (!signedIn()) {
            result.textContent = 'Sign in with Discord to analyze this position.';
            return;
        }
        const currentVersion = version;
        button.disabled = true;
        result.textContent = 'Analyzing…';
        try {
            const current = line[ply];
            const variant = imported.variant || Object.keys(variants).find(key => variants[key].rules === current.rules);
            const response = await api('/api/analysis/position', { fen: current.fen, variant, duck: current.duck });
            if (version !== currentVersion) return;
            const score = response.evaluation;
            const value = (response.turn === 'black' ? -1 : 1) * (score?.value ?? 0);
            const evaluation = score?.type === 'mate' ? 'Mate ' + value :
                score ? (value >= 0 ? '+' : '') + (value / 100).toFixed(2) + ' for White' : 'No evaluation';
            result.textContent = response.terminal ? 'The game is over in this position.' :
                [evaluation, response.move && 'Best move ' + response.move, score?.line.length && score.line.join(' ')].filter(Boolean).join(' · ');
            const shapes = current.rules === 'duck' ? boardLibrary().duckDrawable(current.duck).autoShapes : [];
            if (/^[a-h][1-8][a-h][1-8]/.test(response.move)) {
                shapes.push({ orig: response.move.slice(0, 2), dest: response.move.slice(2, 4), brush: 'green' });
            }
            ground?.setAutoShapes(shapes);
        } catch (error) {
            if (version === currentVersion) result.textContent = error.message;
        } finally {
            if (version === currentVersion) button.disabled = false;
        }
    });
    byId('import-previous').addEventListener('click', () => go(Math.max(0, ply - 1)));
    byId('import-next').addEventListener('click', () => advance(line[ply + 1] || line[ply].children[0]));
    byId('import-last').addEventListener('click', () => {
        let current = line.at(-1);
        while (current.children.length) {
            current = current.children[0];
            line.push(current);
        }
        go(line.length - 1);
    });
    return {
        open() {
            const library = boardLibrary();
            if (!library) return;
            byId('import-reset').disabled = byId('import-submit').disabled = byId('import-file').disabled = false;
            if (byId('position-review').hidden) return;
            if (!imported) showReview(library.newReview());
            else ground?.redrawAll();
        },
    };
}
