const byId = id => document.getElementById(id);
const files = 'abcdefgh';
const symbols = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const pieces = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const gamePath = /^\/(?:games|partidas)\/([1-9]\d*)\/?$/;
const statusPath = /^\/status\/?$/;
const playerPath = /^\/players\/([1-9]\d*)\/?$/;
const settingsPath = /^\/settings\/?$/;
const activityParams = new URLSearchParams(location.search);
const embedded = window.parent !== window && activityParams.has('frame_id');
const activitySessionKey = 'chess-activity:' + (activityParams.get('instance_id') || activityParams.get('frame_id'));
const internalPath = path => {
    const [pathname, fragment] = path.split('#');
    return pathname + (embedded ? location.search : '') + (fragment ? '#' + fragment : '');
};
const titleCase = word => word[0].toUpperCase() + word.slice(1);
const controlLabel = control => titleCase(control.category) + ' · ' +
    (control.days ? control.days + (control.days === 1 ? ' day' : ' days') + ' per move' : control.minutes + '+' + control.increment);
let auth = null;
let profile = null;
let game = null;
let fetchedAt = 0;
let selection = null;
let boardKey = '';
let sending = false;
let pgnUrl = null;
let lichessBoard;
let boardLibrary;
let reviewPly = null;
let renderedHistory = 0;
let gameId;
let routeVersion = 0;
let routeTimers = [];
let showLobbyFragment;
let account;
let accountError;
let authFinished = false;
let sounds;

