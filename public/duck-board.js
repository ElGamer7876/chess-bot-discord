const files = 'abcdefgh';

function position(element, square, flipped) {
    const file = files.indexOf(square[0]);
    const rank = Number(square[1]) - 1;
    element.style.setProperty('--duck-column', flipped ? 7 - file : file);
    element.style.setProperty('--duck-row', flipped ? rank : 7 - rank);
}

export function createDuckPlacement(board, tray, place) {
    const layer = document.createElement('div');
    layer.className = 'duck-placement-layer';
    layer.hidden = true;
    layer.setAttribute('aria-hidden', 'true');
    board.classList.add('duck-placement-board');
    board.append(layer);
    const duck = document.createElement('span');
    duck.className = 'duck-placement-piece';
    duck.textContent = '🦆';
    duck.setAttribute('aria-hidden', 'true');
    let flipped = false;
    let stage;
    let drag;

    function target(event) {
        const area = layer.getBoundingClientRect();
        const column = Math.floor((event.clientX - area.left) * 8 / area.width);
        const row = Math.floor((event.clientY - area.top) * 8 / area.height);
        if (column < 0 || column > 7 || row < 0 || row > 7) return;
        return flipped ? files[7 - column] + (row + 1) : files[column] + (8 - row);
    }

    function finish(square) {
        if (stage?.placements.includes(square)) place(square);
    }

    function resetDrag() {
        drag = undefined;
        duck.style.removeProperty('translate');
        delete duck.dataset.dragging;
    }

    duck.addEventListener('pointerdown', event => {
        if (!stage || drag || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        duck.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
        duck.dataset.dragging = '';
    });
    duck.addEventListener('pointermove', event => {
        if (drag?.id !== event.pointerId) return;
        duck.style.translate = (event.clientX - drag.x) + 'px ' + (event.clientY - drag.y) + 'px';
    });
    duck.addEventListener('pointerup', event => {
        if (drag?.id !== event.pointerId) return;
        resetDrag();
        finish(target(event));
    });
    duck.addEventListener('lostpointercapture', resetDrag);
    layer.addEventListener('click', event => {
        if (event.target !== duck) finish(target(event));
    });

    return (next, orientation) => {
        const nextFlipped = orientation === 'black';
        if (next === stage && flipped === nextFlipped) return;
        resetDrag();
        stage = next;
        flipped = nextFlipped;
        duck.remove();
        layer.hidden = !stage;
        tray.hidden = !stage || !!stage.duck;
        layer.replaceChildren();
        if (!stage) return;
        for (const square of stage.placements) {
            const marker = document.createElement('span');
            marker.className = 'duck-placement-square';
            position(marker, square, flipped);
            layer.append(marker);
        }
        if (stage.duck) {
            position(duck, stage.duck, flipped);
            layer.append(duck);
        } else tray.append(duck);
    };
}
