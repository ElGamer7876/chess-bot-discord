import { Chessground, boardSettings, isPromotion } from '/generated/board.js';

const byId = id => document.getElementById(id);
const files = 'abcdefgh';
const symbols = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const pieces = { k: 'rey', q: 'dama', r: 'torre', b: 'alfil', n: 'caballo', p: 'peón' };
const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const gameId = /^\/partidas\/([1-9]\d*)\/?$/.exec(location.pathname)?.[1];
const statusPage = /^\/status\/?$/.test(location.pathname);
const embedded = window.parent !== window && new URLSearchParams(location.search).has('frame_id');
const internalPath = path => path + (embedded ? location.search : '');
let auth = null;
let profile = null;
let game = null;
let fetchedAt = 0;
let selection = null;
let boardKey = '';
let sending = false;
let pgnUrl = null;
let lichessBoard;

async function api(path, body) {
    const headers = {};
    if (auth) headers.Authorization = 'Bearer ' + auth;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, {
        method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'No se pudo consultar el servicio.');
    return data;
}

function entries(fen) {
    return fen.split(' ')[0].split('/').flatMap((rank, row) => {
        const cells = [...rank].flatMap(piece => /[1-8]/.test(piece) ? Array(Number(piece)).fill('') : [piece]);
        return cells.map((piece, column) => ({ piece, row, column, square: files[column] + (8 - row) }));
    });
}

function board(node, fen, live) {
    const squares = entries(fen);
    const ownColor = profile?.uid === game?.black.uid ? 'b' : 'w';
    if (live && ownColor === 'b') squares.reverse();
    node.replaceChildren(...squares.map(({ piece, row, column, square }, index) => {
        const element = document.createElement(live ? 'button' : 'span');
        const white = piece && piece === piece.toUpperCase();
        const type = piece.toLowerCase();
        element.className = 'square' + ((row + column) % 2 ? ' dark' : '') + (white ? ' is-white' : '');
        if (piece) element.textContent = symbols[type];
        if (live) {
            element.type = 'button';
            element.dataset.square = square;
            element.setAttribute('aria-pressed', String(selection === square));
            element.setAttribute('aria-label', square + (piece ? ' · ' + pieces[type] + (white ? ' blanco' : ' negro') : ' · vacía'));
            element.addEventListener('click', () => selectSquare(square, piece, ownColor));
        }
        if (index % 8 === 0 || index >= 56) {
            const coordinate = document.createElement('span');
            coordinate.className = 'coord';
            coordinate.textContent = (index % 8 === 0 ? square[1] : '') + (index >= 56 ? square[0] : '');
            coordinate.setAttribute('aria-hidden', 'true');
            element.append(coordinate);
        }
        return element;
    }));
}

function selectSquare(square, piece, ownColor) {
    if (!canMove() || sending) return;
    const color = piece === piece.toUpperCase() ? 'w' : 'b';
    if (selection === square) selection = null;
    else if (piece && color === ownColor) selection = square;
    else if (selection) {
        moveOnBoard(selection, square);
        selection = null;
    }
    for (const button of byId('board').children) {
        button.setAttribute('aria-pressed', String(button.dataset.square === selection));
    }
}

function moveOnBoard(from, to) {
    if (!canMove() || sending) return;
    if (isPromotion(game.fen, from, to)) {
        lichessBoard?.set({ fen: game.fen });
        byId('promotion-control').hidden = false;
        const picker = byId('promotion');
        const updateMove = () => { byId('move').value = from + to + picker.value; };
        picker.onchange = updateMove;
        updateMove();
        picker.focus();
    } else {
        act('move', from + to);
    }
}

function renderLichessBoard() {
    const config = {
        fen: game.fen,
        lastMove: game.lastMove || [],
        orientation: profile?.uid === game.black.uid ? 'black' : 'white',
        ...boardSettings(game.fen, canMove() && !sending),
        premovable: { enabled: false },
        drawable: { enabled: false },
    };
    if (lichessBoard) lichessBoard.set(config);
    else {
        config.movable.events = { after: moveOnBoard };
        lichessBoard = Chessground(byId('lichess-board'), config);
    }
}

function canMove() {
    if (!game || !profile || game.status !== 'active') return false;
    const turn = game.turn === 'w' ? game.white : game.black;
    return profile.uid === turn.uid;
}

