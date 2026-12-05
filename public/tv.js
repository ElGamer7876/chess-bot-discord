const byId = id => document.getElementById(id);

export function createTv({ api, clock, boardLibrary, renderSquares, internalPath, controlLabel, showPlayerName }) {
    let active = false;
    let featured;
    let remoteBoard;
    let game;
    let fetchedAt = 0;
    let timers = [];
    let lineup = [];
    let listRequest = 0;
    let gameRequest = 0;
    let gameBusy = false;
    let displayed;

    function updateClocks() {
        if (!game) return;
        for (const [side, token] of [['white', 'w'], ['black', 'b']]) {
            const player = byId('tv-' + side);
            const running = game.status === 'active' && !game.openingDeadline && game.turn === token;
            const remaining = game[side + 'Ms'] - (running ? performance.now() - fetchedAt : 0);
            player.dataset.turn = running;
            player.querySelector('.player-clock').textContent = clock(remaining, game.control?.days);
        }
    }

    function renderPosition() {
        if (!game || !active) return;
        renderSquares(byId('tv-fallback'), game.fen, false, { duck: game.duck });
        const engine = boardLibrary();
        if (!engine) return;
        const config = { fen: game.fen, lastMove: game.lastMove || [], viewOnly: true, drawable: engine.duckDrawable(game.duck) };
        if (remoteBoard) remoteBoard.set(config);
        else remoteBoard = engine.Chessground(byId('tv-board'), config);
    }

    function drawGame(data) {
        game = data;
        fetchedAt = performance.now();
        byId('tv-board-view').hidden = byId('tv-score').hidden = false;
        const key = [data.id, data.fen, data.duck, data.history.length].join('|');
        if (displayed !== key) {
            displayed = key;
            renderPosition();
            const moves = [];
            for (let index = 0; index < data.history.length; index += 2) {
                const row = document.createElement('li');
                for (const san of data.history.slice(index, index + 2)) {
                    const move = document.createElement('span');
                    move.textContent = san;
                    row.append(move);
                }
                moves.push(row);
            }
            byId('tv-moves').replaceChildren(...moves);
            byId('tv-moves').scrollTop = byId('tv-moves').scrollHeight;
        }
        for (const side of ['white', 'black']) {
            const player = byId('tv-' + side);
            showPlayerName(player.querySelector('.player-name'), data[side]);
            player.querySelector('.player-rating').textContent = data.control ? data[side].elo : '';
        }
        byId('tv-status').textContent = data.result ? data.result + ' · ' + data.reason :
            data.control ? controlLabel(data.control) + ' · ' + (data.rated ? 'Rated' : 'Casual') : 'Live game';
        byId('tv-open').href = internalPath('/games/' + data.id);
        updateClocks();
    }

    async function fetchGame() {
        if (!featured || !active || gameBusy) return;
        gameBusy = true;
        const id = featured;
        const request = gameRequest;
        try {
            const data = await api('/api/games/' + id);
            if (request === gameRequest && featured === id && active) drawGame(data);
        } catch (error) {
            if (featured === id) byId('tv-status').textContent = error.message;
        } finally {
            gameBusy = false;
        }
    }

    function showLineup() {
        const list = byId('tv-games');
        list.replaceChildren(...lineup.map(item => {
            const row = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('aria-current', String(item.id === featured));
            const players = document.createElement('strong');
            players.textContent = item.white + ' vs. ' + item.black;
            const pace = document.createElement('small');
            pace.textContent = item.control ? controlLabel(item.control) : 'Game #' + item.id;
            button.append(players, pace);
            button.addEventListener('click', () => follow(item.id));
            row.append(button);
            return row;
        }));
    }

    function follow(id) {
        if (featured === id) return;
        featured = id;
        game = null;
        gameRequest++;
        byId('tv-board-view').hidden = byId('tv-score').hidden = true;
        showLineup();
        if (id) fetchGame();
    }

    async function fetchList() {
        const request = ++listRequest;
        const mode = byId('tv-mode').value;
        try {
            const list = await api('/api/tv?mode=' + encodeURIComponent(mode));
            if (!active || listRequest !== request) return;
            const changed = JSON.stringify(lineup) !== JSON.stringify(list);
            lineup = list;
            const next = lineup.some(item => item.id === featured) ? featured : lineup[0]?.id;
            if (next !== featured) follow(next);
            else if (changed) showLineup();
            if (!next) byId('tv-status').textContent = 'No live games in this category.';
        } catch (error) {
            if (listRequest === request && active) byId('tv-status').textContent = error.message;
        }
    }

    async function fetchFourPlayer() {
        try {
            const games = await api('/api/tv/four-player');
            if (!active) return;
            const labels = { teams: 'Teams', ffa: 'Free-for-All', bughouse: 'Bughouse', chaturaji: 'Chaturaji' };
            byId('tv-four-games').replaceChildren(...games.map(room => {
                const row = document.createElement('li');
                const link = document.createElement('a');
                link.href = internalPath('/four-player/' + room.code);
                const name = document.createElement('strong');
                name.textContent = labels[room.mode] || 'Four-player';
                const info = document.createElement('small');
                info.textContent = room.control + ' · ' + room.players.join(', ');
                link.append(name, info);
                row.append(link);
                return row;
            }));
            byId('tv-four-status').textContent = games.length ? '' : 'No public four-player games are live.';
        } catch {
            if (active) byId('tv-four-status').textContent = 'Could not load four-player games.';
        }
    }

    byId('tv-mode').addEventListener('change', () => { follow(); fetchList(); });
    return {
        setActive(visible) {
            if (visible === active) return;
            active = visible;
            if (!active) {
                for (const timer of timers) clearInterval(timer);
                timers = [];
                return;
            }
            void fetchList();
            void fetchFourPlayer();
            void fetchGame();
            timers = [setInterval(fetchList, 5000), setInterval(fetchFourPlayer, 5000),
                setInterval(fetchGame, 1500), setInterval(updateClocks, 250)];
        },
        onBoardReady: renderPosition,
    };
}

