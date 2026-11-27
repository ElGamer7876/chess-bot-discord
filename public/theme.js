(() => {
    const key = 'chess-theme';
    const root = document.documentElement;

    function apply(theme) {
        const dark = theme === 'dark';
        root.dataset.theme = dark ? 'dark' : 'light';
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#13231e' : '#f4f1e8');
        const toggle = document.getElementById('theme-toggle');
        if (toggle) {
            toggle.textContent = dark ? 'Tema claro' : 'Tema oscuro';
            toggle.setAttribute('aria-pressed', String(dark));
        }
    }

    try {
        apply(localStorage.getItem(key));
    } catch {
        apply('light');
    }
    document.addEventListener('DOMContentLoaded', () => {
        apply(root.dataset.theme);
        if (window.parent !== window && new URLSearchParams(location.search).has('frame_id')) {
            for (const link of document.querySelectorAll('a[href="/"], a[href="/status"], a[href="/terminos"], a[href="/condiciones"]')) {
                link.href = link.getAttribute('href') + location.search;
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
    });
})();
