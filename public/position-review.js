const byId = id => document.getElementById(id);

export function createPositionReview({ boardLibrary, renderSquares, api, signedIn }) {
    let imported;
    let line = [];
    let ply = 0;
    let ground;
    let version = 0;

    function label(position, move) {
        return position.moveNumber + (position.turn === 'white' ? '. ' : '… ') + move.san;
    }

    function showPosition() {
        const current = line[ply];
        const library = boardLibrary();
        if (!current || !library) return;
        version++;
        byId('import-analysis').hidden = current.rules !== 'chess';
        byId('import-analysis-result').textContent = '';
        byId('import-analyze').disabled = false;
        const config = {
            fen: current.fen, turnColor: current.turn, lastMove: current.lastMove || [],
            viewOnly: true, drawable: { enabled: false, autoShapes: [] }, check: current.check,
        };
        if (ground) ground.set(config);
        byId('imported-board-view').hidden = false;
        if (!ground) ground = library.Chessground(byId('imported-board'), config);
        renderSquares(byId('imported-fallback'), current.fen, false);
        const players = imported.players?.filter(Boolean).join(' vs. ');
        byId('import-description').textContent = [players, imported.result === '*' ? '' : imported.result,
            current.turn === 'white' ? 'White to move' : 'Black to move'].filter(Boolean).join(' · ');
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
        showPosition();
    }

    function advance(child) {
        if (!child) return;
        line.splice(ply + 1, line.length, child);
        go(ply + 1);
    }

    function importText(text, format) {
        const library = boardLibrary();
        if (!library) throw new Error('The board is still loading. Try again in a moment.');
        imported = library.importPosition(text, format);
        line = [imported.root];
        byId('import-feedback').textContent = format === 'pgn' ? 'Game loaded.' : 'Position loaded.';
        byId('import-position-panel').hidden = false;
        go(0);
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
            const response = await api('/api/analysis/position', { fen: line[ply].fen });
            if (version !== currentVersion) return;
            const score = response.evaluation;
            const value = (response.turn === 'black' ? -1 : 1) * (score?.value ?? 0);
            const evaluation = score?.type === 'mate' ? 'Mate ' + value :
                score ? (value >= 0 ? '+' : '') + (value / 100).toFixed(2) + ' for White' : 'No evaluation';
            result.textContent = response.terminal ? 'The game is over in this position.' :
                [evaluation, response.move && 'Best move ' + response.move, score?.line.length && score.line.join(' ')].filter(Boolean).join(' · ');
            ground?.setAutoShapes(response.move ? [{ orig: response.move.slice(0, 2), dest: response.move.slice(2, 4), brush: 'green' }] : []);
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
    byId('import-submit').disabled = byId('import-file').disabled = false;
    return { redraw() { ground?.redrawAll(); } };
}
