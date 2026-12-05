import { variants, variantName } from '/variants.mjs?v=3';
import { createDuckPlacement } from '/duck-board.js?v=1';

const byId = id => document.getElementById(id);
const renderDuckPlacement = createDuckPlacement(byId('game-board-view'), byId('duck-tray'), placeDuck);
const files = 'abcdefgh';
const symbols = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const pieces = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const gamePath = /^\/(?:games|partidas)\/([1-9]\d*)\/?$/;
const statusPath = /^\/status\/?$/;
const playerPath = /^\/(?:players\/([1-9]\d*)|(@[a-z0-9_]{3,24}))\/?$/i;
const profileRoute = () => playerPath.exec(location.pathname)?.slice(1).find(Boolean);
const playerLink = ({ username, uid }) => username ? '/@' + username : '/players/' + uid;
const settingsPath = /^\/settings\/?$/;
const friendsPath = /^\/friends\/?$/;
const puzzlePath = /^\/puzzles\/?$/;
const tvPath = /^\/tv\/?$/;
const leaderboardPath = /^\/leaderboard\/?$/;
const positionReviewPath = /^\/review\/?$/;
const invitationPath = /^\/challenge\/([a-f0-9]{32})\/?$/;
const fourPlayerPath = /^\/four-player(?:\/([a-f0-9]{32}))?\/?$/;
const activityParams = new URLSearchParams(location.search);
const embedded = window.parent !== window && activityParams.has('frame_id');
const activitySessionKey = 'chess-activity:' + (activityParams.get('instance_id') || activityParams.get('frame_id'));
const internalPath = path => {
    const [pathname, fragment] = path.split('#');
    return pathname + (embedded ? location.search : '') + (fragment ? '#' + fragment : '');
};
const titleCase = word => word[0].toUpperCase() + word.slice(1);
const controlLabel = control => control.untimed ? 'No clock' : titleCase(control.category) + ' · ' +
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
let boardFlipped = false;
let stagedMove;
let duckMove;
let renderedHistory = 0;
let gameId;
let invitationCode;
let invitationBusy = false;
let invitationVersion = 0;
let routeVersion = 0;
let routeTimers = [];
let showLobbyFragment;
let account;
let accountError;
let authFinished = false;
let sounds;
let playModes;
let tv;
let positionReview;
let fourPlayer;
let premove;
let noticeBusy = false;
let challengeConfigured = false;
let playAction;
let profileRatings;
const playActions = { open: 'new-open-game', friend: 'new-friend-game', engine: 'new-engine-game' };

async function api(path, body) {
    const headers = {};
    if (auth) headers.Authorization = 'Bearer ' + auth;
    if (body) headers['Content-Type'] = 'application/json';
    for (let attempt = 0; attempt < 3; attempt++) {
        let response;
        try {
            response = await fetch(path, {
                method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
                signal: AbortSignal.timeout(8000),
            });
        } catch (error) {
            if (body || attempt === 2) throw new Error('Could not reach the service. Please try again.');
        }
        if (response) {
            const isJson = (response.headers.get('content-type') || '').includes('application/json');
            if (isJson) {
                const data = await response.json().catch(() => null);
                if (data !== null && response.ok) return data;
                if (data !== null && (body || response.status < 500)) throw new Error(data.error || 'Could not reach the service.');
            }
            if (body || (response.status < 500 && isJson)) throw new Error('Could not reach the service. Please try again.');
        }
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 700 * (attempt + 1)));
    }
    throw new Error('The service is temporarily unavailable. Please try again.');
}