async function api(path, body) {
    const headers = {};
    if (auth) headers.Authorization = 'Bearer ' + auth;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, {
        method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not reach the service.');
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
            element.setAttribute('aria-label', square + (piece ? ' · ' + pieces[type] + (white ? ' white' : ' black') : ' · empty'));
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
    const destinations = selection && account?.preferences.legalMoves !== false ?
        boardLibrary?.boardSettings(game.fen, true).movable.dests.get(selection) : null;
    for (const button of byId('board').children) {
        button.setAttribute('aria-pressed', String(button.dataset.square === selection));
        button.toggleAttribute('data-legal', !!destinations?.includes(button.dataset.square));
    }
}

function moveOnBoard(from, to) {
    if (!canMove() || sending) return;
    const piece = entries(game.fen).find(entry => entry.square === from)?.piece;
    if ((to[1] === '1' || to[1] === '8') && piece?.toLowerCase() === 'p') {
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

function renderLichessBoard(position) {
    if (!boardLibrary) return;
    const config = {
        fen: position.fen,
        lastMove: position.lastMove || [],
        orientation: profile?.uid === game.black.uid ? 'black' : 'white',
        ...boardLibrary.boardSettings(position.fen, canMove() && !sending),
        premovable: { enabled: false },
        drawable: { enabled: false },
        animation: { enabled: account?.preferences.animation !== false },
    };
    config.movable.showDests = account?.preferences.legalMoves !== false;
    if (lichessBoard) lichessBoard.set(config);
    else {
        config.movable.events = { after: moveOnBoard };
        lichessBoard = boardLibrary.Chessground(byId('lichess-board'), config);
    }
}

async function loadChessground() {
    const root = document.documentElement;
    root.dataset.boardFallback = '';
    try {
        boardLibrary = await import('/generated/board.js');
        delete root.dataset.boardFallback;
        boardLibrary.Chessground(byId('preview-lichess'), { fen: startFen, viewOnly: true, drawable: { enabled: false } });
        if (game) showGame(game);
    } catch {
        boardLibrary = null;
        root.dataset.boardFallback = '';
    }
}

function canMove() {
    if (!game || !profile || game.status !== 'active' || reviewPly !== null) return false;
    const turn = game.turn === 'w' ? game.white : game.black;
    return profile.uid === turn.uid;
}

function clock(ms, daily) {
    const seconds = Math.ceil(Math.max(0, ms) / 1000);
    if (daily && seconds >= 3600) {
        const days = Math.floor(seconds / 86400);
        const hours = Math.floor(seconds % 86400 / 3600);
        return days ? days + 'd ' + hours + 'h' : hours + 'h ' + Math.floor(seconds % 3600 / 60) + 'm';
    }
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function updateClocks() {
    if (!game) return;
    for (const [side, letter] of [['white', 'w'], ['black', 'b']]) {
        const running = game.status === 'active' && game.turn === letter;
        const left = game[side + 'Ms'] - (running ? performance.now() - fetchedAt : 0);
        const player = byId(side);
        const display = player.querySelector('.player-clock');
        const text = clock(left, game.control?.days);
        if (display.textContent !== text) display.textContent = text;
        player.dataset.turn = running;
    }
}

function showGame(data) {
    const nextKey = [data.fen, profile?.uid, data.status, sending, reviewPly, !!boardLibrary].join('|');
    if (game !== data) fetchedAt = performance.now();
    if (game?.id === data.id && sounds) {
        if (data.result && !game.result) sounds.play('end');
        else if (data.history.length > game.history.length) {
            const move = data.history.at(-1);
            sounds.play(/[+#]$/.test(move) ? 'check' : move.includes('x') ? 'capture' : 'move');
        }
    }
    game = data;
    byId('game-loading').hidden = true;
    byId('game-board-view').hidden = byId('game-panel').hidden = false;
    if (boardKey !== nextKey) {
        selection = null;
        try {
            const position = reviewPly === null ? data : boardLibrary.reviewPosition(data.history, reviewPly);
            board(byId('board'), position.fen, true);
            renderLichessBoard(position);
        } catch {
            boardLibrary = null;
            reviewPly = null;
            document.documentElement.dataset.boardFallback = '';
            board(byId('board'), data.fen, true);
        }
        boardKey = nextKey;
        byId('promotion-control').hidden = true;
    }
    if (renderedHistory !== data.history.length) {
        const rows = data.history.filter((_, index) => index % 2 === 0).map((_, index) => {
            const line = document.createElement('li');
            for (const ply of [index * 2 + 1, index * 2 + 2]) {
                const san = data.history[ply - 1];
                if (!san) break;
                const move = document.createElement('button');
                move.type = 'button';
                move.dataset.ply = ply;
                move.textContent = san;
                move.setAttribute('aria-label', 'Move ' + (index + 1) + (ply % 2 ? ', White: ' : ', Black: ') + san);
                move.addEventListener('click', () => review(ply));
                line.append(move);
            }
            return line;
        });
        byId('moves').replaceChildren(...rows);
        renderedHistory = data.history.length;
        if (reviewPly === null) byId('moves').scrollTop = byId('moves').scrollHeight;
    }
    updateReviewControls();
    byId('game-title').textContent = 'Game #' + data.id;
    byId('game-panel').dataset.orientation = profile?.uid === data.black.uid ? 'black' : 'white';
    const control = byId('game-control');
    control.hidden = !data.control;
    if (data.control) control.textContent = controlLabel(data.control) + ' · ' + (data.rated ? 'Rated' : 'Casual');
    for (const side of ['white', 'black']) {
        byId(side).querySelector('.player-name').textContent = data[side].name;
        const rating = data.ratings?.[side];
        const delta = rating ? rating.after - rating.before : 0;
        byId(side).querySelector('.player-rating').textContent = !data.control || data[side].elo === undefined ?
            '' : rating ? rating.before + ' → ' + rating.after + ' (' + (delta >= 0 ? '+' : '') + delta + ')' : data[side].elo;
    }
    const rivalOffer = data.drawOffer && profile && data.drawOffer !== profile.uid;
    const active = data.status === 'active';
    const pending = data.status === 'pending';
    const participant = profile && [data.white.uid, data.black.uid].includes(profile.uid);
    const displayPly = reviewPly === 0 ? 'Starting position' : 'Reviewing move ' + Math.ceil(reviewPly / 2);
    const message = reviewPly !== null ? displayPly : data.result ? data.result + ' · ' + data.reason :
        pending ? 'Challenge pending.' : active ?
            (canMove() ? 'Your turn.' : 'To move: ' + (data.turn === 'w' ? data.white.name : data.black.name) + '.') : 'Challenge canceled.';
    if (byId('game-state').textContent !== message) byId('game-state').textContent = message;
    for (const button of document.querySelectorAll('[data-action]')) {
        const action = button.dataset.action;
        button.hidden = !participant || !(pending ? (action === 'cancel' ? profile.uid === data.white.uid :
            ['accept', 'decline'].includes(action) && profile.uid === data.black.uid) :
            active && (['draw', 'resign'].includes(action) || (action === 'claim' && data.claim && canMove())));
        button.disabled = sending;
        if (action === 'draw') button.textContent = rivalOffer ? 'Accept draw' :
            data.drawOffer ? 'Draw offered' : 'Offer a draw';
    }
    byId('move-form').hidden = !canMove();
    byId('move-form').querySelector('button').disabled = sending;
    const download = byId('download');
    if (data.result && !pgnUrl) {
        pgnUrl = URL.createObjectURL(new Blob([data.pgn], { type: 'application/x-chess-pgn' }));
        download.href = pgnUrl;
        download.download = 'game-' + data.id + '.pgn';
    }
    download.hidden = !data.result;
    updateClocks();
}

function updateReviewControls() {
    const max = game.history.length;
    const current = reviewPly ?? max;
    byId('move-controls').hidden = !boardLibrary || !max;
    for (const button of byId('moves').querySelectorAll('[data-ply]')) {
        button.disabled = !boardLibrary;
        button.setAttribute('aria-current', String(Number(button.dataset.ply) === current));
    }
    for (const button of byId('move-controls').querySelectorAll('[data-review]')) {
        button.disabled = ['first', 'previous'].includes(button.dataset.review) ? current === 0 : current === max;
    }
}

function review(ply) {
    if (!game || !boardLibrary || sending) return;
    reviewPly = ply === game.history.length ? null : ply;
    showGame(game);
    byId('moves').querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
}

async function getGame(showErrors = true) {
    if (sending || !gameId) return;
    const version = routeVersion;
    try {
        const data = await api('/api/games/' + gameId);
        if (version === routeVersion && !sending && (!game || game.serverTime <= data.serverTime)) {
            if (!game) byId('game-error').textContent = '';
            showGame(data);
        }
    } catch (error) {
        if (version === routeVersion && !game && showErrors) byId('game-loading').textContent = error.message;
    }
}

async function act(operation, move) {
    if (sending || !game) return;
    if (operation === 'resign' && account?.preferences.confirmResign && !window.confirm('Resign from this game?')) return;
    const version = routeVersion;
    const path = '/api/games/' + gameId;
    sending = true;
    showGame(game);
    byId('game-error').textContent = '';
    const body = { operation, move, requestId: crypto.randomUUID() };
    try {
        let data;
        try {
            data = await api(path, body);
        } catch (error) {
            if (!['TimeoutError', 'TypeError'].includes(error.name)) throw error;
            data = await api(path, body);
        }
        if (version !== routeVersion) return;
        byId('move').value = '';
        showGame(data);
    } catch (error) {
        if (version === routeVersion) byId('game-error').textContent = error.message;
    } finally {
        if (version === routeVersion) {
            sending = false;
            showGame(game);
        }
    }
}

async function updateStatus() {
    const labels = { operational: 'Operational', unavailable: 'Offline', unknown: 'No signal' };
    try {
        const response = await api('/api/status');
        for (const key of ['api', 'database', 'bot']) {
            byId(key + '-state').dataset.state = response[key];
            byId(key + '-state').textContent = labels[response[key]];
        }
        byId('status-description').textContent = 'Last checked: ' + new Date(response.checkedAt).toLocaleTimeString('en');
        byId('last-bot').textContent = response.observedAt ?
            'Last bot heartbeat: ' + new Date(response.observedAt).toLocaleString('en') : 'Waiting for the first bot heartbeat.';
    } catch {
        byId('api-state').dataset.state = 'unavailable';
        byId('api-state').textContent = 'Offline';
        for (const key of ['database', 'bot']) {
            byId(key + '-state').dataset.state = 'unknown';
            byId(key + '-state').textContent = 'No current data';
        }
        byId('status-description').textContent = 'The status check failed. Retrying shortly.';
    }
}

async function activityProfile() {
    // Discord can keep the Activity instance alive across navigation without replaying the SDK handshake.
    // Keep only our signed session token, scoped to this Activity instance and this browser tab.
    try {
        auth = sessionStorage.getItem(activitySessionKey);
        if (auth) return await api('/api/me');
    } catch {
        auth = null;
    }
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
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Discord did not respond.')), 12000); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
    const { code } = await sdk.commands.authorize({ client_id: clientId, response_type: 'code', scope: ['identify'], prompt: 'none' });
    const session = await api('/api/activity/session', { code });
    await sdk.commands.authenticate({ access_token: session.accessToken });
    auth = session.token;
    try {
        sessionStorage.setItem(activitySessionKey, auth);
    } catch {
        // The current Activity still has a session when the browser blocks storage.
    }
    return session.profile;
}

function choosePace(value) {
    byId('challenge-pace').value = value;
    const custom = value === 'custom';
    byId('custom-clock').hidden = !custom;
    byId('challenge-minutes').disabled = byId('challenge-increment').disabled = !custom;
    for (const button of byId('home').querySelectorAll('[data-pace]')) {
        button.setAttribute('aria-pressed', String(button.dataset.pace === value));
    }
}

function allowChallenges() {
    byId('challenge-panel').hidden = false;
    byId('sign-in-panel').hidden = true;
    byId('challenge-pace').addEventListener('change', event => choosePace(event.target.value));
    choosePace(byId('challenge-pace').value);
    byId('challenge').addEventListener('submit', async event => {
        event.preventDefault();
        const button = event.currentTarget.querySelector('button');
        button.disabled = true;
        byId('challenge-error').textContent = '';
        const pace = byId('challenge-pace').value;
        const request = {
            rivalUid: byId('rival-uid').value,
            rated: byId('challenge-rated').value === 'rated',
            requestId: crypto.randomUUID(),
        };
        if (pace === 'custom') Object.assign(request, {
            minutes: byId('challenge-minutes').valueAsNumber, increment: byId('challenge-increment').valueAsNumber,
        });
        else request.preset = pace;
        try {
            let created;
            try {
                created = await api('/api/games', request);
            } catch (error) {
                if (!['TimeoutError', 'TypeError'].includes(error.name)) throw error;
                created = await api('/api/games', request);
            }
            navigate('/games/' + created.id);
        } catch (error) {
            byId('challenge-error').textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });
}

let friendsSignature;
let friendsSearch = '';
let socialBusy = false;

function peopleList(container, people, emptyText) {
    const rows = people.map(person => {
        const row = document.createElement('li');
        const identity = document.createElement('div');
        identity.className = 'person-identity';
        const name = document.createElement('a');
        const info = document.createElement('small');
        const statuses = { friend: 'Friend', outgoing: 'Request sent', incoming: 'Incoming request' };
        name.textContent = person.name;
        name.href = internalPath('/players/' + person.uid);
        info.textContent = 'UID ' + person.uid + (person.relationship ? ' · ' + statuses[person.relationship] : '');
        identity.append(name, info);
        const actions = document.createElement('div');
        actions.className = 'person-actions';
        const choices = {
            friend: [['Challenge', 'challenge'], ['Remove', 'remove']],
            incoming: [['Accept', 'accept'], ['Decline', 'remove']],
            outgoing: [['Cancel request', 'remove']],
        };
        for (const [label, operation] of choices[person.relationship] || [['Add friend', 'request']]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.setAttribute('aria-label', label + ' · ' + person.name);
            button.addEventListener('click', () => {
                if (operation === 'challenge') {
                    byId('rival-uid').value = person.uid;
                    byId('challenge-pace').focus();
                    return;
                }
                editFriendship(person.uid, operation, button);
            });
            actions.append(button);
        }
        row.append(identity, actions);
        return row;
    });
    const empty = document.createElement('li');
    empty.textContent = emptyText;
    container.replaceChildren(...(rows.length ? rows : [empty]));
}

async function updateFriends() {
    const results = await api('/api/friends');
    const signature = JSON.stringify(results);
    if (signature === friendsSignature) return;
    friendsSignature = signature;
    peopleList(byId('friends'), results, 'You have no friends or pending requests.');
}

async function searchFriends(query) {
    const results = await api('/api/players?q=' + encodeURIComponent(query));
    friendsSearch = query;
    byId('search-results').hidden = false;
    peopleList(byId('found-players'), results, 'No players match that name or UID.');
}

async function editFriendship(uid, operation, button) {
    if (socialBusy) return;
    socialBusy = true;
    button.disabled = true;
    byId('friends-error').textContent = '';
    try {
        await api('/api/friends/' + uid, { operation });
        await updateFriends();
        if (friendsSearch) await searchFriends(friendsSearch);
    } catch (error) {
        byId('friends-error').textContent = error.message;
    } finally {
        socialBusy = false;
        button.disabled = false;
    }
}

function showRatings(container, ratings) {
    container.replaceChildren(...ratings.map(rating => {
        const row = document.createElement('div');
        const category = document.createElement('dt');
        const value = document.createElement('dd');
        category.textContent = titleCase(rating.category);
        value.textContent = rating.elo;
        value.title = rating.played + ' rated games';
        row.append(category, value);
        return row;
    }));
}

async function updateRatings() {
    try {
        showRatings(byId('ratings'), await api('/api/me/ratings'));
    } catch (error) {
        byId('ratings-error').textContent = error.message;
    }
}

function applyAccount(data) {
    account = data;
    const { preferences } = data;
    document.documentElement.dataset.coordinates = preferences.coordinates ? 'on' : 'off';
    window.dispatchEvent(new CustomEvent('chess:display', { detail: preferences }));
    choosePace(preferences.pace);
    byId('challenge-rated').value = preferences.rated ? 'rated' : 'casual';
    if (game) {
        boardKey = '';
        showGame(game);
    }
}

function showSettings() {
    const note = byId('settings-message');
    const form = byId('settings-form');
    form.hidden = !account;
    note.hidden = !!account;
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
    if (!account) {
        note.textContent = !authFinished ? 'Loading settings…' :
            accountError || (embedded ? 'Connect this Activity to Discord to change settings.' : 'Sign in with Discord to change settings.');
        return;
    }
}

function fillSettings(data) {
    const form = byId('settings-form');
    form.elements.namedItem('bio').value = data.bio;
    for (const [key, value] of Object.entries(data.preferences)) {
        const control = form.elements.namedItem(key);
        if (control.type === 'checkbox') control.checked = value;
        else control.value = value;
    }
}

function setupSettings() {
    const form = byId('settings-form');
    byId('settings-pace').replaceChildren(...Array.from(byId('challenge-pace').options)
        .filter(option => option.value !== 'custom').map(option => option.cloneNode(true)));
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!account) return;
        const button = form.querySelector('button[type=submit]');
        const message = byId('settings-feedback');
        const values = new FormData(form);
        const preferences = {};
        for (const [key, value] of Object.entries(account.preferences)) {
            preferences[key] = typeof value === 'boolean' ? values.has(key) : values.get(key);
        }
        button.disabled = true;
        message.textContent = '';
        try {
            const saved = await api('/api/me/settings', { bio: values.get('bio'), preferences });
            applyAccount(saved);
            fillSettings(saved);
            message.textContent = 'Settings saved.';
        } catch (error) {
            message.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });
}

let playerRequest = 0;
async function displayProfile(uid) {
    const request = ++playerRequest;
    const note = byId('profile-message');
    const record = byId('profile-record');
    const bio = byId('profile-bio');
    const edit = byId('edit-profile');
    const games = byId('profile-games-panel');
    byId('profile-name').textContent = 'Player profile';
    byId('profile-uid').textContent = '';
    byId('profile-ratings').replaceChildren();
    note.hidden = false;
    note.textContent = 'Loading profile…';
    record.hidden = bio.hidden = edit.hidden = games.hidden = true;
    try {
        const data = await api('/api/players/' + uid);
        if (request !== playerRequest) return;
        byId('profile-name').textContent = data.name;
        byId('profile-uid').textContent = 'UID ' + data.uid;
        bio.textContent = data.bio;
        bio.hidden = !data.bio;
        edit.hidden = profile?.uid !== data.uid;
        record.replaceChildren(...Object.entries(data.record).map(([key, value]) => {
            const item = document.createElement('div');
            const title = document.createElement('dt');
            const number = document.createElement('dd');
            title.textContent = titleCase(key);
            number.textContent = value;
            item.append(title, number);
            return item;
        }));
        record.hidden = games.hidden = false;
        note.hidden = true;
        showRatings(byId('profile-ratings'), data.ratings);
        displayRecent(byId('profile-games'), data.games, 'No games to show.');
    } catch (error) {
        if (request === playerRequest) note.textContent = error.message;
    }
}

function enableSocial() {
    byId('friends-link').hidden = byId('friends-panel').hidden = byId('ratings-panel').hidden = false;
    const showFriends = () => updateFriends().catch(error => { byId('friends-error').textContent = error.message; });
    showFriends();
    updateRatings();
    setInterval(() => { if (!socialBusy && !document.hidden && !byId('home').hidden) showFriends(); }, 10000);
    byId('player-search').addEventListener('submit', async event => {
        event.preventDefault();
        if (socialBusy) return;
        socialBusy = true;
        const button = event.currentTarget.querySelector('button');
        button.disabled = true;
        byId('friends-error').textContent = '';
        try {
            await searchFriends(byId('player-query').value.trim());
        } catch (error) {
            byId('friends-error').textContent = error.message;
        } finally {
            socialBusy = false;
            button.disabled = false;
        }
    });
}

let recentSignature;
function displayRecent(container, games, emptyText) {
    const items = games.map(item => {
        const li = document.createElement('li');
        const link = document.createElement('a');
        link.href = internalPath('/games/' + item.id);
        link.textContent = '#' + item.id + ' · ' + item.white + ' vs. ' + item.black;
        li.append(link, item.result ? ' · ' + item.result : item.status === 'pending' ? ' · Challenge pending' : '');
        if (item.control) {
            const control = document.createElement('small');
            control.textContent = controlLabel(item.control) + ' · ' + (item.rated ? 'Rated' : 'Casual');
            li.append(control);
        }
        return li;
    });
    const empty = document.createElement('li');
    empty.textContent = emptyText;
    container.replaceChildren(...(items.length ? items : [empty]));
}

async function updateRecent() {
    try {
        const games = await api('/api/games');
        const signature = JSON.stringify(games);
        if (signature === recentSignature) return;
        recentSignature = signature;
        displayRecent(byId('recent'), games, 'You have no games yet.');
        displayRecent(byId('daily-recent'), games.filter(item => item.control?.days), 'You have no Daily games yet.');
    } catch {
        if (recentSignature === undefined) byId('recent').firstElementChild.textContent = 'Could not load your games.';
    }
}

function lobbyViews() {
    const buttons = document.querySelectorAll('[data-lobby-view]');
    const show = selected => {
        for (const button of buttons) {
            const active = selected === button.dataset.lobbyView;
            button.setAttribute('aria-pressed', String(active));
            byId(button.dataset.lobbyView).hidden = !active;
        }
    };
    for (const button of buttons) button.addEventListener('click', () => show(button.dataset.lobbyView));
    showLobbyFragment = () => {
        if (location.hash === '#my-games') {
            show('my-games');
            byId('my-games').scrollIntoView({ block: 'nearest' });
        }
    };
    window.addEventListener('hashchange', showLobbyFragment);
    byId('games-link').addEventListener('click', () => { show('my-games'); });
}

function resetGameView() {
    if (pgnUrl) URL.revokeObjectURL(pgnUrl);
    lichessBoard?.destroy();
    lichessBoard = undefined;
    game = selection = reviewPly = pgnUrl = null;
    sending = false;
    boardKey = '';
    renderedHistory = 0;
    byId('moves').replaceChildren();
    byId('game-title').textContent = 'Game #' + gameId;
    byId('game-loading').textContent = 'Loading the position…';
    byId('game-loading').hidden = false;
    byId('game-board-view').hidden = byId('game-panel').hidden = true;
    byId('game-control').hidden = byId('move-form').hidden = byId('promotion-control').hidden = byId('download').hidden = true;
    byId('game-state').textContent = byId('game-error').textContent = '';
    for (const button of document.querySelectorAll('[data-action]')) button.hidden = true;
}

function applyRoute() {
    for (const timer of routeTimers) clearInterval(timer);
    routeTimers = [];
    const statusPage = statusPath.test(location.pathname);
    const nextGame = gamePath.exec(location.pathname)?.[1];
    const viewPlayer = playerPath.exec(location.pathname)?.[1];
    const settingsPage = settingsPath.test(location.pathname);
    if (nextGame !== gameId) {
        routeVersion++;
        gameId = nextGame;
        resetGameView();
    }
    byId('home').hidden = !!(statusPage || gameId || viewPlayer || settingsPage);
    byId('status').hidden = !statusPage;
    byId('game').hidden = !gameId;
    byId('player-profile').hidden = !viewPlayer;
    byId('settings').hidden = !settingsPage;
    if (!embedded) byId('top-login').href = '/auth/login?next=' + encodeURIComponent(location.pathname);
    if (statusPage) {
        updateStatus();
        routeTimers.push(setInterval(updateStatus, 5000));
    } else if (gameId) {
        getGame(!embedded || !!profile);
        routeTimers.push(setInterval(() => getGame(!embedded || !!profile), 1500), setInterval(updateClocks, 250));
    } else if (viewPlayer) {
        displayProfile(viewPlayer);
    } else if (settingsPage) {
        showSettings();
        sounds?.activatePanel();
    } else {
        showLobbyFragment();
        if (location.hash === '#friends-panel' && profile) byId('friends-panel').scrollIntoView();
        if (profile) {
            updateRecent();
            routeTimers.push(setInterval(updateRecent, 5000));
        }
    }
}

function navigate(path) {
    if (!embedded) return location.assign(path);
    const target = internalPath(path);
    if (location.pathname + location.search + location.hash !== target) {
        history.pushState(null, '', target);
        window.scrollTo(0, 0);
        applyRoute();
    }
}

async function initialize() {
    document.documentElement.dataset.boardFallback = '';
    board(byId('preview-board'), startFen, false);
    lobbyViews();
    setupSettings();
    for (const button of byId('home').querySelectorAll('[data-pace]')) {
        button.addEventListener('click', () => {
            choosePace(button.dataset.pace);
            if (profile) byId(button.dataset.pace === 'custom' ? 'challenge-minutes' : 'rival-uid').focus();
            else if (!embedded) byId('login').focus();
        });
    }
    if (embedded) {
        window.addEventListener('popstate', applyRoute);
        document.addEventListener('click', event => {
            const link = event.target.closest('a[href]');
            if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
                event.altKey || event.shiftKey || link.target || link.hasAttribute('download')) return;
            const url = new URL(link.href);
            if (url.origin !== location.origin || !(url.pathname === '/' || statusPath.test(url.pathname) ||
                gamePath.test(url.pathname) || playerPath.test(url.pathname) || settingsPath.test(url.pathname))) return;
            event.preventDefault();
            navigate(url.pathname + url.hash);
        });
    }
    byId('lookup').addEventListener('submit', event => {
        event.preventDefault();
        navigate('/games/' + byId('game-id').value);
    });
    document.querySelectorAll('[data-action]').forEach(button => button.addEventListener('click', () => act(button.dataset.action)));
    for (const button of document.querySelectorAll('[data-review]')) button.addEventListener('click', () => {
        if (!game) return;
        const max = game.history.length;
        const current = reviewPly ?? max;
        const targets = { first: 0, previous: Math.max(0, current - 1), next: Math.min(max, current + 1), latest: max };
        review(targets[button.dataset.review]);
    });
    byId('move-form').addEventListener('submit', event => {
        event.preventDefault();
        act('move', byId('move').value);
    });
    void loadChessground();
    import('/sounds.js?v=1').then(({ createSounds }) => {
        sounds = createSounds({ api, getToken: () => auth, isSignedIn: () => !!profile, embedded });
        if (settingsPath.test(location.pathname)) sounds.activatePanel();
    }).catch(() => {
        byId('sound-feedback').hidden = false;
        byId('sound-feedback').textContent = 'Could not load sound settings. Reload and try again.';
    });
    applyRoute();
    if (embedded) {
        byId('login').hidden = byId('top-login').hidden = true;
        byId('activity-login').hidden = false;
    }
    try {
        profile = embedded ? await activityProfile() : await api('/api/me');
        byId('login').hidden = byId('top-login').hidden = byId('activity-login').hidden = true;
        byId('profile').textContent = profile.name + ' · UID ' + profile.uid;
        byId('profile').href = internalPath('/players/' + profile.uid);
        byId('profile').hidden = byId('settings-link').hidden = false;
        allowChallenges();
        enableSocial();
        try {
            const settings = await api('/api/me/settings');
            applyAccount(settings);
            fillSettings(settings);
        } catch (error) {
            accountError = error.message;
        }
        authFinished = true;
        if (game) showGame(game);
        applyRoute();
    } catch (error) {
        authFinished = true;
        if (settingsPath.test(location.pathname)) showSettings();
        if (embedded) {
            byId('activity-login').textContent = 'Could not connect to Discord. Close the Activity and try again.';
            byId('game-error').textContent = error.message;
            if (!game) getGame();
        }
    }
}

initialize();