function clock(ms) {
    const seconds = Math.ceil(Math.max(0, ms) / 1000);
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function updateClocks() {
    if (!game) return;
    for (const [side, letter] of [['white', 'w'], ['black', 'b']]) {
        const running = game.status === 'active' && game.turn === letter;
        const left = game[side + 'Ms'] - (running ? performance.now() - fetchedAt : 0);
        const text = game[side].name + ' · ' + clock(left);
        if (byId(side).textContent !== text) byId(side).textContent = text;
    }
}

function showGame(data) {
    const nextKey = [data.fen, profile?.uid, data.status, sending].join('|');
    if (game !== data) fetchedAt = performance.now();
    game = data;
    if (boardKey !== nextKey) {
        selection = null;
        board(byId('board'), data.fen, true);
        renderLichessBoard();
        boardKey = nextKey;
        byId('promotion-control').hidden = true;
        const rows = data.history.filter((_, index) => index % 2 === 0).map((san, index) => {
            const line = document.createElement('li');
            line.textContent = [san, data.history[index * 2 + 1]].filter(Boolean).join('   ');
            return line;
        });
        byId('moves').replaceChildren(...rows);
        byId('moves').scrollTop = byId('moves').scrollHeight;
    }
    byId('game-title').textContent = 'Partida #' + data.id;
    const rivalOffer = data.drawOffer && profile && data.drawOffer !== profile.uid;
    const active = data.status === 'active';
    const pending = data.status === 'pending';
    const participant = profile && [data.white.uid, data.black.uid].includes(profile.uid);
    const message = data.result ? data.result + ' · ' + data.reason :
        pending ? 'El reto está pendiente.' : active ?
            (canMove() ? 'Tu turno.' : 'Turno de ' + (data.turn === 'w' ? data.white.name : data.black.name) + '.') : 'Reto cancelado.';
    if (byId('game-state').textContent !== message) byId('game-state').textContent = message;
    for (const button of document.querySelectorAll('[data-action]')) {
        const action = button.dataset.action;
        button.hidden = !participant || !(pending ? (action === 'cancel' ? profile.uid === data.white.uid :
            ['accept', 'decline'].includes(action) && profile.uid === data.black.uid) :
            active && (['draw', 'resign'].includes(action) || (action === 'claim' && data.claim && canMove())));
        button.disabled = sending;
        if (action === 'draw') button.textContent = rivalOffer ? 'Aceptar tablas' :
            data.drawOffer ? 'Tablas ofrecidas' : 'Ofrecer tablas';
    }
    byId('move-form').hidden = !canMove();
    byId('move-form').querySelector('button').disabled = sending;
    const download = byId('download');
    if (data.result && !pgnUrl) {
        pgnUrl = URL.createObjectURL(new Blob([data.pgn], { type: 'application/x-chess-pgn' }));
        download.href = pgnUrl;
        download.download = 'partida-' + data.id + '.pgn';
    }
    download.hidden = !data.result;
    updateClocks();
}

async function getGame() {
    if (sending) return;
    try {
        const data = await api('/api/games/' + gameId);
        if (!sending && (!game || game.serverTime <= data.serverTime)) showGame(data);
    } catch (error) {
        if (!game) byId('game-error').textContent = error.message;
    }
}

async function act(operation, move) {
    if (sending) return;
    sending = true;
    showGame(game);
    byId('game-error').textContent = '';
    const body = { operation, move, requestId: crypto.randomUUID() };
    try {
        let data;
        try {
            data = await api('/api/games/' + gameId, body);
        } catch (error) {
            if (!['TimeoutError', 'TypeError'].includes(error.name)) throw error;
            data = await api('/api/games/' + gameId, body);
        }
        byId('move').value = '';
        showGame(data);
    } catch (error) {
        byId('game-error').textContent = error.message;
    } finally {
        sending = false;
        showGame(game);
    }
}

async function updateStatus() {
    const labels = { operational: 'Disponible', unavailable: 'Sin conexión', unknown: 'Sin señal' };
    try {
        const response = await api('/api/status');
        for (const key of ['api', 'database', 'bot']) {
            byId(key + '-state').dataset.state = response[key];
            byId(key + '-state').textContent = labels[response[key]];
        }
        byId('status-description').textContent = 'Última consulta: ' + new Date(response.checkedAt).toLocaleTimeString('es');
        byId('last-bot').textContent = response.observedAt ?
            'Última señal del bot: ' + new Date(response.observedAt).toLocaleString('es') : 'Esperando la primera señal del bot.';
    } catch {
        byId('api-state').dataset.state = 'unavailable';
        byId('api-state').textContent = 'Sin conexión';
        for (const key of ['database', 'bot']) {
            byId(key + '-state').dataset.state = 'unknown';
            byId(key + '-state').textContent = 'Sin datos actuales';
        }
        byId('status-description').textContent = 'La consulta del estado falló. Se volverá a intentar.';
    }
}

async function activityProfile() {
    const { DiscordSDK } = await import('/generated/sdk.js');
    const { clientId } = await api('/api/config');
    // Only the Discord window can feed RPC messages to the SDK parser.
    const source = window.parent.opener ?? window.parent;
    window.addEventListener('message', event => {
        if (event.source !== source) event.stopImmediatePropagation();
    }, { capture: true });
    const sdk = new DiscordSDK(clientId, { disableConsoleLogOverride: true });
    let timer;
    try {
        await Promise.race([
            sdk.ready(),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Discord no respondió.')), 12000); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
    const { code } = await sdk.commands.authorize({ client_id: clientId, response_type: 'code', scope: ['identify'], prompt: 'none' });
    const session = await api('/api/activity/session', { code });
    await sdk.commands.authenticate({ access_token: session.accessToken });
    auth = session.token;
    return session.profile;
}

function allowChallenges() {
    byId('challenge-panel').hidden = false;
    byId('challenge').addEventListener('submit', async event => {
        event.preventDefault();
        const button = event.currentTarget.querySelector('button');
        button.disabled = true;
        byId('challenge-error').textContent = '';
        const request = {
            rivalUid: byId('rival-uid').value,
            minutes: byId('challenge-minutes').valueAsNumber,
            increment: byId('challenge-increment').valueAsNumber,
            requestId: crypto.randomUUID(),
        };
        try {
            let created;
            try {
                created = await api('/api/games', request);
            } catch (error) {
                if (!['TimeoutError', 'TypeError'].includes(error.name)) throw error;
                created = await api('/api/games', request);
            }
            location.assign(internalPath('/partidas/' + created.id));
        } catch (error) {
            byId('challenge-error').textContent = error.message;
            button.disabled = false;
        }
    });
}

let recentSignature;
async function updateRecent() {
    try {
        const games = await api('/api/games');
        const signature = JSON.stringify(games);
        if (signature === recentSignature) return;
        recentSignature = signature;
        const items = games.map(item => {
            const li = document.createElement('li');
            const link = document.createElement('a');
            link.href = internalPath('/partidas/' + item.id);
            link.textContent = '#' + item.id + ' · ' + item.white + ' contra ' + item.black;
            li.append(link, item.result ? ' · ' + item.result : item.status === 'pending' ? ' · Reto pendiente' : '');
            return li;
        });
        const empty = document.createElement('li');
        empty.textContent = 'Aún no tienes partidas.';
        byId('recent').replaceChildren(...(items.length ? items : [empty]));
    } catch {
        if (recentSignature === undefined) byId('recent').firstElementChild.textContent = 'No se pudieron cargar tus partidas.';
    }
}

async function initialize() {
    byId('home').hidden = !!(statusPage || gameId);
    byId('status').hidden = !statusPage;
    byId('game').hidden = !gameId;
    if (statusPage) {
        updateStatus();
        setInterval(updateStatus, 5000);
        return;
    }
    if (!gameId) {
        board(byId('preview-board'), startFen, false);
        Chessground(byId('preview-lichess'), { fen: startFen, viewOnly: true, drawable: { enabled: false } });
    }
    byId('lookup').addEventListener('submit', event => {
        event.preventDefault();
        location.assign(internalPath('/partidas/' + byId('game-id').value));
    });
    if (gameId) byId('top-login').href = '/auth/login?next=' + encodeURIComponent(location.pathname);
    if (embedded) {
        byId('login').hidden = byId('top-login').hidden = true;
        byId('activity-login').hidden = false;
    }
    try {
        profile = embedded ? await activityProfile() : await api('/api/me');
        byId('login').hidden = byId('top-login').hidden = byId('activity-login').hidden = true;
        byId('profile').textContent = profile.name + ' · UID ' + profile.uid;
        byId('profile').hidden = false;
    } catch (error) {
        if (embedded) {
            byId('activity-login').textContent = 'No se pudo conectar con Discord. Cierra la Actividad e inténtalo de nuevo.';
            byId('game-error').textContent = error.message;
        }
    }
    if (!gameId) {
        if (!profile) return;
        allowChallenges();
        updateRecent();
        setInterval(updateRecent, 5000);
        return;
    }
    document.querySelectorAll('[data-action]').forEach(button => button.addEventListener('click', () => act(button.dataset.action)));
    byId('move-form').addEventListener('submit', event => {
        event.preventDefault();
        act('move', byId('move').value);
    });
    getGame();
    setInterval(getGame, 1500);
    setInterval(updateClocks, 250);
}

initialize();
