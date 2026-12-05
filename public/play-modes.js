import { variantName } from '/variants.mjs?v=3';

const byId = id => document.getElementById(id);

export function createPlayModes({ api, navigate, signedIn, gameState, boardLibrary, renderSquares, promotionMove, sounds, showSuggestion }) {
    const tiles = [...document.querySelectorAll('[data-pace]:not([data-pace=custom])')];
    let inLobby = false;
    let queueBusy = false;
    let ready = false;
    let engineStatus;
    let engineBusy = false;
    let currentGame;
    let lastChat = '';
    let lastChatPoll = 0;
    let puzzle;
    let puzzleBoard;
    let puzzleSelection;
    let puzzleBusy = false;

    for (const tile of tiles) {
        tile.removeAttribute('aria-pressed');
        const count = document.createElement('small');
        count.className = 'mode-count';
        tile.append(count);
    }

    function showEngineAvailability(message = '') {
        byId('engine-start').disabled = !ready || engineBusy;
        const status = byId('engine-availability');
        status.textContent = message;
        status.hidden = !message;
    }

    async function updateCounts() {
        const selected = byId('queue-variant').value;
        try {
            const { modes } = await api(selected === 'chaturaji' ? '/api/four-player/counts?mode=chaturaji' :
                '/api/lobby?variant=' + encodeURIComponent(selected));
            if (byId('queue-variant').value !== selected) return;
            for (const tile of tiles) {
                const pace = selected === 'chaturaji' ? ({ blitz: '3+2', rapid: '10+5' }[tile.dataset.pace] || tile.dataset.pace) : tile.dataset.pace;
                const count = modes[pace];
                if (count) tile.querySelector('.mode-count').textContent = count.playing + ' playing | ' + count.waiting + ' waiting';
            }
        } catch {
            for (const tile of tiles) tile.querySelector('.mode-count').textContent = '';
        }
    }

    async function updateEngine() {
        const selected = byId('engine-variant').value;
        try {
            const status = await api('/api/engine/status?variant=' + encodeURIComponent(selected));
            if (byId('engine-variant').value !== selected) return;
            engineStatus = status;
            syncEngine();
        } catch {
            if (byId('engine-variant').value !== selected) return;
            engineStatus = undefined;
            syncEngine();
            showEngineAvailability('Could not reach the engine. Trying again…');
        }
    }

    async function queue(action, preset) {
        if (queueBusy || !signedIn()) return;
        queueBusy = true;
        try {
            if (byId('queue-variant').value === 'chaturaji') {
                if (action !== 'join') return;
                if (byId('queue-limit-elo').checked) throw new Error('Elo range matching is not available for four-player rooms yet.');
                const control = { blitz: '3+2', '5+2': '5+2', rapid: '10+5' }[preset];
                if (!control) throw new Error('Choose a Chaturaji time control.');
                const room = await api('/api/four-player/quick', { control, mode: 'chaturaji', rated: byId('queue-rated').value === 'rated' });
                if (inLobby) navigate('/four-player/' + room.code);
                return;
            }
            let range;
            if (action === 'join' && byId('queue-limit-elo').checked) {
                const min = byId('queue-min-elo'), max = byId('queue-max-elo');
                if (!min.reportValidity() || !max.reportValidity()) return;
                range = { minElo: min.valueAsNumber, maxElo: max.valueAsNumber };
            }
            const result = await api('/api/lobby', {
                action, preset, rated: byId('queue-rated').value === 'rated', color: byId('queue-color').value, ...range,
                variant: byId('queue-variant').value,
            });
            if (result.game) {
                if (inLobby) {
                    await api('/api/lobby', { action: 'ack', game: result.game }).catch(() => {});
                    if (inLobby) navigate('/games/' + result.game);
                }
                return;
            }
            byId('leave-queue').hidden = !result.waiting;
            const filter = result.minElo === undefined ? '' : ' (' + result.minElo + '–' + result.maxElo + ' Elo)';
            byId('queue-state').textContent = result.waiting ? 'Waiting for an opponent · ' + variantName(result.variant) + filter + '…' : 'Choose a time control to find a player.';
            for (const tile of tiles) tile.toggleAttribute('data-waiting', tile.dataset.pace === result.waiting &&
                (result.variant || 'standard') === byId('queue-variant').value);
        } catch (error) {
            byId('queue-state').textContent = error.message;
        } finally {
            queueBusy = false;
        }
    }

    byId('queue-rated').addEventListener('change', () => {
        byId('queue-color-field').hidden = byId('queue-rated').value === 'rated' || byId('queue-variant').value === 'chaturaji';
    });
    byId('queue-limit-elo').addEventListener('change', event => {
        byId('queue-elo-range').hidden = !event.target.checked;
    });
    byId('leave-queue').addEventListener('click', () => queue('leave'));
    byId('queue-variant').addEventListener('change', () => {
        const chaturaji = byId('queue-variant').value === 'chaturaji';
        for (const tile of document.querySelectorAll('#open-challenge [data-pace]')) {
            tile.hidden = chaturaji ? !['blitz', '5+2', 'rapid'].includes(tile.dataset.pace) : tile.dataset.pace === '5+2';
        }
        byId('queue-color-field').hidden = chaturaji || byId('queue-rated').value === 'rated';
        for (const tile of tiles) {
            tile.removeAttribute('data-waiting');
            tile.querySelector('.mode-count').textContent = '';
        }
        void updateCounts();
    });
    setInterval(() => {
        if (!inLobby || document.hidden) return;
        updateCounts();
        if (!byId('engine-panel').hidden) void updateEngine();
        if (signedIn()) queue('poll');
    }, 4000);

    const engineModes = byId('engine-pace');
    const standardPaces = Array.from(byId('challenge-pace').options)
        .filter(option => !['custom', 'custom-daily', 'untimed'].includes(option.value)).map(option => option.cloneNode(true));
    const updateEnginePaces = () => {
        const previous = engineModes.value;
        const options = byId('engine-variant').value === 'chaturaji' ?
            [new Option('Blitz · 3+2', 'blitz'), new Option('Blitz · 5+2', '5+2'), new Option('Rapid · 10+5', 'rapid')] :
            standardPaces.map(option => option.cloneNode(true));
        engineModes.replaceChildren(...options);
        engineModes.value = options.some(option => option.value === previous) ? previous : 'rapid';
    };
    updateEnginePaces();
    const engineForm = byId('engine-game');
    const engineChoice = byId('engine-choice');
    const isRated = () => byId('engine-level').value === 'matched' && byId('engine-rated').checked;
    const syncEngine = () => {
        const level = byId('engine-level').value;
        const custom = level === 'custom';
        const range = level === 'range';
        byId('engine-custom-field').hidden = !custom;
        byId('engine-elo').disabled = !custom;
        byId('engine-range-field').hidden = !range;
        byId('engine-min-elo').disabled = byId('engine-max-elo').disabled = !range;
        byId('engine-rated-field').hidden = level !== 'matched';
        byId('engine-color-field').hidden = isRated() || byId('engine-variant').value === 'chaturaji';
        const alternatives = engineStatus?.alternatives || [];
        const canChoose = !isRated() && alternatives.length > 0;
        const previous = engineChoice.value;
        const primary = engineStatus?.primary;
        byId('engine-choice-field').hidden = !canChoose;
        engineChoice.disabled = !canChoose;
        const options = canChoose ? [...(engineStatus.available ? [{ ...primary, id: '' }] : []), ...alternatives] : [];
        if (Array.from(engineChoice.options, option => option.value).join(',') !== options.map(option => option.id).join(',')) {
            engineChoice.replaceChildren(...options.map(option => new Option(option.name, option.id)));
            if (options.some(option => option.id === previous)) engineChoice.value = previous;
        }
        ready = Boolean(engineStatus?.available || canChoose);
        showEngineAvailability(ready
            ? (canChoose ? '' : primary.name + (isRated() ? ' · Rated' : ''))
            : (engineStatus ? 'The engine for this variant is temporarily unavailable.' : ''));
    };
    byId('engine-variant').addEventListener('change', () => {
        updateEnginePaces();
        engineStatus = undefined;
        syncEngine();
        void updateEngine();
    });
    byId('new-engine-game').addEventListener('click', () => { void updateEngine(); });
    void updateEngine();
    engineForm.addEventListener('change', syncEngine);
    engineForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (!ready || engineBusy) return;
        const errorText = byId('engine-error');
        engineBusy = true;
        showEngineAvailability();
        errorText.textContent = '';
        try {
            const level = byId('engine-level').value;
            const config = {
                preset: engineModes.value,
                variant: byId('engine-variant').value,
                rated: isRated(),
                engine: engineChoice.disabled ? undefined : engineChoice.value || undefined,
                color: byId('engine-color').value,
                customElo: level === 'custom' ? byId('engine-elo').valueAsNumber : undefined,
                minElo: level === 'range' ? byId('engine-min-elo').valueAsNumber : undefined,
                maxElo: level === 'range' ? byId('engine-max-elo').valueAsNumber : undefined,
            };
            if (config.variant === 'chaturaji') {
                const control = { blitz: '3+2', '5+2': '5+2', rapid: '10+5' }[config.preset];
                const room = await api('/api/four-player', { control, mode: 'chaturaji', bots: true, visibility: 'private',
                    rated: config.rated, customElo: config.customElo, minElo: config.minElo, maxElo: config.maxElo });
                navigate('/four-player/' + room.code);
            } else {
                const game = await api('/api/engine/game', config);
                navigate('/games/' + game.id);
            }
        } catch (error) {
            errorText.textContent = error.message;
        } finally {
            engineBusy = false;
            byId('engine-start').disabled = !ready;
        }
    });

    function showChat(messages) {
        const signature = messages.map(message => message.id).join(',');
        if (signature === lastChat) return;
        lastChat = signature;
        const list = byId('game-chat-log');
        list.replaceChildren(...messages.map(message => {
            const row = document.createElement('li');
            const author = document.createElement('strong');
            const body = document.createElement('span');
            author.textContent = message.name;
            body.textContent = message.body;
            row.append(author, body);
            return row;
        }));
        list.scrollTop = list.scrollHeight;
    }

    function fetchChat(id) {
        lastChatPoll = Date.now();
        api('/api/games/' + id + '/chat').then(messages => {
            if (id === currentGame) showChat(messages);
        }).catch(() => {});
    }

    byId('game-chat-form').addEventListener('submit', async event => {
        event.preventDefault();
        const id = currentGame;
        const input = byId('chat-message');
        const button = event.currentTarget.querySelector('button');
        button.disabled = true;
        byId('chat-feedback').textContent = '';
        try {
            await api('/api/games/' + id + '/chat', { message: input.value });
            if (currentGame === id) {
                input.value = '';
                fetchChat(id);
            }
        } catch (error) {
            if (currentGame === id) byId('chat-feedback').textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });

    byId('analyze-position').addEventListener('click', async event => {
        const { game, reviewPly } = gameState();
        if (!game) return;
        const button = event.currentTarget;
        const result = byId('analysis-result');
        const ply = reviewPly ?? game.history.length;
        button.disabled = true;
        result.textContent = 'Analyzing position…';
        try {
            const response = await api('/api/games/' + game.id + '/analysis?ply=' + ply);
            const current = gameState();
            if (currentGame !== game.id || (current.reviewPly ?? current.game?.history.length) !== ply) return;
            showSuggestion(response.move, ply);
            if (response.terminal) {
                result.textContent = 'This is the final position. Select an earlier move to analyze it.';
            } else {
                const score = response.evaluation;
                const value = score && score.value * (response.turn === 'white' ? 1 : -1);
                const evaluation = score?.type === 'mate' ? 'Mate ' + value :
                    score ? (value >= 0 ? '+' : '') + (value / 100).toFixed(2) : 'Evaluation unavailable';
                result.textContent = 'Ply ' + ply + ' · ' + evaluation + (response.move ? ' · Best move ' + response.move : '') +
                    (score?.line.length ? ' · ' + score.line.join(' ') : '');
            }
        } catch (error) {
            if (currentGame === game.id) result.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });

    function playPuzzleSquares(from, to) {
        tryPuzzleMove(promotionMove(puzzle.fen, from, to) ? from + to + byId('puzzle-promotion').value : from + to);
    }

    function renderPuzzle() {
        byId('puzzle-board-view').hidden = !puzzle;
        byId('puzzle-move-form').hidden = !puzzle || puzzle.solved;
        if (!puzzle) return;
        const select = (square, piece) => {
            if (puzzle.solved || puzzleBusy) return;
            const own = piece && (piece === piece.toUpperCase()) === (puzzle.color === 'white');
            if (puzzleSelection && !own) {
                const start = puzzleSelection;
                puzzleSelection = undefined;
                playPuzzleSquares(start, square);
            } else {
                puzzleSelection = own && puzzleSelection !== square ? square : undefined;
                renderPuzzle();
            }
        };
        renderSquares(byId('puzzle-fallback'), puzzle.fen, true, { color: puzzle.color, select, selected: puzzleSelection });
        const pieces = boardLibrary();
        if (!pieces) return;
        const config = { fen: puzzle.fen, orientation: puzzle.color, ...pieces.boardSettings(puzzle.fen, !puzzle.solved),
            premovable: { enabled: false }, drawable: { enabled: false } };
        config.movable.events = { after: playPuzzleSquares };
        if (puzzleBoard) puzzleBoard.set(config);
        else puzzleBoard = pieces.Chessground(byId('puzzle-board'), config);
    }

    async function tryPuzzleMove(move) {
        if (!puzzle || puzzle.solved || puzzleBusy) {
            if (puzzleBoard && puzzle) puzzleBoard.set({ fen: puzzle.fen });
            return;
        }
        puzzleBusy = true;
        const message = byId('puzzle-feedback');
        try {
            puzzle = await api('/api/puzzles/' + puzzle.id + '/move', { move });
            if (puzzle.solved) sounds()?.play('end', 'win');
            else if (puzzle.correct) sounds()?.play('move');
            message.textContent = puzzle.solved ? 'Solved.' : puzzle.correct ? 'Correct. Find the next move.' : 'Try a different move.';
            byId('puzzle-move').value = '';
        } catch (error) {
            message.textContent = error.message;
        } finally {
            puzzleBusy = false;
            renderPuzzle();
        }
    }

    byId('puzzle-next').addEventListener('submit', async event => {
        event.preventDefault();
        if (puzzleBusy) return;
        puzzleBusy = true;
        const button = event.currentTarget.querySelector('button');
        button.disabled = true;
        try {
            ({ puzzle } = await api('/api/puzzles/next', { difficulty: byId('puzzle-difficulty').value }));
            puzzleSelection = undefined;
            byId('puzzle-feedback').textContent = puzzle ?
                'Puzzle ' + puzzle.elo + ' · ' + (puzzle.color === 'white' ? 'White' : 'Black') + ' to move.' :
                'You have seen every puzzle in this collection.';
            renderPuzzle();
        } catch (error) {
            byId('puzzle-feedback').textContent = error.message;
        } finally {
            puzzleBusy = false;
            button.disabled = false;
        }
    });
    byId('puzzle-move-form').addEventListener('submit', event => {
        event.preventDefault();
        tryPuzzleMove(byId('puzzle-move').value);
    });

    return {
        pick(preset) { if (preset !== 'custom') void queue('join', preset); },
        onRoute({ lobby, gameId, puzzles }) {
            const wasLobby = inLobby;
            inLobby = lobby;
            if (gameId !== currentGame) {
                currentGame = gameId;
                lastChat = '';
                lastChatPoll = 0;
                byId('game-chat-log').replaceChildren();
                byId('chat-message').value = byId('chat-feedback').textContent = byId('analysis-result').textContent = '';
                byId('game-chat').hidden = byId('game-analysis').hidden = true;
            }
            byId('queue-panel').hidden = !signedIn();
            if (inLobby) {
                if (!wasLobby || !ready) updateCounts();
                if (signedIn()) queue('poll');
            }
            if (puzzles) {
                byId('puzzle-next').hidden = !signedIn();
                if (signedIn() && !puzzle) byId('puzzle-feedback').textContent = 'Choose a difficulty and get a new puzzle.';
                renderPuzzle();
            }
        },
        onBoardReady() { if (!byId('puzzles').hidden) renderPuzzle(); },
        onGame(game, participant) {
            byId('game-analysis').hidden = !signedIn() || game.status !== 'finished';
            const chat = participant && !game.engine && ['active', 'finished'].includes(game.status);
            byId('game-chat').hidden = !chat;
            if (chat && Date.now() - lastChatPoll > 3500) fetchChat(game.id);
        },
    };
}

