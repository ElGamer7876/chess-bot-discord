import { createBughouseView } from '/bughouse.js?v=2';

const colors = ['Red', 'Blue', 'Yellow', 'Green'];
const sides = ['Red and Yellow', 'Blue and Green'];
const modeName = mode => ({ ffa: 'Free-for-All', bughouse: 'Bughouse', chaturaji: 'Chaturaji' }[mode] || 'Teams');
const points = value => value.toLocaleString('en', { maximumFractionDigits: 1 });
const roles = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const files = 'abcdefghijklmn';
const byId = name => document.getElementById('four-player-' + name);
const squareName = (x, y) => files[x] + (y + 1);
const isPlayable = (size, x, y) => x >= 0 && x < size && y >= 0 && y < size &&
    (size === 8 || (x >= 3 && x <= 10) || (y >= 3 && y <= 10));

function coordinates(x, y, seat, size = 14) {
    const end = size - 1;
    if (seat === 1) return [y, end - x];
    if (seat === 2) return [end - x, end - y];
    if (seat === 3) return [end - y, x];
    return [x, y];
}

function clock(ms) {
    const seconds = Math.ceil(Math.max(0, ms) / 1000);
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export function createFourPlayer({ api, navigate, signedIn, embedded, boardLibrary, renderSquares, promotionMove, sounds }) {
    const board = byId('board');
    const cells = [];
    const seats = colors.map((color, index) => {
        const row = document.createElement('li');
        const label = document.createElement('strong');
        const name = document.createElement('span');
        const time = document.createElement('time');
        label.textContent = color;
        label.dataset.color = index;
        row.append(label, name, time);
        byId('seats').append(row);
        return { row, name, time };
    });
    let state;
    let receivedAt;
    let room;
    let timer;
    let route = 0;
    let loading = false;
    let busy = false;
    let selected;
    let promotion;
    let painted;
    let focused;
    let messages;
    let moves;
    let review;
    let reviewBusy = false;
    let reviewRequest = 0;
    let livePublic = false;
    const bughouse = createBughouseView({ boardLibrary, renderSquares, promotionMove, onAction: action });

    let boardSize = 0;
    function createBoard(size) {
    if (size === boardSize) return;
    boardSize = size;
    board.replaceChildren();
    cells.length = 0;
    focused = null;
    board.dataset.size = size;
    board.classList.add('cg-wrap');
    for (let y = size - 1; y >= 0; y--) {
        for (let x = 0; x < size; x++) {
            const voidSquare = !isPlayable(size, x, y);
            const node = document.createElement(voidSquare ? 'span' : 'button');
            if (voidSquare) node.setAttribute('aria-hidden', 'true');
            else {
                node.type = 'button';
                node.className = 'four-player-square';
                node.dataset.shade = (x + y) % 2 ? 'light' : 'dark';
                node.tabIndex = focused ? -1 : 0;
                focused ??= node;
                node.addEventListener('click', () => choose(node.dataset.square));
                node.addEventListener('focus', () => {
                    focused.tabIndex = -1;
                    node.tabIndex = 0;
                    focused = node;
                });
                node.addEventListener('keydown', event => {
                    const direction = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
                    if (!direction) return;
                    event.preventDefault();
                    const [dx, dy] = direction;
                    const target = cells.find(cell => cell.x === x + dx && cell.y === y + dy);
                    target?.node.focus();
                });
                cells.push({ x, y, node });
            }
            board.append(node);
        }
    }
    }

    function choose(square) {
        if (busy || state?.status !== 'active' || state.seat !== state.turn) return;
        const choices = selected && state.moves[selected]?.[square];
        if (choices) {
            if (choices.length) {
                promotion = { from: selected, to: square };
                render();
                byId('role').focus();
            } else void action({ operation: 'move', from: selected, to: square });
        } else {
            const next = Object.hasOwn(state.moves, square) && selected !== square ? square : null;
            selected = next;
            promotion = null;
            render();
        }
    }

    function renderClocks() {
        if (!state) return;
        const elapsed = performance.now() - receivedAt;
        const opening = state.openingDeadline && state.status === 'active';
        for (const [index, seat] of seats.entries()) {
            const playing = state.boards?.find(board => board.turn === index);
            const running = state.status === 'active' && (state.turn === index || !!playing);
            const deadline = playing?.openingDeadline || (opening ? state.openingDeadline : null);
            const remaining = running && deadline ? deadline - state.serverTime - elapsed :
                state.clocks[index] - (running ? elapsed : 0);
            seat.time.hidden = !!review && review.ply !== state.ply;
            seat.time.textContent = state.seats[index] ? clock(remaining) : '';
        }
    }

    function render() {
        const authenticated = signedIn();
        const waiting = state?.status === 'waiting';
        const active = state?.status === 'active';
        const joined = state?.seat >= 0;
        const occupied = state?.seats.filter(Boolean).length;
        const ffa = ['ffa', 'chaturaji'].includes(state?.mode);
        const display = review ?? state;
        const bughouseBoard = state?.boards?.[state.seat >= 0 ? Math.floor(state.seat / 2) : 0];
        const out = state?.eliminated?.includes(state.seat) || state?.resigned?.includes(state.seat);
        byId('heading').textContent = (state?.mode || byId('rules').value) === 'chaturaji' ? 'Chaturaji' : '4 Player Chess';
        let status = 'Find players or invite three friends.';
        if (!state && room) status = 'Loading room…';
        if (waiting) status = modeName(state.mode) + ' · ' + occupied + ' of 4 players ready · ' + state.control + ' · ' +
            (state.rated ? 'Rated' : 'Casual');
        if (active) status = 'Your turn' + (state.checked === state.turn ? ' · In check' : '');
        if (active && state.turn !== state.seat) status = colors[state.turn] + ' to move' + (state.checked === state.turn ? ' · In check' : '');
        if (active && bughouseBoard) status = (bughouseBoard.turn === state.seat ? 'Your turn' :
            state.seats[bughouseBoard.turn].name + ' to move') + (bughouseBoard.check ? ' · In check' : '');
        if (state?.status === 'finished') status = (state.winner == null ? 'Draw' :
            (ffa ? colors[state.winner] + ' wins' : sides[state.winner] + ' win')) + ' · ' + state.reason;
        if (state?.status === 'cancelled') status = 'Game cancelled · ' + state.reason;
        byId('status').textContent = status;
        byId('create').hidden = !!room || !authenticated;
        byId('invite').hidden = !waiting || state.quick;
        if (waiting && !state.quick) byId('link').value = new URL('/four-player/' + room,
            embedded ? 'https://chess.bot.j8.cl' : location.origin).href;
        const signIn = byId('signin');
        signIn.href = '/auth/login?next=' + encodeURIComponent(location.pathname + (location.hash === '#chaturaji' ? location.hash : ''));
        signIn.hidden = authenticated || embedded || !!state && !waiting;
        byId('join').hidden = !waiting || !authenticated || joined || state.quick;
        byId('leave').hidden = !waiting || !joined;
        byId('leave').textContent = state?.host ? 'Close room' : 'Leave room';
        byId('resign').hidden = !active || !joined || out;
        byId('seats').hidden = !state;
        byId('promotion').hidden = !promotion || !active;
        byId('history').hidden = !state?.board && !state?.boards;
        renderReview();
        byId('chat').hidden = !active || !joined || state.mode === 'ffa';
        board.hidden = !state?.board;
        for (const button of document.querySelectorAll('.four-player-controls button:not(#four-player-copy), #four-player-promotion button, #four-player-chat button')) {
            button.disabled = busy;
        }
        bughouse.update(state?.mode === 'bughouse' && review ? { ...state, ...review } : state?.mode === 'bughouse' ? state : undefined, busy);
        if (!state) return;
        for (const [index, seat] of seats.entries()) {
            seat.name.textContent = state.seats[index]?.name || 'Open seat';
            if (state.engine && state.seats[index]) seat.name.textContent += ' · ' + state.seats[index].elo;
            if (index === state.seat) seat.name.textContent += ' (you)';
            if (ffa && state.seats[index]) {
                seat.name.textContent += ' · ' + points(display.points[index]) + ' pts';
                if (display.eliminated.includes(index)) seat.name.textContent += ' · Eliminated';
                else if (display.resigned.includes(index)) seat.name.textContent += ' · Forfeited';
            }
            const rating = state.ratings?.[index];
            if (rating) seat.name.textContent += ' · ' + rating.before + ' → ' + rating.after;
            else if (state.rated && state.seats[index]?.elo != null) seat.name.textContent += ' · ' + state.seats[index].elo + ' Elo';
            seat.row.dataset.running = String(active && (state.turn === index || !!state.boards?.some(board => board.turn === index)));
        }
        renderClocks();
        if (!state.board && !state.boards) return;
        if (state.board) createBoard(state.mode === 'chaturaji' ? 8 : 14);
        const suggestion = review?.suggested?.squares || [];
        const boardKey = [display.ply, state.status, state.seat, selected, display.eliminated, display.resigned, suggestion].join('|');
        if (state.board && boardKey !== painted) {
            painted = boardKey;
            for (const { x, y, node } of cells) {
                const [column, row] = coordinates(x, y, state.seat, boardSize);
                const square = squareName(column, row);
                const piece = display.board[row * boardSize + column];
                node.dataset.square = square;
                node.dataset.color = piece?.color ?? '';
                node.toggleAttribute('data-dead', piece?.dead === true);
                node.dataset.target = String(!!(selected && state.moves[selected]?.[square]));
                node.dataset.last = String([display.lastMove?.from, display.lastMove?.to].includes(square));
                node.toggleAttribute('data-suggestion', suggestion.includes(square));
                node.setAttribute('aria-pressed', String(selected === square));
                node.setAttribute('aria-label', square + (piece ?
                    ', ' + colors[piece.color] + ' ' + roles[piece.role] + (piece.dead ? ', eliminated' : '') : ''));
                node.replaceChildren();
                if (piece) {
                    const sprite = document.createElement('piece');
                    sprite.className = roles[piece.role] + ' white';
                    sprite.setAttribute('aria-hidden', 'true');
                    node.append(sprite);
                }
                const sideways = state.seat === 1 || state.seat === 3;
                const rankLabel = sideways ? files[column] : row + 1;
                const fileLabel = sideways ? row + 1 : files[column];
                for (const [edge, label] of [
                    ['rank', !isPlayable(boardSize, x + 1, y) ? rankLabel : ''],
                    ['file', !isPlayable(boardSize, x, y - 1) ? fileLabel : ''],
                ]) {
                    if (!label) continue;
                    const coordinate = document.createElement('span');
                    coordinate.className = 'coord coord-' + edge;
                    coordinate.setAttribute('aria-hidden', 'true');
                    coordinate.textContent = label;
                    node.append(coordinate);
                }
            }
        }
        if (moves !== state.ply) {
            moves = state.ply;
            const list = byId('moves');
            list.start = state.ply - state.history.length + 1;
            list.replaceChildren(...state.history.map(move => {
                const item = document.createElement('li');
                item.textContent = state.boards ? (move.board === 0 ? 'A' : 'B') + ' · ' + move.san :
                    colors[move.color] + ' ' + move.from + '–' + move.to + (move.promotion ? '=' + move.promotion.toUpperCase() : '');
                return item;
            }));
            list.scrollTop = list.scrollHeight;
        }
        const messageKey = JSON.stringify(state.chat);
        if (messages !== messageKey) {
            messages = messageKey;
            const list = byId('messages');
            list.replaceChildren(...state.chat.map(message => {
                const item = document.createElement('li');
                item.textContent = colors[message.color] + ' · ' + message.message;
                return item;
            }));
            list.scrollTop = list.scrollHeight;
        }
    }

    function reviewPly() {
        return review?.ply ?? state.ply;
    }

    function renderReview() {
        const visible = signedIn() && state?.status === 'finished';
        byId('review').hidden = !visible;
        if (!visible) return;
        const ply = reviewPly();
        const first = state.firstReviewPly ?? 0;
        const slider = byId('review-ply');
        slider.min = first;
        slider.max = state.ply;
        slider.value = ply;
        slider.disabled = reviewBusy || first === state.ply;
        byId('review-position').textContent = first && first === state.ply ? 'Final position' : ply + ' / ' + state.ply;
        byId('review-first').disabled = byId('review-previous').disabled = reviewBusy || ply <= first;
        byId('review-last').disabled = byId('review-next').disabled = reviewBusy || ply >= state.ply;
        byId('review-boards').hidden = state.mode !== 'bughouse';
        byId('review-board').disabled = reviewBusy;
        byId('review-analyze').disabled = reviewBusy;
    }

    async function reviewPosition(ply, evaluate = false) {
        if (!room || state?.status !== 'finished' || reviewBusy) return;
        const request = ++reviewRequest;
        const output = byId('review-result');
        const query = new URLSearchParams({ ply });
        if (evaluate) {
            query.set('evaluate', 'true');
            if (state.mode === 'bughouse') query.set('board', byId('review-board').value);
        }
        reviewBusy = true;
        output.textContent = evaluate ? 'Analyzing…' : '';
        renderReview();
        try {
            const result = await api('/api/four-player/' + room + '/review?' + query);
            if (request !== reviewRequest) return;
            review = result;
            if (evaluate) {
                const { move, evaluation } = result.suggested;
                const score = evaluation?.type === 'mate' ? 'Mate ' + evaluation.value :
                    evaluation ? 'Engine score ' + (evaluation.value / 100).toFixed(2) : '';
                output.textContent = [result.engine, move ? 'Best move ' + move : 'No move suggested', score].filter(Boolean).join(' · ');
            }
        } catch (error) {
            if (request === reviewRequest) output.textContent = error.message;
        } finally {
            if (request === reviewRequest) {
                reviewBusy = false;
                render();
            }
        }
    }

    async function publicRooms() {
        try {
            const rooms = await api('/api/four-player');
            if (!livePublic) return;
            const list = byId('public-list');
            byId('public').hidden = !rooms.length;
            list.replaceChildren(...rooms.map(room => {
                const item = document.createElement('li');
                const link = document.createElement('a');
                link.href = '/four-player/' + room.code;
                link.textContent = modeName(room.mode) + ' · ' + room.control + ' · ' +
                    (room.rated ? 'Rated' : 'Casual') + ' · ' + room.occupied + '/4';
                item.append(link);
                return item;
            }));
        } catch {
            // A later refresh can restore the list.
        }
    }

    function update(result) {
        if (state?.code === result.code && state.status === 'active') {
            if (result.status === 'finished') {
                const outcome = result.winner == null ? 'draw' : result.seat < 0 ? undefined :
                    (['ffa', 'chaturaji'].includes(result.mode) ? result.winner === result.seat : result.winner === result.seat % 2) ? 'win' : 'loss';
                sounds()?.play('end', outcome);
            } else if (result.ply > state.ply) {
                const move = result.history.at(-1);
                const size = state.mode === 'chaturaji' ? 8 : 14;
                const target = move?.to && state.board?.find((_, index) => squareName(index % size, Math.floor(index / size)) === move.to);
                sounds()?.play(move?.san?.includes('x') || target ? 'capture' :
                    move?.san?.includes('+') || result.checked != null ? 'check' : 'move');
            }
        }
        if (state?.ply !== result.ply || state?.status !== result.status || state?.seat !== result.seat) {
            selected = promotion = null;
        }
        state = result;
        receivedAt = performance.now();
        render();
    }

    async function load() {
        if (!room || busy || loading) return;
        const current = route;
        loading = true;
        try {
            const result = await api('/api/four-player/' + room);
            if (current === route && !busy && (!state || result.serverTime >= state.serverTime)) update(result);
        } catch (error) {
            if (current === route) byId('error').textContent = error.message;
        } finally {
            if (current === route) loading = false;
        }
    }

    async function action(input, quick = false) {
        if (busy) return false;
        const current = route;
        busy = true;
        render();
        byId('error').textContent = '';
        try {
            const result = await api('/api/four-player' + (room ? '/' + room : quick ? '/quick' : ''), input);
            if (current !== route) return false;
            if (room) update(result);
            else navigate('/four-player/' + result.code);
            return true;
        } catch (error) {
            if (current === route) byId('error').textContent = error.message;
            return false;
        } finally {
            if (current === route) {
                busy = false;
                render();
            }
        }
    }

    byId('create').addEventListener('submit', event => {
        event.preventDefault();
        const type = event.submitter?.value;
        const level = byId('bot-level').value;
        void action({ control: byId('control').value, rated: byId('mode').value === 'rated',
            visibility: byId('visibility').value, mode: byId('rules').value, bots: type === 'bots',
            customElo: type === 'bots' && level === 'custom' ? byId('bot-elo').valueAsNumber : undefined,
            minElo: type === 'bots' && level === 'range' ? byId('bot-min').valueAsNumber : undefined,
            maxElo: type === 'bots' && level === 'range' ? byId('bot-max').valueAsNumber : undefined }, type === 'quick');
    });
    byId('bot-level').addEventListener('change', () => {
        const level = byId('bot-level').value;
        byId('bot-custom').hidden = level !== 'custom';
        byId('bot-range').hidden = level !== 'range';
        if (level !== 'matched') byId('mode').value = 'casual';
    });
    byId('review-first').addEventListener('click', () => reviewPosition(state.firstReviewPly ?? 0));
    byId('review-previous').addEventListener('click', () => reviewPosition(reviewPly() - 1));
    byId('review-next').addEventListener('click', () => reviewPosition(reviewPly() + 1));
    byId('review-last').addEventListener('click', () => reviewPosition(state.ply));
    byId('review-ply').addEventListener('change', event => reviewPosition(event.target.valueAsNumber));
    byId('review-board').addEventListener('change', () => {
        byId('review-result').textContent = '';
        if (review?.suggested) {
            delete review.suggested;
            render();
        }
    });
    byId('review-analyze').addEventListener('click', () => reviewPosition(reviewPly(), true));
    byId('join').addEventListener('click', () => action({ operation: 'join' }));
    byId('leave').addEventListener('click', () => action({ operation: 'leave' }));
    byId('resign').addEventListener('click', () => {
        if (window.confirm(['ffa', 'chaturaji'].includes(state?.mode) ? 'Resign from this game?' : 'Resign for your team?')) {
            void action({ operation: 'resign' });
        }
    });
    byId('copy').addEventListener('click', async () => {
        const input = byId('link');
        input.select();
        try {
            await navigator.clipboard.writeText(input.value);
            byId('copy').textContent = 'Link copied';
        } catch {
            input.focus();
        }
    });
    byId('chat').addEventListener('submit', async event => {
        event.preventDefault();
        const input = byId('message');
        const message = input.value;
        if (await action({ operation: 'chat', message }) && input.value === message) input.value = '';
    });
    byId('promotion').addEventListener('submit', event => {
        event.preventDefault();
        if (promotion) void action({ operation: 'move', ...promotion, promotion: byId('role').value });
    });
    byId('cancel-promotion').addEventListener('click', () => {
        promotion = null;
        render();
    });
    return {
        onBoardReady: render,
        onRoute(active, code) {
            clearInterval(timer);
            room = code;
            livePublic = active && !room;
            byId('public').hidden = true;
            route++;
            state = selected = promotion = painted = messages = moves = null;
            review = null;
            reviewBusy = false;
            reviewRequest++;
            byId('review-result').textContent = '';
            busy = loading = false;
            if (!active) return;
            if (!code && location.hash === '#chaturaji') byId('rules').value = 'chaturaji';
            byId('error').textContent = '';
            byId('copy').textContent = 'Copy link';
            render();
            if (room) {
                void load();
                let ticks = 0;
                timer = setInterval(() => {
                    renderClocks();
                    if (++ticks % 6 === 0) void load();
                }, 250);
            } else {
                void publicRooms();
                timer = setInterval(publicRooms, 5000);
            }
        },
    };
}


