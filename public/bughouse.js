const names = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen' };
const pocketEntries = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q' };
const byId = name => document.getElementById('bughouse-' + name);
const seatBoard = seat => Math.max(0, Math.floor(seat / 2));

export function createBughouseView({ boardLibrary, renderSquares, promotionMove, onAction }) {
    const boards = ['a', 'b'].map(key => ({
        groundNode: byId(key + '-board'), fallback: byId(key + '-fallback'), upper: byId(key + '-upper'),
        lower: byId(key + '-lower'), label: byId(key + '-label'),
    }));
    const dropRole = byId('drop-role');
    const dropSquare = byId('drop-square');
    let state;
    let busy;
    let selected;
    let promotion;
    let lastKey;
    const currentBoard = () => state?.boards?.[seatBoard(state.seat)];
    const canMove = () => !busy && state?.status === 'active' && state.seat === currentBoard()?.turn;

    function move(from, to) {
        const current = currentBoard();
        if (!canMove() || !current.moves[from]?.includes(to)) return;
        if (promotionMove(current.fen, from, to)) {
            promotion = { from, to };
            render();
            byId('promotion-role').focus();
            return;
        }
        void onAction({ operation: 'move', from, to });
    }

    function selectSquare(square) {
        const current = currentBoard();
        if (!canMove() || promotion) return;
        const drop = dropRole.value && current.drops[dropRole.value]?.includes(square);
        if (drop) {
            dropSquare.value = square;
            return;
        }
        if (selected && current.moves[selected]?.includes(square)) return move(selected, square);
        selected = square === selected || !current.moves[square] ? undefined : square;
        render();
    }

    function showPockets(node, seat, reserves) {
        const player = state.seats[seat]?.name || 'Open seat';
        const pieces = Object.entries(pocketEntries).flatMap(([role, key]) =>
            reserves[role] ? [names[key] + ' ×' + reserves[role]] : []);
        node.textContent = player + ' · ' + (pieces.join(', ') || 'Empty reserve');
    }

    function render() {
        byId('boards').hidden = !state?.boards;
        if (!state?.boards) return;
        const library = boardLibrary();
        const active = canMove() && !promotion;
        const drops = currentBoard()?.drops || {};
        const possible = Object.keys(drops);
        const dropKey = JSON.stringify(drops);
        if (dropKey !== dropRole.dataset.pocket) {
            const previous = dropRole.value;
            dropRole.dataset.pocket = dropKey;
            dropRole.replaceChildren(new Option('Select a piece', ''), ...possible.map(role => new Option(names[role], role)));
            if (possible.includes(previous)) dropRole.value = previous;
            updateDropSquares();
        }
        const key = JSON.stringify([state.status, state.seat, state.boards, !!library, active, selected, promotion,
            state.analyzedBoard, state.suggested?.squares]);
        if (lastKey === key) return;
        lastKey = key;
        byId('move').hidden = !canMove() || !!promotion;
        byId('drop').hidden = !active || !possible.length;
        byId('promotion').hidden = !promotion;
        for (const [index, nodes] of boards.entries()) {
            const board = state.boards[index];
            const yours = state.seat >= 0 && seatBoard(state.seat) === index;
            const interactive = active && yours;
            const flipped = state.seat >= 0 && board.seats[1] % 2 === state.seat % 2;
            const suggestion = index === state.analyzedBoard ? state.suggested?.squares || [] : [];
            nodes.label.textContent = 'Board ' + (index === 0 ? 'A' : 'B') + (yours ? ' · Your board' : '');
            nodes.groundNode.parentElement.dataset.library = String(!!library);
            showPockets(nodes.upper, board.seats[flipped ? 0 : 1], board.pockets[flipped ? 'white' : 'black']);
            showPockets(nodes.lower, board.seats[flipped ? 1 : 0], board.pockets[flipped ? 'black' : 'white']);
            renderSquares(nodes.fallback, board.fen, true, { color: 'white', flipped,
                selected: yours ? selected : null, select: interactive ? selectSquare : () => {} });
            for (const cell of nodes.fallback.children) {
                cell.disabled = !interactive;
                cell.toggleAttribute('data-legal', interactive && !!board.moves[selected]?.includes(cell.dataset.square));
                cell.toggleAttribute('data-suggestion', suggestion.includes(cell.dataset.square));
            }
            if (!library) continue;
            const config = {
                fen: board.fen, lastMove: board.lastMove || [], orientation: flipped ? 'black' : 'white',
                turnColor: board.turn === board.seats[0] ? 'white' : 'black',
                check: board.check,
                movable: { color: interactive ? (flipped ? 'black' : 'white') : undefined, free: false,
                    dests: new Map(Object.entries(board.moves)), events: { after: move } },
                draggable: { enabled: interactive }, selectable: { enabled: interactive },
                drawable: { enabled: false, autoShapes: suggestion.length
                    ? [{ orig: suggestion[0], dest: suggestion[1], brush: 'blue' }] : [] },
            };
            if (nodes.ground) nodes.ground.set(config);
            else nodes.ground = library.Chessground(nodes.groundNode, config);
        }
    }

    function updateDropSquares() {
        const choices = currentBoard()?.drops[dropRole.value] || [];
        dropSquare.replaceChildren(new Option('Select a square', ''), ...choices.map(square => new Option(square, square)));
    }

    byId('move').addEventListener('submit', event => {
        event.preventDefault();
        const input = byId('notation');
        if (canMove()) void onAction({ operation: 'move', move: input.value }).then(success => { if (success) input.value = ''; });
    });
    dropRole.addEventListener('change', updateDropSquares);
    byId('drop').addEventListener('submit', event => {
        event.preventDefault();
        if (canMove() && currentBoard().drops[dropRole.value]?.includes(dropSquare.value)) {
            void onAction({ operation: 'drop', piece: dropRole.value, to: dropSquare.value });
        }
    });
    byId('promotion').addEventListener('submit', event => {
        event.preventDefault();
        if (canMove() && promotion) void onAction({ operation: 'move', ...promotion, promotion: byId('promotion-role').value });
    });
    byId('promotion-cancel').addEventListener('click', () => { promotion = undefined; render(); });

    return {
        update(next, pending) {
            if (next?.ply !== state?.ply || next?.code !== state?.code || next?.status !== state?.status) selected = promotion = undefined;
            state = next;
            busy = pending;
            render();
        },
    };
}