function entries(fen) {
    return fen.split(/[ \[]/, 1)[0].replaceAll('~', '').split('/').flatMap((rank, row) => {
        const cells = [...rank].flatMap(piece => /[1-8]/.test(piece) ? Array(Number(piece)).fill('') : [piece]);
        return cells.map((piece, column) => ({ piece, row, column, square: files[column] + (8 - row) }));
    });
}

function board(node, fen, live, options = {}) {
    const squares = entries(fen);
    const ownColor = (options.color ? options.color === 'black' : profile?.uid === game?.black.uid) ? 'b' : 'w';
    if (live && (ownColor === 'b') !== !!options.flipped) squares.reverse();
    node.replaceChildren(...squares.map(({ piece, row, column, square }, index) => {
        const element = document.createElement(live ? 'button' : 'span');
        const white = piece && piece === piece.toUpperCase();
        const type = piece.toLowerCase();
        element.className = 'square' + ((row + column) % 2 ? ' dark' : '') + (white ? ' is-white' : '');
        const hasDuck = options.duck === square;
        if (hasDuck) element.textContent = '🦆';
        else if (piece) element.textContent = symbols[type];
        if (live) {
            element.type = 'button';
            element.dataset.square = square;
            element.setAttribute('aria-pressed', String((options.select ? options.selected : selection) === square));
            element.setAttribute('aria-label', square + (hasDuck ? ' · duck' :
                piece ? ' · ' + pieces[type] + (white ? ' white' : ' black') : ' · empty'));
            element.addEventListener('click', () => (options.select || selectSquare)(square, piece, ownColor));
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
    const pre = canPremove();
    if ((!canMove() && !pre) || sending) return;
    if (duckMove) {
        placeDuck(square);
        return;
    }
    const color = piece === piece.toUpperCase() ? 'w' : 'b';
    if (selection === square) selection = null;
    else if (piece && color === ownColor) selection = square;
    else if (selection) {
        if (pre) queuePremove(selection, square, 'green');
        else moveOnBoard(selection, square);
        selection = null;
    }
    const destinations = selection && account?.preferences.legalMoves !== false ?
        boardLibrary?.boardSettings(game.fen, true, game.variant, game.duck).movable.dests.get(selection) : null;
    for (const button of byId('board').children) {
        button.setAttribute('aria-pressed', String(button.dataset.square === selection));
        button.toggleAttribute('data-legal', !!destinations?.includes(button.dataset.square));
    }
}

function promotionMove(fen, from, to) {
    const piece = entries(fen).find(entry => entry.square === from)?.piece;
    return (to[1] === '1' || to[1] === '8') && piece?.toLowerCase() === 'p';
}

function moveOnBoard(from, to) {
    if (!canMove() || sending) return;
    clearStagedMove();
    if (promotionMove(game.fen, from, to)) {
        const forcedRole = variants[game.variant]?.promotion;
        if (forcedRole) {
            void act('move', from + to + forcedRole);
            return;
        }
        lichessBoard?.set({ fen: game.fen });
        byId('promotion-control').hidden = false;
        const picker = byId('promotion');
        const updateMove = () => { byId('move').value = from + to + picker.value; };
        picker.onchange = updateMove;
        updateMove();
        picker.focus({ preventScroll: true });
    } else if (game.variant === 'duck') {
        stageDuckMove(from + to);
    } else if (account?.preferences.moveConfirmation === 'always' ||
        (account?.preferences.moveConfirmation === 'daily' && game.control?.days)) {
        lichessBoard?.set({ fen: game.fen, lastMove: game.lastMove || [] });
        stagedMove = { notation: from + to, fen: game.fen };
        byId('confirm-move-text').textContent = 'Move from ' + from + ' to ' + to + '?';
        byId('confirm-board-move').hidden = false;
        byId('play-staged-move').focus();
    } else {
        act('move', from + to);
    }
}

function placeDuck(square) {
    if (!sending && canMove() && duckMove?.placements.includes(square)) {
        void act('move', duckMove.notation + '@' + square);
    }
}

function stageDuckMove(notation) {
    if (!canMove() || sending) return;
    const errorNode = byId('game-error');
    errorNode.textContent = '';
    if (!boardLibrary) {
        errorNode.textContent = 'Enter a complete turn, for example e2e4@d5.';
        return;
    }
    try {
        const preview = boardLibrary.previewDuckMove(game.fen, game.duck, notation);
        if (!preview.placements.length) {
            void act('move', notation);
            return;
        }
        duckMove = { notation, id: game.id, fen: game.fen, duck: game.duck, preview: preview.fen, placements: preview.placements };
        const picker = byId('duck-square');
        picker.replaceChildren(new Option('Select a square', ''), ...preview.placements.map(square => new Option(square, square)));
        showGame(game);
        picker.focus();
    } catch (error) {
        errorNode.textContent = error.message;
        lichessBoard?.set({ fen: game.fen, lastMove: game.lastMove || [] });
    }
}

function clearStagedMove() {
    stagedMove = undefined;
    byId('confirm-board-move').hidden = true;
}

function boardOrientation() {
    const ownBlack = profile?.uid === game?.black.uid;
    return ownBlack !== boardFlipped ? 'black' : 'white';
}

function canPremove() {
    return authFinished && game?.status === 'active' && game.variant !== 'duck' && !sending && reviewPly === null && profile &&
        [game.white.uid, game.black.uid].includes(profile.uid) && !canMove() && account?.preferences.premoves !== false;
}

function queuePremove(from, to, type) {
    if (!canPremove()) return;
    const promote = promotionMove(game.fen, from, to) ? byId('promotion').value : '';
    premove = { type, id: game.id, after: game.history.length + 1, move: from + to + promote };
    byId('premove-cancel').hidden = false;
}

function clearPremove() {
    premove = undefined;
    byId('premove-cancel').hidden = true;
    lichessBoard?.cancelPremove();
}

function firePremove() {
    if (!premove || !game) return;
    if (premove.id !== game.id || game.status !== 'active' || game.history.length > premove.after) {
        clearPremove();
        return;
    }
    if (!canMove() || sending || game.history.length !== premove.after) return;
    const move = premove.move;
    const version = routeVersion;
    clearPremove();
    queueMicrotask(() => { if (version === routeVersion && canMove()) void act('move', move); });
}

function renderLichessBoard(position) {
    if (!boardLibrary) return;
    const config = {
        fen: position.fen,
        lastMove: position.lastMove || [],
        orientation: boardOrientation(),
        ...boardLibrary.boardSettings(position.fen, canMove() && !sending && !duckMove, game.variant, position.duck),
        premovable: {
            enabled: !!canPremove(),
            events: {
                set: (from, to) => queuePremove(from, to, 'lichess'),
                unset: () => {
                    if (premove?.type === 'lichess') {
                        premove = undefined;
                        byId('premove-cancel').hidden = true;
                    }
                },
            },
        },
        drawable: boardLibrary.duckDrawable(position.duck),
        animation: { enabled: account?.preferences.animation !== false },
    };
    if (canPremove()) config.movable.color = profile.uid === game.white.uid ? 'white' : 'black';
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
        boardLibrary = await import('/generated/board.js?v=9');
        delete root.dataset.boardFallback;
        boardLibrary.Chessground(byId('preview-lichess'), { fen: startFen, viewOnly: true, drawable: { enabled: false } });
        if (game) showGame(game);
        playModes?.onBoardReady();
        fourPlayer?.onBoardReady();
        tv?.onBoardReady();
        positionReview?.open();
    } catch {
        boardLibrary = null;
        root.dataset.boardFallback = '';
    }
}

function canMove() {
    if (!authFinished || !game || !profile || game.status !== 'active' || reviewPly !== null) return false;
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
    const opening = byId('opening-clock');
    opening.hidden = !game.openingDeadline || game.status !== 'active';
    if (!opening.hidden) {
        const left = game.openingDeadline - game.serverTime - (performance.now() - fetchedAt);
        opening.textContent = (game.turn === 'w' ? 'White' : 'Black') + ' first move · ' + clock(left, game.control?.days);
    }
    for (const [side, letter] of [['white', 'w'], ['black', 'b']]) {
        const running = game.status === 'active' && !game.openingDeadline && game.turn === letter;
        const left = game[side + 'Ms'] - (running ? performance.now() - fetchedAt : 0);
        const player = byId(side);
        const display = player.querySelector('.player-clock');
        display.hidden = !!game.control?.untimed;
        player.dataset.turn = running;
        if (display.hidden) continue;
        const text = clock(left, game.control?.days);
        if (display.textContent !== text) display.textContent = text;
    }
}

function showGame(data) {
    if (game !== data) fetchedAt = performance.now();
    if (game?.id === data.id && sounds) {
        if (data.result && !game.result) {
            const color = profile?.uid === data.white.uid ? 'white' : profile?.uid === data.black.uid ? 'black' : null;
            const winner = data.result === '1-0' ? 'white' : 'black';
            sounds.play('end', data.result === '1/2-1/2' ? 'draw' : color ? (winner === color ? 'win' : 'loss') : undefined);
        }
        else if (data.history.length > game.history.length) {
            const move = data.history.at(-1);
            sounds.play(/[+#]$/.test(move) ? 'check' : move.includes('x') ? 'capture' : 'move');
        }
    }
    game = data;
    if (duckMove && (!canMove() || duckMove.id !== data.id ||
        duckMove.fen !== data.fen || duckMove.duck !== data.duck)) duckMove = undefined;
    const nextKey = [data.fen, data.duck, duckMove?.notation, profile?.uid, authFinished, data.status,
        sending, reviewPly, boardFlipped, !!boardLibrary].join('|');
    if (stagedMove && (!canMove() || stagedMove.fen !== data.fen || sending)) clearStagedMove();
    byId('game-loading').hidden = true;
    byId('game-board-view').hidden = byId('game-panel').hidden = false;
    if (boardKey !== nextKey) {
        selection = null;
        try {
            const position = duckMove ? { ...data, fen: duckMove.preview, duck: sending ? data.duck : null } :
                reviewPly === null ? data : boardLibrary.reviewPosition(data.history, reviewPly, data.variant, data.startFen);
            board(byId('board'), position.fen, true, { flipped: boardFlipped, duck: position.duck });
            renderLichessBoard(position);
        } catch {
            boardLibrary = null;
            reviewPly = null;
            document.documentElement.dataset.boardFallback = '';
            board(byId('board'), data.fen, true, { flipped: boardFlipped, duck: data.duck });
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
    byId('flip-board').hidden = false;
    byId('game-panel').dataset.orientation = boardOrientation();
    const control = byId('game-control');
    control.hidden = !data.control;
    if (data.control) control.textContent = (data.variant && data.variant !== 'standard' ? variantName(data.variant) + ' · ' : '') +
        controlLabel(data.control) + ' · ' + (data.rated ? 'Rated' : 'Casual');
    const kingPromotion = byId('promotion').querySelector('[value=k]');
    kingPromotion.hidden = kingPromotion.disabled = data.variant !== 'giveaway';
    if (kingPromotion.disabled && byId('promotion').value === 'k') byId('promotion').value = 'q';
    showVariantControls(data);
    for (const side of ['white', 'black']) {
        showPlayerName(byId(side).querySelector('.player-name'), data[side]);
        const rating = data.ratings?.[side];
        const delta = rating ? rating.after - rating.before : 0;
        byId(side).querySelector('.player-rating').textContent = !data.control || data.control.untimed || data[side].elo === undefined ?
            '' : rating ? rating.before + ' → ' + rating.after + ' (' + (delta >= 0 ? '+' : '') + delta + ')' : data[side].elo;
    }
    const rivalOffer = data.drawOffer && profile && data.drawOffer !== profile.uid;
    const active = data.status === 'active';
    const canAbort = data.openingDeadline || data.control?.untimed && data.history.length < 2;
    const pending = data.status === 'pending';
    const participant = profile && [data.white.uid, data.black.uid].includes(profile.uid);
    const challenger = profile?.uid === data.challengerUid;
    const displayPly = reviewPly === 0 ? 'Starting position' : 'Reviewing move ' + Math.ceil(reviewPly / 2);
    const message = reviewPly !== null ? displayPly : data.result ? data.result + ' · ' + data.reason :
        pending ? 'Challenge pending.' : active ?
            (duckMove ? 'Place the duck to finish your turn.' : canMove() ? 'Your turn.' :
                'To move: ' + (data.turn === 'w' ? data.white.name : data.black.name) + '.') :
            data.reason === 'opening timeout' ? 'Game aborted because an opening move was not played.' :
                data.reason === 'opening abort' ? 'Game aborted during the opening.' :
                    data.reason === 'challenge expired' ? 'Challenge expired before it was accepted.' : 'Challenge canceled.';
    if (byId('game-state').textContent !== message) byId('game-state').textContent = message;
    for (const button of document.querySelectorAll('[data-action]')) {
        const action = button.dataset.action;
        button.hidden = !participant || !(pending ? (action === 'cancel' ? challenger :
            ['accept', 'decline'].includes(action) && !challenger) :
            (active && (action === 'draw' || action === 'resign' && !canAbort ||
                action === 'abort' && canAbort || action === 'claim' && data.claim && canMove() ||
                action === 'reject_draw' && rivalOffer)) ||
            (action === 'rematch' && data.status === 'finished' && data.control && !data.engine));
        button.disabled = sending;
        if (action === 'draw') button.textContent = rivalOffer ? 'Accept draw' :
            data.drawOffer ? 'Draw offered' : 'Offer a draw';
    }
    byId('duck-place').hidden = !duckMove || sending;
    renderDuckPlacement(sending ? undefined : duckMove, boardOrientation());
    byId('move-form').hidden = !canMove() || !!duckMove;
    byId('move').placeholder = data.variant === 'duck' ? 'Nf3 or e2e4@d5' : 'Nf3 or g1f3';
    byId('move-form').querySelector('button').disabled = sending;
    const download = byId('download');
    if (data.result && !pgnUrl) {
        pgnUrl = URL.createObjectURL(new Blob([data.pgn], { type: 'application/x-chess-pgn' }));
        download.href = pgnUrl;
        download.download = 'game-' + data.id + '.pgn';
    }
    download.hidden = !data.result;
    byId('fair-play-report').hidden = !participant || data.engine || !['active', 'finished'].includes(data.status);
    updateClocks();
    playModes?.onGame(data, participant);
    firePremove();
}

function setDropOptions(select, options) {
    const value = select.value;
    if (JSON.stringify([...select.options].map(item => [item.value, item.text])) === JSON.stringify(options)) return;
    select.replaceChildren(...options.map(([key, label]) => new Option(label, key)));
    if (options.some(([key]) => key === value)) select.value = value;
}

function updateDropSquares() {
    const role = byId('game-drop-role').value;
    const squares = (game?.dropSquares || []).filter(square => role !== 'P' || !/[18]$/.test(square));
    setDropOptions(byId('game-drop-square'), squares.map(square => [square, square]));
    byId('game-drop').querySelector('button').disabled = !squares.length || sending;
}

function showVariantControls(data) {
    const form = byId('game-drop');
    const side = data.turn === 'w' ? 'white' : 'black';
    const pocket = data.pockets?.[side];
    const ready = !!pocket && canMove() && data.dropSquares.length > 0;
    form.hidden = !ready;
    if (ready) {
        const roles = Object.entries(pieces).filter(([key, role]) => key !== 'k' && pocket[role] &&
            (key !== 'p' || data.dropSquares.some(square => !/[18]$/.test(square))));
        setDropOptions(byId('game-drop-role'), roles.map(([key, role]) => [key.toUpperCase(), titleCase(role) + ' (' + pocket[role] + ')']));
        form.hidden = !roles.length;
        updateDropSquares();
    }
    const details = byId('game-variant-state');
    details.hidden = !data.remainingChecks;
    if (data.remainingChecks) {
        details.textContent = 'Checks remaining · White ' + data.remainingChecks.white + ' · Black ' + data.remainingChecks.black;
    }
}

function showPlayerName(container, player) {
    const link = container.firstElementChild;
    if (!player.profileVisible) {
        if (link || container.textContent !== player.name) container.textContent = player.name;
        return;
    }
    const href = internalPath('/players/' + player.uid);
    if (link?.getAttribute('href') === href && link.textContent === player.name) return;
    const profileLink = document.createElement('a');
    profileLink.href = href;
    profileLink.textContent = player.name;
    container.replaceChildren(profileLink);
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
    byId('analysis-result').textContent = '';
    if (ply !== game.history.length) clearPremove();
    reviewPly = ply === game.history.length ? null : ply;
    showGame(game);
    byId('moves').querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
}

function showSuggestion(move, ply) {
    if (!game || (reviewPly ?? game.history.length) !== ply) return;
    const position = reviewPly === null ? game : boardLibrary.reviewPosition(game.history, reviewPly, game.variant, game.startFen);
    const shapes = boardLibrary.duckDrawable(position.duck).autoShapes;
    const coordinates = /^([a-h][1-8])([a-h][1-8])/.exec(move || '');
    const drop = /^[pnbrq]@([a-h][1-8])$/i.exec(move || '');
    const squares = coordinates ? [coordinates[1], coordinates[2]] : drop ? [drop[1]] : [];
    if (squares.length) shapes.push({ orig: squares[0], ...(squares[1] && { dest: squares[1] }), brush: 'blue' });
    lichessBoard?.setAutoShapes(shapes);
    for (const square of byId('board').children) {
        square.toggleAttribute('data-suggestion', squares.includes(square.dataset.square));
    }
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
        if (operation === 'rematch') {
            navigate('/games/' + data.id);
            return;
        }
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

let leaderboardRequest = 0;

async function showLeaderboard() {
    const request = ++leaderboardRequest;
    const message = byId('leaderboard-status');
    const table = byId('leaderboard-table');
    table.hidden = true;
    message.textContent = 'Loading ratings…';
    try {
        const mode = byId('leaderboard-mode').value;
        const variant = byId('leaderboard-variant').value;
        const players = await api('/api/leaderboard?mode=' + encodeURIComponent(mode) + '&variant=' + encodeURIComponent(variant));
        if (request !== leaderboardRequest || !leaderboardPath.test(location.pathname)) return;
        const rows = players.map(player => {
            const row = document.createElement('tr');
            const rank = row.insertCell();
            rank.textContent = player.rank;
            const link = document.createElement('a');
            link.href = internalPath('/players/' + player.uid);
            link.textContent = player.name;
            row.insertCell().append(link);
            row.insertCell().textContent = player.elo;
            row.insertCell().textContent = player.played;
            return row;
        });
        byId('leaderboard-players').replaceChildren(...rows);
        table.hidden = !rows.length;
        message.textContent = rows.length ? '' : 'No public players have completed a rated game in this category yet.';
    } catch (error) {
        if (request === leaderboardRequest && leaderboardPath.test(location.pathname)) message.textContent = error.message;
    }
}

async function checkNotices() {
    if (noticeBusy || document.hidden) return;
    noticeBusy = true;
    try {
        const [notification] = await api('/api/me/game-notifications');
        if (!notification) {
            const [room] = await api('/api/me/four-player-notifications');
            if (!room) return;
            const labels = { teams: 'Teams', ffa: 'Free-for-All', bughouse: 'Bughouse', chaturaji: 'Chaturaji' };
            byId('game-notice-text').textContent = (labels[room.mode] || 'Four-player') + ' game started.';
            byId('game-notice-link').href = internalPath('/four-player/' + room.code);
            byId('game-notice').hidden = false;
            await api('/api/me/four-player-notifications/' + room.code, { read: true });
            return;
        }
        byId('game-notice-text').textContent = 'Game #' + notification.game + ' started. You play ' +
            titleCase(notification.color) + ' against ' + notification.opponent + '.';
        byId('game-notice-link').href = internalPath('/games/' + notification.game);
        byId('game-notice').hidden = false;
        await api('/api/me/game-notifications/' + notification.game, { read: true });
    } catch {
        // The next poll will read pending messages.
    } finally {
        noticeBusy = false;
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
    const daily = value === 'custom-daily';
    byId('custom-daily-clock').hidden = byId('challenge-days').disabled = !daily;
    const rated = byId('challenge-rated');
    rated.disabled = value === 'untimed';
    if (rated.disabled) rated.value = 'casual';
    byId('challenge-color-field').hidden = rated.value === 'rated';
}

function selectPlayAction(action, focus = true) {
    playAction = action;
    const open = action === 'open';
    const challenge = open || action === 'friend';
    for (const [mode, button] of Object.entries(playActions)) {
        byId(button).setAttribute('aria-expanded', String(mode === action));
    }
    byId('challenge-panel').hidden = !challenge;
    byId('engine-panel').hidden = action !== 'engine';
    byId('challenge-heading').textContent = open ? 'Create a game' : 'Challenge a friend';
    byId('challenge-rival').hidden = byId('rival-uid').disabled = open;
    byId('challenge-link-help').hidden = !open;
    byId('challenge-submit').textContent = open ? 'Create game' : 'Send challenge';
    if (focus && action) byId(open ? 'challenge-variant' : action === 'friend' ? 'rival-uid' : 'engine-variant').focus();
}

function prepareChallenge(uid) {
    selectPlayAction('friend', false);
    byId('rival-uid').value = uid;
    byId('challenge-pace').focus();
}

function allowChallenges() {
    byId('sign-in-panel').hidden = true;
    byId('challenge-variant').addEventListener('change', event => {
        const rules = byId('variant-rules');
        rules.textContent = variants[event.target.value].description;
        rules.hidden = !rules.textContent;
        choosePace(byId('challenge-pace').value);
    });
    byId('challenge-pace').addEventListener('change', event => {
        challengeConfigured = true;
        choosePace(event.target.value);
    });
    byId('challenge-rated').addEventListener('change', () => {
        challengeConfigured = true;
        byId('challenge-color-field').hidden = byId('challenge-rated').value === 'rated';
    });
    choosePace(byId('challenge-pace').value);
    byId('challenge').addEventListener('submit', async event => {
        event.preventDefault();
        const button = event.currentTarget.querySelector('button');
        button.disabled = true;
        byId('challenge-error').textContent = '';
        const pace = byId('challenge-pace').value;
        const request = {
            rated: byId('challenge-rated').value === 'rated',
            variant: byId('challenge-variant').value,
            color: byId('challenge-color').value,
            requestId: crypto.randomUUID(),
        };
        const open = playAction === 'open';
        const target = open ? '/api/open-challenges' : '/api/games';
        if (open) request.listed = byId('challenge-visibility').value === 'public';
        else request.opponent = byId('rival-uid').value;
        if (pace === 'custom') Object.assign(request, {
            minutes: byId('challenge-minutes').valueAsNumber, increment: byId('challenge-increment').valueAsNumber,
        });
        else if (pace === 'custom-daily') request.days = byId('challenge-days').valueAsNumber;
        else if (pace === 'untimed') request.untimed = true;
        else request.preset = pace;
        try {
            let created;
            try {
                created = await api(target, request);
            } catch (error) {
                if (!['TimeoutError', 'TypeError'].includes(error.name)) throw error;
                created = await api(target, request);
            }
            navigate(created.code ? '/challenge/' + created.code : '/games/' + created.id);
        } catch (error) {
            byId('challenge-error').textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });
}

function showInvitation(challenge) {
    const open = challenge.status === 'open';
    byId('open-invitation-details').textContent = challenge.creator + ' · ' +
        (challenge.variant !== 'standard' ? variantName(challenge.variant) + ' · ' : '') + controlLabel(challenge.control) +
        ' · ' + (challenge.rated ? 'Rated' : 'Casual');
    byId('open-invitation-status').textContent = open ?
        'Expires ' + new Date(challenge.expiresAt).toLocaleString() + '.' :
        { accepted: 'The game has started.', cancelled: 'This challenge was canceled.', expired: 'This challenge has expired.' }[challenge.status];
    byId('share-invitation').hidden = !open || !challenge.mine;
    if (challenge.shareUrl) byId('invitation-link').value = challenge.shareUrl;
    byId('invitation-sign-in').hidden = !open || !!profile || embedded;
    byId('invitation-sign-in').href = '/auth/login?next=' + encodeURIComponent('/challenge/' + challenge.code);
    byId('join-invitation').hidden = !open || !profile || challenge.mine;
    byId('cancel-invitation').hidden = !open || !challenge.mine;
    byId('invitation-game').hidden = !challenge.game;
    if (challenge.game) byId('invitation-game').href = internalPath('/games/' + challenge.game);
}

async function loadInvitation() {
    const code = invitationCode;
    const version = invitationVersion;
    if (!code || invitationBusy) return;
    try {
        const data = await api('/api/open-challenges/' + code);
        if (code === invitationCode && version === invitationVersion && !invitationBusy) showInvitation(data);
    } catch (error) {
        if (code === invitationCode && version === invitationVersion) byId('open-invitation-status').textContent = error.message;
    }
}

async function actOnInvitation(operation) {
    const code = invitationCode;
    if (!code || invitationBusy) return;
    invitationBusy = true;
    invitationVersion++;
    try {
        const data = await api('/api/open-challenges/' + code, { operation });
        if (code !== invitationCode) return;
        if (data.game && operation === 'accept') navigate('/games/' + data.game);
        else showInvitation(data);
    } catch (error) {
        if (code === invitationCode) byId('open-invitation-status').textContent = error.message;
    } finally {
        invitationBusy = false;
    }
}

let friendsSignature;
let friendsSearch = '';
let friendsSearchTimer;
let friendsSearchVersion = 0;
let socialBusy = false;
const relationshipLabels = { friend: 'Friend', outgoing: 'Request sent', incoming: 'Incoming request' };
const friendshipActions = {
    friend: [['Remove friend', 'remove']],
    incoming: [['Accept', 'accept'], ['Decline', 'remove']],
    outgoing: [['Cancel request', 'remove']],
};

function peopleList(container, people, emptyText) {
    const rows = people.map(person => {
        const row = document.createElement('li');
        const identity = document.createElement('div');
        identity.className = 'person-identity';
        const name = document.createElement('a');
        const info = document.createElement('small');
        name.textContent = person.name;
        name.href = internalPath(playerLink(person));
        info.textContent = (person.username ? '@' + person.username + ' · ' : '') +
            'UID ' + person.uid + (person.relationship ? ' · ' + relationshipLabels[person.relationship] : '');
        identity.append(name, info);
        const actions = document.createElement('div');
        actions.className = 'person-actions';
        const options = friendshipActions[person.relationship] || (person.canRequest === false ? [] : [['Add friend', 'request']]);
        const canChallenge = person.relationship === 'friend' && person.canChallenge !== false;
        for (const [label, operation] of canChallenge ? [['Challenge', 'challenge'], ...options] : options) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.setAttribute('aria-label', label + ' · ' + person.name);
            button.addEventListener('click', () => {
                if (operation === 'challenge') {
                    navigate('/#challenge-' + person.uid);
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
    const incoming = results.filter(person => person.relationship === 'incoming');
    peopleList(byId('friends'), results.filter(person => person.relationship === 'friend'), 'Your friends list is empty.');
    peopleList(byId('incoming-friends'), incoming, 'No incoming requests.');
    peopleList(byId('outgoing-friends'), results.filter(person => person.relationship === 'outgoing'), 'No sent requests.');
}

function showFriendCount(incoming) {
    const badge = byId('friends-badge');
    badge.hidden = incoming === 0;
    badge.textContent = incoming ? String(incoming) : '';
    if (incoming) badge.setAttribute('aria-label', incoming + (incoming === 1 ? ' incoming request' : ' incoming requests'));
}

async function updateFriendCount() {
    const { incoming } = await api('/api/friends/pending');
    showFriendCount(incoming);
}

async function searchFriends(query) {
    const version = ++friendsSearchVersion;
    friendsSearch = query;
    const status = byId('friends-search-status');
    status.textContent = 'Searching…';
    try {
        const results = await api('/api/players?q=' + encodeURIComponent(query));
        if (version !== friendsSearchVersion) return;
        status.textContent = results.length === 1 ? '1 result' : results.length + ' results';
        byId('search-results').hidden = false;
        peopleList(byId('found-players'), results, 'No players match that name, @username or UID.');
    } catch (error) {
        if (version === friendsSearchVersion) {
            byId('search-results').hidden = true;
            status.textContent = error.message;
        }
    }
}

async function editFriendship(uid, operation, button) {
    if (socialBusy) return;
    socialBusy = true;
    button.disabled = true;
    byId('friends-error').textContent = '';
    try {
        await api('/api/friends/' + uid, { operation });
        await Promise.all([updateFriends(), updateFriendCount()]);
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
        if (rating.played < 20) value.textContent += '?';
        value.title = rating.played + ' rated games' + (rating.played < 20 ? ' · Provisional rating' : '');
        row.append(category, value);
        return row;
    }));
}

async function updateRatings() {
    const variant = byId('queue-variant').value;
    try {
        const scores = variant === 'chaturaji' ? (await api('/api/players/' + profile.uid)).fourPlayerRatings :
            await api('/api/me/ratings?variant=' + encodeURIComponent(variant));
        const displayed = variant === 'chaturaji' ? ['3+2', '5+2', '10+5'].map(control => {
            const score = scores.find(item => item.control === 'chaturaji:' + control);
            return { category: control, elo: score?.elo ?? 1500, played: score?.played ?? 0 };
        }) : scores;
        if (variant === byId('queue-variant').value) showRatings(byId('ratings'), displayed);
    } catch (error) {
        byId('ratings-error').textContent = error.message;
    }
}

function showProfileRatings() {
    if (!profileRatings) return;
    const variant = byId('profile-rating-variant').value;
    if (variant.startsWith('four:')) {
        const mode = variant.slice(5);
        const ratings = ['3+2', '5+2', '10+5'].map(control => {
            const key = mode === 'teams' ? control : mode + ':' + control;
            const rating = profileRatings.fourPlayerRatings?.find(item => item.control === key);
            return { category: control, elo: rating?.elo ?? 1500, played: rating?.played ?? 0 };
        });
        showRatings(byId('profile-ratings'), ratings);
        return;
    }
    const ratings = variant === 'standard' ? profileRatings.ratings : profileRatings.ratings.map(({ category }) =>
        profileRatings.variantRatings?.find(item => item.variant === variant && item.category === category) || { category, elo: 1500, played: 0 });
    showRatings(byId('profile-ratings'), ratings);
}

function applyAccount(data) {
    account = data;
    const { preferences } = data;
    document.documentElement.dataset.coordinates = preferences.coordinates ? 'on' : 'off';
    window.dispatchEvent(new CustomEvent('chess:display', { detail: preferences }));
    if (!challengeConfigured) {
        byId('challenge-rated').value = preferences.rated ? 'rated' : 'casual';
        choosePace(preferences.pace);
    }
    if (game) {
        boardKey = '';
        showGame(game);
    }
}

function showSettings() {
    const note = byId('settings-message');
    const form = byId('settings-form');
    form.hidden = !account;
    byId('username-form').hidden = !profile;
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
        if (!control) continue;
        if (control.type === 'checkbox') control.checked = value;
        else control.value = value;
    }
}

function setupSettings() {
    const form = byId('settings-form');
    byId('settings-pace').replaceChildren(...Array.from(byId('challenge-pace').options)
        .filter(option => !['custom', 'custom-daily', 'untimed'].includes(option.value)).map(option => option.cloneNode(true)));
    byId('username-form').addEventListener('submit', async event => {
        event.preventDefault();
        const button = event.currentTarget.querySelector('button');
        const input = byId('settings-username');
        const feedback = byId('username-feedback');
        button.disabled = true;
        try {
            const data = await api('/api/me/username', { username: input.value });
            profile.username = input.value = data.username;
            updateIdentity();
            feedback.textContent = 'Username saved.';
        } catch (error) {
            feedback.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!account) return;
        const button = form.querySelector('button[type=submit]');
        const message = byId('settings-feedback');
        const values = new FormData(form);
        const preferences = {};
        for (const [key, value] of Object.entries(account.preferences)) {
            if (!form.elements.namedItem(key)) continue;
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

function showProfileFriendship(identifier, uid, friendship) {
    const container = byId('profile-friendship');
    const feedback = byId('profile-friendship-error');
    const choices = friendshipActions[friendship?.relationship] ?? (friendship?.canRequest ? [['Add friend', 'request']] : []);
    if (!choices.length) return;
    const label = document.createElement('span');
    label.textContent = relationshipLabels[friendship.relationship] ?? '';
    container.replaceChildren(label, ...choices.map(([title, operation]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = title;
        button.addEventListener('click', async () => {
            if (socialBusy) return;
            socialBusy = button.disabled = true;
            feedback.textContent = '';
            try {
                await api('/api/friends/' + uid, { operation });
                if (profileRoute() === identifier) await displayProfile(identifier);
                await updateFriends().catch(() => {});
                if (friendsSearch) await searchFriends(friendsSearch).catch(() => {});
            } catch (error) {
                if (profileRoute() === identifier) feedback.textContent = error.message;
            } finally {
                socialBusy = button.disabled = false;
            }
        });
        return button;
    }));
    container.hidden = false;
}

function showSharedGames(record) {
    const panel = byId('head-to-head');
    panel.hidden = !record?.scores.length;
    if (panel.hidden) return;
    const categories = ['bullet', 'blitz', 'rapid', 'classical', 'daily', 'untimed', 'other'];
    const rows = categories.flatMap(category => {
        const score = record.scores.find(item => item.category === category);
        if (!score) return [];
        const row = document.createElement('tr');
        const label = document.createElement('th');
        label.scope = 'row';
        label.textContent = category === 'untimed' ? 'No clock' : titleCase(category);
        row.append(label);
        for (const key of ['wins', 'draws', 'losses']) row.insertCell().textContent = score[key];
        return [row];
    });
    const totals = ['wins', 'draws', 'losses'].map(key => record.scores.reduce((total, score) => total + score[key], 0));
    byId('head-to-head-score').textContent = 'Wins ' + totals[0] + ' · Draws ' + totals[1] + ' · Losses ' + totals[2];
    byId('head-to-head-rates').replaceChildren(...rows);
    displayRecent(byId('head-to-head-games'), record.games, 'No games to show.');
}

async function displayProfile(identifier) {
    const request = ++playerRequest;
    const note = byId('profile-message');
    const record = byId('profile-record');
    const bio = byId('profile-bio');
    const edit = byId('edit-profile');
    const challenge = byId('profile-challenge');
    const games = byId('profile-games-panel');
    byId('profile-name').textContent = 'Player profile';
    byId('profile-uid').textContent = '';
    byId('profile-ratings').replaceChildren();
    profileRatings = undefined;
    note.hidden = false;
    note.textContent = 'Loading profile…';
    record.hidden = bio.hidden = edit.hidden = games.hidden = challenge.hidden = true;
    byId('head-to-head').hidden = true;
    byId('profile-friendship').hidden = true;
    byId('profile-friendship-error').textContent = '';
    try {
        const data = await api('/api/players/' + identifier);
        if (request !== playerRequest) return;
        byId('profile-name').textContent = data.name;
        byId('profile-uid').textContent = (data.username ? '@' + data.username + ' · ' : '') + 'UID ' + data.uid;
        bio.textContent = data.bio;
        bio.hidden = !data.bio;
        edit.hidden = profile?.uid !== data.uid;
        challenge.hidden = data.friendship?.relationship !== 'friend' || data.friendship.canChallenge === false;
        challenge.href = internalPath('/#challenge-' + data.uid);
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
        profileRatings = data;
        showProfileRatings();
        showSharedGames(data.headToHead);
        showProfileFriendship(identifier, data.uid, data.friendship);
        displayRecent(byId('profile-games'), data.games, 'No games to show.');
    } catch (error) {
        if (request === playerRequest) note.textContent = error.message;
    }
}

function enableSocial() {
    byId('friends-list-panel').hidden = byId('ratings-panel').hidden = false;
    const showFriends = () => updateFriends().catch(error => { byId('friends-error').textContent = error.message; });
    showFriends();
    const refreshFriendCount = () => updateFriendCount().catch(() => {});
    refreshFriendCount();
    updateRatings();
    setInterval(() => { if (!socialBusy && !document.hidden && !byId('friends-panel').hidden) showFriends(); }, 10000);
    setInterval(() => { if (!socialBusy && !document.hidden) refreshFriendCount(); }, 15000);
}

function setupPlayerSearch() {
    const input = byId('player-query');
    const status = byId('friends-search-status');
    input.addEventListener('input', () => {
        clearTimeout(friendsSearchTimer);
        ++friendsSearchVersion;
        friendsSearch = '';
        status.textContent = '';
        byId('search-results').hidden = true;
        const query = input.value.trim();
        const valid = query.startsWith('@') ? /^@[a-z0-9_]{2,24}$/i.test(query) : query.length >= 2 || /^\d$/.test(query);
        if (profile && valid) friendsSearchTimer = setTimeout(() => { void searchFriends(query); }, 270);
    });
    byId('player-search').addEventListener('submit', event => {
        event.preventDefault();
        clearTimeout(friendsSearchTimer);
        byId('friends-error').textContent = '';
        const query = input.value.trim();
        if (profile) {
            void searchFriends(query);
        } else if (/^@?(?=[a-z0-9_]*[a-z])[a-z0-9_]{3,24}$/i.test(query)) {
            navigate('/@' + query.replace(/^@/, ''));
        } else {
            status.textContent = 'Enter the player’s username, for example @Knight42.';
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
        if (item.challengeDeadline) {
            const expires = document.createElement('small');
            const time = document.createElement('time');
            const date = new Date(item.challengeDeadline);
            time.dateTime = date.toISOString();
            time.textContent = date.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
            expires.append('Accept by ', time);
            li.append(expires);
        }
        return li;
    });
    const empty = document.createElement('li');
    empty.textContent = emptyText;
    container.replaceChildren(...(items.length ? items : [empty]));
}

async function updateRecent() {
    try {
        const [games, fourGames] = await Promise.all([api('/api/games'), api('/api/me/four-player')]);
        const signature = JSON.stringify([games, fourGames]);
        if (signature === recentSignature) return;
        recentSignature = signature;
        const active = games.filter(item => item.status === 'active');
        const pending = games.filter(item => item.status === 'pending');
        byId('continue-games').hidden = !active.length;
        byId('pending-challenges').hidden = !pending.length;
        displayRecent(byId('in-progress'), active, '');
        displayRecent(byId('challenges'), pending, '');
        displayRecent(byId('recent'), games.filter(item => ['finished', 'cancelled'].includes(item.status)), 'You have no completed games yet.');
        displayRecent(byId('daily-recent'), games.filter(item => item.control?.days), 'You have no Daily games yet.');
        const names = { teams: 'Teams', ffa: 'Free-for-All', bughouse: 'Bughouse', chaturaji: 'Chaturaji' };
        const fourItems = fourGames.map(game => {
            const row = document.createElement('li');
            const link = document.createElement('a');
            link.href = internalPath('/four-player/' + game.code);
            link.textContent = (names[game.mode] || game.mode) + ' · ' + game.control;
            row.append(link, ' · ' + ({ active: 'In progress', waiting: 'Waiting', finished: 'Finished', cancelled: 'Cancelled' }[game.status] || game.status));
            return row;
        });
        if (!fourItems.length) {
            const empty = document.createElement('li');
            empty.textContent = 'You have no four-player games yet.';
            fourItems.push(empty);
        }
        byId('recent-four-player').replaceChildren(...fourItems);
    } catch {
        if (recentSignature === undefined) byId('recent').firstElementChild.textContent = 'Could not load your games.';
    }
}

let listedBusy = false;
let listedSignature;
async function updateLobbyChallenges() {
    if (listedBusy || byId('home').hidden || byId('lobby-games').hidden) return;
    listedBusy = true;
    const status = byId('lobby-games-status');
    const table = byId('lobby-games-table');
    try {
        const challenges = await api('/api/open-challenges');
        const signature = JSON.stringify(challenges);
        if (signature !== listedSignature) {
            byId('lobby-games-list').replaceChildren(...challenges.map(challenge => {
                const row = document.createElement('tr');
                const player = row.insertCell();
                player.textContent = challenge.creator;
                if (challenge.elo !== null) {
                    const rating = document.createElement('small');
                    rating.textContent = ' ' + challenge.elo + (challenge.provisional ? '?' : '');
                    if (challenge.provisional) rating.title = 'Provisional Elo';
                    player.append(rating);
                }
                row.insertCell().textContent = controlLabel(challenge.control);
                row.insertCell().textContent = [challenge.variant !== 'standard' ? variantName(challenge.variant) : '', challenge.rated ? 'Rated' : 'Casual'].filter(Boolean).join(' · ');
                const link = document.createElement('a');
                link.href = internalPath('/challenge/' + challenge.code);
                link.textContent = 'Join';
                link.setAttribute('aria-label', 'Join game by ' + challenge.creator);
                row.insertCell().append(link);
                return row;
            }));
            listedSignature = signature;
        }
        table.hidden = !challenges.length;
        status.textContent = challenges.length ? '' : 'No open games. Create one to get started.';
    } catch {
        table.hidden = true;
        status.textContent = 'Could not load open games. Trying again…';
    } finally {
        listedBusy = false;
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
        byId('queue-variant-field').hidden = !['open-challenge', 'daily-games'].includes(selected);
        if (selected === 'lobby-games') void updateLobbyChallenges();
    };
    for (const button of buttons) button.addEventListener('click', () => show(button.dataset.lobbyView));
    showLobbyFragment = () => {
        if (location.hash === '#my-games') {
            show('my-games');
            byId('my-games').scrollIntoView({ block: 'nearest' });
        }
        const opponent = /^#challenge-([1-9]\d{0,18})$/.exec(location.hash)?.[1];
        if (opponent && profile && !byId('home').hidden) prepareChallenge(opponent);
    };
    window.addEventListener('hashchange', () => {
        if (location.pathname === '/') applyRoute();
    });
    byId('games-link').addEventListener('click', () => { show('my-games'); });
}

function resetGameView() {
    duckMove = undefined;
    renderDuckPlacement(undefined, 'white');
    byId('duck-place').hidden = true;
    if (pgnUrl) URL.revokeObjectURL(pgnUrl);
    clearPremove();
    lichessBoard?.destroy();
    lichessBoard = undefined;
    game = selection = reviewPly = pgnUrl = null;
    sending = false;
    boardFlipped = false;
    clearStagedMove();
    byId('flip-board').hidden = true;
    boardKey = '';
    renderedHistory = 0;
    byId('moves').replaceChildren();
    byId('game-title').textContent = 'Game #' + gameId;
    byId('game-loading').textContent = 'Loading the position…';
    byId('game-loading').hidden = false;
    byId('game-drop').hidden = byId('game-variant-state').hidden = true;
    byId('game-board-view').hidden = byId('game-panel').hidden = true;
    byId('game-control').hidden = byId('move-form').hidden = byId('promotion-control').hidden = byId('download').hidden = true;
    byId('game-state').textContent = byId('game-error').textContent = '';
    byId('fair-play-feedback').textContent = '';
    byId('fair-play-report').open = false;
    byId('opening-clock').hidden = byId('fair-play-report').hidden = true;
    for (const button of document.querySelectorAll('[data-action]')) button.hidden = true;
}

function applyRoute() {
    updateIdentity();
    for (const timer of routeTimers) clearInterval(timer);
    routeTimers = [];
    const statusPage = statusPath.test(location.pathname);
    const nextGame = gamePath.exec(location.pathname)?.[1];
    const viewPlayer = profileRoute();
    const settingsPage = settingsPath.test(location.pathname);
    const friendsPage = friendsPath.test(location.pathname) || location.pathname === '/' && location.hash === '#friends-panel';
    const puzzlePage = puzzlePath.test(location.pathname);
    const tvPage = tvPath.test(location.pathname);
    const leaderboardPage = leaderboardPath.test(location.pathname);
    const reviewPage = positionReviewPath.test(location.pathname);
    const fourPlayerPage = fourPlayerPath.exec(location.pathname);
    const nextInvite = invitationPath.exec(location.pathname)?.[1];
    if (nextInvite !== invitationCode) {
        invitationVersion++;
        invitationCode = nextInvite;
        byId('open-invitation-details').textContent = '';
        byId('open-invitation-status').textContent = 'Loading invitation…';
        for (const id of ['share-invitation', 'invitation-sign-in', 'join-invitation', 'cancel-invitation', 'invitation-game']) byId(id).hidden = true;
    }
    if (nextGame !== gameId) {
        routeVersion++;
        gameId = nextGame;
        resetGameView();
    }
    byId('home').hidden = !!(statusPage || gameId || viewPlayer || settingsPage || friendsPage || puzzlePage || tvPage || leaderboardPage || reviewPage || invitationCode || fourPlayerPage);
    byId('friends-panel').hidden = !friendsPage;
    byId('friends-signin').hidden = !!profile || embedded;
    byId('player-query').placeholder = profile ? '@username, name or UID' : '@username';
    byId('four-player').hidden = !fourPlayerPage;
    fourPlayer?.onRoute(!!fourPlayerPage, fourPlayerPage?.[1]);
    byId('open-invitation').hidden = !invitationCode;
    byId('status').hidden = !statusPage;
    byId('game').hidden = !gameId;
    byId('player-profile').hidden = !viewPlayer;
    byId('settings').hidden = !settingsPage;
    byId('puzzles').hidden = !puzzlePage;
    byId('tv').hidden = !tvPage;
    byId('leaderboard').hidden = !leaderboardPage;
    byId('position-review').hidden = !reviewPage;
    tv?.setActive(tvPage);
    playModes?.onRoute({ lobby: !byId('home').hidden, gameId, puzzles: puzzlePage });
    if (!embedded) byId('top-login').href = '/auth/login?next=' + encodeURIComponent(location.pathname +
        (fourPlayerPage && location.hash === '#chaturaji' ? location.hash : ''));
    if (statusPage) {
        updateStatus();
        routeTimers.push(setInterval(updateStatus, 5000));
    } else if (invitationCode) {
        loadInvitation();
        routeTimers.push(setInterval(loadInvitation, 2500));
    } else if (gameId) {
        getGame(!embedded || !!profile);
        routeTimers.push(setInterval(() => getGame(!embedded || !!profile), 1500), setInterval(updateClocks, 250));
    } else if (viewPlayer) {
        displayProfile(viewPlayer);
    } else if (settingsPage) {
        showSettings();
        sounds?.activatePanel();
    } else if (leaderboardPage) {
        showLeaderboard();
    } else if (reviewPage) {
        if (positionReview) requestAnimationFrame(() => positionReview.open());
    } else if (puzzlePage || tvPage || fourPlayerPage || friendsPage) {
        return;
    } else {
        showLobbyFragment();
        void updateLobbyChallenges();
        routeTimers.push(setInterval(updateLobbyChallenges, 5000));
        if (profile) {
            updateRecent();
            routeTimers.push(setInterval(updateRecent, 5000));
        }
    }
}

function updateIdentity() {
    byId('username-required').hidden = !profile || !!profile.username || settingsPath.test(location.pathname);
    if (profile) {
        const link = byId('profile');
        link.textContent = profile.username ? '@' + profile.username : profile.name + ' · UID ' + profile.uid;
        link.href = internalPath(playerLink(profile));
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
    setupPlayerSearch();
    document.documentElement.dataset.boardFallback = '';
    board(byId('preview-board'), startFen, false);
    lobbyViews();
    for (const id of ['challenge-variant', 'queue-variant', 'engine-variant', 'profile-rating-variant']) {
        byId(id).replaceChildren(...Object.entries(variants).map(([value, variant]) => new Option(variant.name, value)));
    }
    for (const id of ['queue-variant', 'engine-variant']) byId(id).append(new Option('Chaturaji · 4 players', 'chaturaji'));
    const fourRatings = document.createElement('optgroup');
    fourRatings.label = 'Four-player';
    for (const [mode, label] of [['teams', 'Teams'], ['ffa', 'Free-for-All'], ['bughouse', 'Bughouse'], ['chaturaji', 'Chaturaji']]) {
        fourRatings.append(new Option(label, 'four:' + mode));
    }
    byId('profile-rating-variant').append(fourRatings);
    const fourLeaders = document.createElement('optgroup');
    fourLeaders.label = 'Four-player';
    for (const [mode, label] of [['teams', 'Teams'], ['ffa', 'Free-for-All'], ['bughouse', 'Bughouse'], ['chaturaji', 'Chaturaji']]) {
        fourLeaders.append(new Option(label, mode));
    }
    byId('leaderboard-variant').replaceChildren(
        ...Object.entries(variants).map(([value, variant]) => new Option(variant.name, value)), fourLeaders);
    byId('profile-rating-variant').addEventListener('change', showProfileRatings);
    byId('queue-variant').addEventListener('change', () => { if (profile) void updateRatings(); });
    byId('game-drop-role').addEventListener('change', updateDropSquares);
    byId('game-drop').addEventListener('submit', event => {
        event.preventDefault();
        if (canMove() && byId('game-drop-square').value) {
            void act('move', byId('game-drop-role').value + '@' + byId('game-drop-square').value);
        }
    });
    for (const [action, id] of Object.entries(playActions)) {
        byId(id).addEventListener('click', () => {
            if (profile?.username) selectPlayAction(playAction === action ? undefined : action);
            else if (profile) navigate('/settings#username-form');
            else if (!embedded) byId('login').focus();
        });
    }
    setupSettings();
    byId('join-invitation').addEventListener('click', () => actOnInvitation('accept'));
    byId('cancel-invitation').addEventListener('click', () => actOnInvitation('cancel'));
    byId('flip-board').addEventListener('click', () => {
        if (!game) return;
        boardFlipped = !boardFlipped;
        showGame(game);
    });
    byId('play-staged-move').addEventListener('click', () => {
        if (stagedMove && canMove() && stagedMove.fen === game.fen) void act('move', stagedMove.notation);
    });
    byId('cancel-staged-move').addEventListener('click', clearStagedMove);
    byId('leaderboard-mode').addEventListener('change', showLeaderboard);
    byId('leaderboard-variant').addEventListener('change', event => {
        const four = ['teams', 'ffa', 'bughouse', 'chaturaji'].includes(event.target.value);
        byId('leaderboard-mode').replaceChildren(...(!four ?
            [['bullet', 'Bullet'], ['blitz', 'Blitz'], ['rapid', 'Rapid'], ['classical', 'Classical'], ['daily', 'Daily']] :
            [['3+2', '3+2'], ['5+2', '5+2'], ['10+5', '10+5']]).map(([value, label]) => new Option(label, value)));
        byId('leaderboard-mode').value = four ? '5+2' : 'rapid';
        void showLeaderboard();
    });
    byId('premove-cancel').addEventListener('click', clearPremove);
    byId('close-game-notice').addEventListener('click', () => { byId('game-notice').hidden = true; });
    byId('game-notice-link').addEventListener('click', () => { byId('game-notice').hidden = true; });
    byId('fair-play-form').addEventListener('submit', async event => {
        event.preventDefault();
        const id = gameId;
        const button = event.currentTarget.querySelector('button');
        button.disabled = true;
        try {
            await api('/api/games/' + id + '/fair-play', { reason: byId('fair-play-reason').value });
            if (id === gameId) byId('fair-play-feedback').textContent = 'Report sent for review.';
        } catch (error) {
            if (id === gameId) byId('fair-play-feedback').textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });
    for (const button of byId('home').querySelectorAll('[data-pace]')) {
        button.addEventListener('click', () => {
            const preset = button.dataset.pace;
            if (profile && !profile.username) navigate('/settings#username-form');
            else if (profile && preset !== 'custom') playModes?.pick(preset);
            else if (profile) {
                challengeConfigured = true;
                selectPlayAction('open', false);
                choosePace('custom');
                byId('challenge-minutes').focus();
            } else if (!embedded) byId('login').focus();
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
                gamePath.test(url.pathname) || playerPath.test(url.pathname) || settingsPath.test(url.pathname) || friendsPath.test(url.pathname) ||
                puzzlePath.test(url.pathname) || tvPath.test(url.pathname) || leaderboardPath.test(url.pathname) || fourPlayerPath.test(url.pathname) ||
                positionReviewPath.test(url.pathname) || invitationPath.test(url.pathname))) return;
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
        const notation = byId('move').value.trim();
        if (game?.variant === 'duck' && !notation.includes('@') && boardLibrary) stageDuckMove(notation);
        else void act('move', notation);
    });
    byId('duck-place').addEventListener('submit', event => {
        event.preventDefault();
        placeDuck(byId('duck-square').value);
    });
    byId('duck-cancel').addEventListener('click', () => {
        duckMove = undefined;
        if (game) showGame(game);
    });
    void loadChessground();
    import('/four-player.js?v=14').then(({ createFourPlayer }) => {
        fourPlayer = createFourPlayer({ api, navigate, signedIn: () => !!profile, embedded, boardLibrary: () => boardLibrary,
            renderSquares: board, promotionMove, sounds: () => sounds });
        const current = fourPlayerPath.exec(location.pathname);
        fourPlayer.onRoute(!!current, current?.[1]);
    }).catch(() => { byId('four-player-error').textContent = 'The four-player board could not load. Reload and try again.'; });
    import('/position-review.js?v=9').then(({ createPositionReview }) => {
        positionReview = createPositionReview({ boardLibrary: () => boardLibrary, renderSquares: board, promotionMove, api, signedIn: () => !!profile });
        positionReview.open();
    }).catch(() => { byId('import-feedback').textContent = 'Review could not load. Reload and try again.'; });
    import('/tv.js?v=5').then(({ createTv }) => {
        tv = createTv({ api, clock, boardLibrary: () => boardLibrary, renderSquares: board, internalPath, controlLabel, showPlayerName });
        tv.setActive(tvPath.test(location.pathname));
    }).catch(() => { byId('tv-status').textContent = 'Chess TV could not load. Reload and try again.'; });
    import('/play-modes.js?v=13').then(({ createPlayModes }) => {
        playModes = createPlayModes({
            api, navigate, signedIn: () => !!profile, gameState: () => ({ game, reviewPly }),
            boardLibrary: () => boardLibrary, renderSquares: board, promotionMove, sounds: () => sounds, showSuggestion,
        });
        applyRoute();
        if (game) showGame(game);
    }).catch(() => { byId('queue-state').textContent = 'Could not load quick pairing. Reload and try again.'; });
    import('/sounds.js?v=4').then(({ createSounds }) => {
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
        byId('settings-username').value = profile.username || '';
        byId('login').hidden = byId('top-login').hidden = byId('activity-login').hidden = true;
        byId('profile').hidden = byId('settings-link').hidden = false;
        allowChallenges();
        enableSocial();
        checkNotices();
        setInterval(checkNotices, 5500);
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
