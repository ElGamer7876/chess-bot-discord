(() => {
    const key = 'chess-theme';
    const boardKey = 'chess-board-theme';
    const root = document.documentElement;
    const systemTheme = matchMedia('(prefers-color-scheme: dark)');
    let accountTheme = 'device';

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

    function applyBoard(value) {
        root.dataset.boardTheme = value === 'green' ? 'green' : 'lichess';
        const picker = document.getElementById('board-theme');
        if (picker) picker.value = root.dataset.boardTheme;
    }

    window.addEventListener('chess:display', event => {
        const { theme, board } = event.detail;
        accountTheme = theme;
        let deviceTheme;
        let deviceBoard;
        try {
            deviceTheme = localStorage.getItem(key);
            deviceBoard = localStorage.getItem(boardKey);
        } catch {
            deviceTheme = root.dataset.theme;
            deviceBoard = root.dataset.boardTheme;
        }
        apply(theme === 'device' ? deviceTheme : theme === 'system' ? systemTheme.matches ? 'dark' : 'light' : theme);
        applyBoard(board === 'device' ? deviceBoard : board);
    });
    systemTheme.addEventListener('change', event => {
        if (accountTheme === 'system') apply(event.matches ? 'dark' : 'light');
    });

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
            accountTheme = 'device';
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
                applyBoard(board.value);
                try {
                    localStorage.setItem(boardKey, root.dataset.boardTheme);
                } catch {
                    // The board still changes when local storage is unavailable.
                }
            });
        }
    });
})();
