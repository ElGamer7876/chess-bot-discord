const login = document.getElementById('privacy-login');
const form = document.getElementById('delete-profile');
const feedback = document.getElementById('privacy-feedback');

fetch('/api/me').then(response => {
    if (response.ok) {
        login.hidden = true;
        form.hidden = false;
    }
}).catch(() => {});

form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    feedback.hidden = true;
    try {
        const response = await fetch('/api/me/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirm: true }),
        });
        if (!response.ok) throw new Error((await response.json()).error);
        form.hidden = true;
        feedback.textContent = 'Your profile has been removed.';
    } catch (error) {
        feedback.textContent = error.message || 'Could not remove your profile. Try again.';
        button.disabled = false;
    }
    feedback.hidden = false;
});
