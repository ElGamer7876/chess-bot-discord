(() => {
    const key = 'chess-theme';
    const boardKey = 'chess-board-theme';
    const root = document.documentElement;

    function apply(theme) {
        const dark = theme === 'dark';
        root.dataset.theme = dark ? 'dark' : 'light';
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#2e2924' : '#dbd6d0');
        const toggle = document.getElementById('theme-toggle');
        if (toggle) {
            (toggle.querySelector('span') ?? toggle).textContent = dark ? 'Light theme' : 'Dark theme';
            toggle.setAttribute('aria-pressed', String(dark));
        }
    }

    try {
        apply(localStorage.getItem(key));
        root.dataset.boardTheme = localStorage.getItem(boardKey) === 'green' ? 'green' : 'lichess';
    } catch {
        apply('light');
        root.dataset.boardTheme = 'lichess';
    }
    document.addEventListener('DOMContentLoaded', () => {
        apply(root.dataset.theme);
        if (window.parent !== window && new URLSearchParams(location.search).has('frame_id')) {
            for (const link of document.querySelectorAll('a[href^="/"]:not([href^="/auth/"])')) {
                const url = new URL(link.href);
                if (url.origin !== location.origin || url.search) continue;
                url.search = location.search;
                link.href = url.href;
            }
        }
        document.getElementById('theme-toggle')?.addEventListener('click', () => {
            const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
            apply(theme);
            try {
                localStorage.setItem(key, theme);
            } catch {
                // Keep the choice for the current page when storage is unavailable.
            }
        });
        const board = document.getElementById('board-theme');
        if (board) {
            board.value = root.dataset.boardTheme;
            board.addEventListener('change', () => {
                root.dataset.boardTheme = board.value === 'green' ? 'green' : 'lichess';
                try {
                    localStorage.setItem(boardKey, root.dataset.boardTheme);
                } catch {
                    // The board still changes when local storage is unavailable.
                }
            });
        }
    });
})();
