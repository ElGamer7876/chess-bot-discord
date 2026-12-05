import { SOUND_PACK_TYPE, MAX_PACK_BYTES, MAX_CLIP_BYTES, soundEvents, audioMime,
    decodeClip, encodeClip, parsePack, validatePack, packFilename } from '/sound-pack.mjs?v=2';

const node = id => document.getElementById(id);
const defaultVolume = 65;
const classicTones = {
    move: [[270, 170, 0, 0.075]],
    capture: [[320, 140, 0, 0.095], [190, 125, 0.05, 0.08]],
    check: [[420, 330, 0, 0.1], [575, 510, 0.08, 0.12]],
    end: [[460, 430, 0, 0.12], [350, 325, 0.1, 0.12], [255, 245, 0.2, 0.2]],
};
const pianoClips = {
    move: 'Move', capture: 'Capture', check: 'Check',
    end: 'Check', draw: 'Draw', win: 'Victory', loss: 'Defeat',
};

function openLibrary() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('chess-sounds', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('preferences');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function soundPreference(value) {
    const database = await openLibrary();
    try {
        return await new Promise((resolve, reject) => {
            const store = database.transaction('preferences', value === undefined ? 'readonly' : 'readwrite');
            const values = store.objectStore('preferences');
            const request = value === undefined ? values.get('selected') : values.put(value, 'selected');
            store.oncomplete = () => resolve(request.result);
            store.onabort = () => reject(store.error || new Error('Local sound storage is unavailable.'));
        });
    } finally {
        database.close();
    }
}

export function createSounds({ api, getToken, isSignedIn, embedded }) {
    let active = null;
    let mode = 'classic';
    let selectionChanged = false;
    let candidate = null;
    let candidateCanPublish = false;
    let volume = defaultVolume;
    let exportUrl;
    let audio;
    let decoded = new WeakMap();
    const pianoBuffers = new Map();
    let page = { next: null, query: '' };
    let catalogRequest = 0;
    let ready = false;

    function notice(message) {
        node('sound-feedback').textContent = message;
        node('sound-feedback').hidden = !message;
    }

    function updateSelection() {
        node('active-sounds').textContent = mode === 'classic' ? 'Classic sounds' :
            mode === 'lichess' ? 'Lichess Piano' : mode === 'pack' ? active.name + ' · On this device' : 'Sounds are off.';
        node('classic-sounds').hidden = mode === 'classic';
        node('lichess-sounds').hidden = mode === 'lichess';
        node('clear-sounds').hidden = node('preview-active-sounds').hidden = mode === 'muted';
        node('sound-volume').value = volume;
    }

    function getAudio() {
        if (!audio) audio = new AudioContext();
        return audio;
    }

    async function audioForPlayback(preview) {
        const context = getAudio();
        if (context.state !== 'running' && preview) await context.resume();
        return context.state === 'running' ? context : null;
    }

    async function playClip(clip, preview = false) {
        const context = await audioForPlayback(preview);
        if (!context) return;
        let buffer = decoded.get(clip);
        if (!buffer) {
            buffer = await context.decodeAudioData(decodeClip(clip.data).buffer);
            decoded.set(clip, buffer);
        }
        playBuffer(context, buffer);
    }

    function playBuffer(context, buffer) {
        const source = context.createBufferSource();
        const gain = context.createGain();
        source.buffer = buffer;
        gain.gain.value = volume / 100;
        source.connect(gain).connect(context.destination);
        source.start();
    }

    async function playPiano(event, preview) {
        const context = await audioForPlayback(preview);
        if (!context) return;
        const name = pianoClips[event] || pianoClips.move;
        if (!pianoBuffers.has(name)) {
            pianoBuffers.set(name, fetch('/assets/sounds/lichess-piano/' + name + '.mp3')
                .then(response => {
                    if (!response.ok) throw new Error('Could not load Lichess Piano.');
                    return response.arrayBuffer();
                })
                .then(data => context.decodeAudioData(data))
                .catch(error => { pianoBuffers.delete(name); throw error; }));
        }
        const buffer = await pianoBuffers.get(name);
        if (mode === 'lichess' && volume) playBuffer(context, buffer);
    }

    async function playClassic(event, preview) {
        const context = await audioForPlayback(preview);
        if (!context || !volume) return;
        for (const [pitch, tail, offset, length] of classicTones[event] ?? classicTones.move) {
            const start = context.currentTime + offset;
            const oscillator = context.createOscillator();
            const level = context.createGain();
            oscillator.type = 'triangle';
            oscillator.frequency.setValueAtTime(pitch, start);
            oscillator.frequency.exponentialRampToValueAtTime(tail, start + length);
            level.gain.setValueAtTime(0, start);
            level.gain.linearRampToValueAtTime(volume / 700, start + 0.008);
            level.gain.linearRampToValueAtTime(0, start + length);
            oscillator.connect(level).connect(context.destination);
            oscillator.start(start);
            oscillator.stop(start + length);
        }
    }

    function play(event, preview = false, outcome) {
        if (!volume || mode === 'muted') return Promise.resolve();
        if (mode === 'classic') return playClassic(event, preview);
        if (mode === 'lichess') return playPiano(outcome || event, preview);
        const clip = active.sounds[outcome] ?? active.sounds[event] ?? active.sounds.move;
        return clip ? playClip(clip, preview) : Promise.resolve();
    }

    function unlock() {
        if (mode !== 'muted' && typeof AudioContext === 'function') getAudio().resume().catch(() => {});
    }

    async function changeActive(nextMode, pack, message) {
        selectionChanged = true;
        mode = nextMode;
        active = pack;
        decoded = new WeakMap();
        updateSelection();
        try {
            await soundPreference({ mode, pack, volume });
            notice(message);
        } catch {
            notice('Local storage is unavailable. This sound choice will last for this tab.');
        }
    }

    function reviewPack(pack, allowPublish = true) {
        candidate = pack;
        candidateCanPublish = allowPublish;
        node('sound-review').hidden = false;
        node('sound-review-name').textContent = pack.name;
        node('sound-review-description').textContent = pack.description;
        node('sound-review-description').hidden = !pack.description;
        const save = node('save-sounds');
        if (exportUrl) URL.revokeObjectURL(exportUrl);
        exportUrl = URL.createObjectURL(new Blob([JSON.stringify(pack)], { type: SOUND_PACK_TYPE }));
        save.href = exportUrl;
        save.download = packFilename(pack.name);
        save.hidden = embedded;
        node('sound-previews').replaceChildren(...Object.entries(pack.sounds).map(([event, clip]) => {
            const preview = document.createElement('button');
            preview.type = 'button';
            preview.textContent = 'Preview ' + soundEvents[event].toLowerCase();
            preview.addEventListener('click', () => playClip(clip, true).catch(() => notice('This browser could not play that clip.')));
            return preview;
        }));
        setAccess();
        notice(embedded ? 'Use the website to export a local .pckchess file.' : '');
    }

    async function transfer(path, pack) {
        const headers = {};
        const token = getToken();
        if (token) headers.Authorization = 'Bearer ' + token;
        if (pack) headers['Content-Type'] = 'application/json';
        const response = await fetch(path, {
            headers, method: pack ? 'POST' : 'GET',
            body: pack ? JSON.stringify(pack) : undefined,
            signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) {
            const failure = await response.json().catch(() => null);
            const message = {
                401: 'Sign in with Discord again to publish a pack.',
                413: 'This sound pack is too large. Use up to 850 kB.',
                502: 'The sound pack service is restarting. Try again shortly.',
                503: 'The sound pack service is temporarily unavailable.',
            }[response.status];
            throw new Error(failure?.error || message || 'Sound pack request failed (HTTP ' + response.status + ').');
        }
        return pack ? response.json() : parsePack(await response.text());
    }

    function soundRows(items, owner, emptyText) {
        if (!items.length) {
            const empty = document.createElement('li');
            empty.textContent = emptyText;
            return [empty];
        }
        return items.map(item => {
            const row = document.createElement('li');
            const info = document.createElement('div');
            const title = document.createElement('strong');
            const author = document.createElement('small');
            title.textContent = item.name;
            author.textContent = item.author + (owner && !item.published ? ' · Unlisted' : '');
            info.append(title, author);
            if (item.description) {
                const description = document.createElement('small');
                description.textContent = item.description;
                info.append(description);
            }
            const actions = document.createElement('div');
            actions.className = 'person-actions';
            const path = '/api/sound-packs/' + item.id;
            const load = document.createElement('button');
            load.type = 'button';
            load.textContent = 'Preview and use';
            load.addEventListener('click', async () => {
                load.disabled = true;
                try {
                    reviewPack(await transfer(path), false);
                    node('sound-review-name').scrollIntoView({ block: 'nearest' });
                } catch (error) {
                    notice(error.message);
                } finally {
                    load.disabled = false;
                }
            });
            actions.append(load);
            if (!embedded) {
                const download = document.createElement('a');
                download.href = path;
                download.textContent = 'Download .pckchess';
                actions.append(download);
            }
            if (owner) {
                const toggle = document.createElement('button');
                toggle.type = 'button';
                toggle.textContent = item.published ? 'Unlist' : 'Publish again';
                toggle.addEventListener('click', async () => {
                    toggle.disabled = true;
                    try {
                        await api(path + '/visibility', { published: !item.published });
                        await Promise.all([loadCommunity(page.query), loadOwn()]);
                    } catch (error) {
                        notice(error.message);
                    } finally {
                        toggle.disabled = false;
                    }
                });
                actions.append(toggle);
            }
            row.append(info, actions);
            return row;
        });
    }

    async function loadCommunity(query = '', before) {
        const request = ++catalogRequest;
        const params = new URLSearchParams({ q: query });
        if (before) params.set('before', before);
        const status = node('community-sound-status');
        const retry = node('retry-sounds');
        status.textContent = 'Loading community packs…';
        retry.hidden = true;
        let data;
        try {
            data = await api('/api/sound-packs?' + params);
        } catch {
            if (request !== catalogRequest) return;
            ready = false;
            status.textContent = 'Could not load the community catalog.';
            retry.hidden = false;
            retry.onclick = () => loadCommunity(query, before);
            return;
        }
        if (request !== catalogRequest) return;
        ready = true;
        status.textContent = '';
        page = { next: data.next, query };
        const rows = soundRows(data.packs, false, 'No community sound packs found.');
        const list = node('community-sounds');
        if (before) list.append(...rows);
        else list.replaceChildren(...rows);
        node('more-sounds').hidden = !page.next;
    }

    async function loadOwn() {
        if (!isSignedIn()) return;
        const data = await api('/api/sound-packs/mine');
        node('owned-sounds').replaceChildren(...soundRows(data.packs, true, 'You have no community packs yet.'));
    }

    function setAccess() {
        node('publish-sounds').hidden = !isSignedIn() || !candidateCanPublish;
        node('my-sounds').hidden = !isSignedIn();
    }

    function activatePanel() {
        setAccess();
        if (!ready) {
            ready = true;
            loadCommunity().catch(error => notice(error.message));
        }
        loadOwn().catch(error => notice(error.message));
    }

    for (const [event, label] of Object.entries(soundEvents)) {
        const row = document.createElement('label');
        row.className = 'settings-row';
        row.textContent = label;
        const picker = document.createElement('input');
        picker.type = 'file';
        picker.name = event;
        picker.accept = '.wav,.ogg,.opus,.mp3,audio/wav,audio/ogg,audio/mpeg';
        row.append(picker);
        node('sound-inputs').append(row);
    }
    node('sound-import').addEventListener('change', async event => {
        const file = event.target.files[0];
        if (!file) return;
        try {
            if (file.size > MAX_PACK_BYTES) throw new Error('A .pckchess file must be under 850 kB.');
            reviewPack(parsePack(await file.text()));
        } catch (error) {
            notice(error.message);
        } finally {
            event.target.value = '';
        }
    });
    node('sound-builder').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const button = form.querySelector('button');
        button.disabled = true;
        try {
            const sounds = {};
            for (const key of Object.keys(soundEvents)) {
                const file = form.elements.namedItem(key).files[0];
                if (!file) continue;
                if (file.size > MAX_CLIP_BYTES) throw new Error(soundEvents[key] + ' must be under 150 kB.');
                const bytes = new Uint8Array(await file.arrayBuffer());
                sounds[key] = { type: audioMime(bytes), data: encodeClip(bytes) };
            }
            reviewPack(validatePack({ format: 'pckchess', version: 1, name: node('sound-name').value,
                description: node('sound-description').value, sounds }));
        } catch (error) {
            notice(error.message);
        } finally {
            button.disabled = false;
        }
    });
    node('use-sounds').addEventListener('click', () => {
        if (!candidate) return;
        changeActive('pack', candidate, 'Sound pack saved on this device.');
        unlock();
    });
    node('classic-sounds').addEventListener('click', () => {
        changeActive('classic', null, 'Classic sounds enabled.');
        unlock();
    });
    node('lichess-sounds').addEventListener('click', () => {
        changeActive('lichess', null, 'Lichess Piano enabled.');
        unlock();
    });
    node('preview-active-sounds').addEventListener('click', () => {
        void play('move', true).catch(() => notice('This browser could not play the selected sound.'));
    });
    node('clear-sounds').addEventListener('click', () => changeActive('muted', null, 'Sounds are off.'));
    node('sound-volume').addEventListener('input', event => {
        selectionChanged = true;
        volume = Number(event.target.value);
    });
    node('sound-volume').addEventListener('change', () => {
        soundPreference({ mode, pack: active, volume }).catch(() => notice('Volume saved for this tab.'));
    });
    node('publish-sounds').addEventListener('click', async event => {
        if (!candidate || !candidateCanPublish || !isSignedIn()) return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
            await transfer('/api/sound-packs', candidate);
            notice('Pack published. Players can find it in the community catalog.');
            await Promise.all([loadCommunity(), loadOwn().catch(() => {})]);
        } catch (error) {
            notice(error.message);
        } finally {
            button.disabled = false;
        }
    });
    node('sound-search').addEventListener('submit', event => {
        event.preventDefault();
        loadCommunity(node('sound-query').value.trim()).catch(error => notice(error.message));
    });
    node('more-sounds').addEventListener('click', () => {
        if (page.next) loadCommunity(page.query, page.next).catch(error => notice(error.message));
    });
    document.addEventListener('pointerdown', unlock, { passive: true });
    document.addEventListener('keydown', unlock);
    soundPreference().then(value => {
        if (!value || selectionChanged) return;
        active = value.pack ? validatePack(value.pack) : null;
        mode = active ? 'pack' : ['classic', 'lichess'].includes(value.mode) ? value.mode : 'muted';
        volume = value.volume ?? defaultVolume;
        updateSelection();
    }).catch(() => {});
    return {
        activatePanel,
        play(event, outcome) {
            void play(event, false, outcome).catch(() => {});
        },
    };
}

