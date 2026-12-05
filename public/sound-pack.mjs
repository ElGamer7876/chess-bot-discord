export const SOUND_PACK_TYPE = 'application/vnd.chess.sound-pack+json';
export const MAX_PACK_BYTES = 850_000;
export const MAX_CLIP_BYTES = 150_000;
export const soundEvents = { move: 'Move', capture: 'Capture', check: 'Check', end: 'Game end',
    win: 'Victory', loss: 'Defeat', draw: 'Draw' };

export function audioMime(bytes) {
    const text = (offset, size) => String.fromCharCode(...bytes.subarray(offset, offset + size));
    if (bytes.length >= 44 && text(0, 4) === 'RIFF' && text(8, 4) === 'WAVE') return 'audio/wav';
    if (bytes.length >= 32 && text(0, 4) === 'OggS' && bytes[4] === 0) return 'audio/ogg';
    if (bytes.length >= 16 && (text(0, 3) === 'ID3' ||
        (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 6) !== 0))) return 'audio/mpeg';
    return null;
}

export function decodeClip(encoded) {
    return Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
}

export function encodeClip(bytes) {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
}

export function validatePack(pack) {
    const { format, version, name, description, sounds } = pack || {};
    if (format !== 'pckchess' || version !== 1) throw new Error('This is not a .pckchess version 1 file.');
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[\u0000-\u001f]/u.test(name)) {
        throw new Error('Enter a pack name of up to 80 characters.');
    }
    if (description !== undefined && (typeof description !== 'string' || description.length > 300 || description.includes('\0'))) {
        throw new Error('Use up to 300 characters for the description.');
    }
    if (!sounds || typeof sounds !== 'object' || Array.isArray(sounds) ||
        Object.keys(sounds).some(event => !Object.hasOwn(soundEvents, event))) {
        throw new Error('The pack contains an unknown sound event.');
    }
    const clips = {};
    for (const event of Object.keys(soundEvents)) {
        if (!Object.hasOwn(sounds, event)) continue;
        const clip = sounds[event];
        if (!clip || typeof clip.data !== 'string' || clip.data.length > Math.ceil(MAX_CLIP_BYTES / 3) * 4 ||
            clip.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clip.data)) {
            throw new Error(soundEvents[event] + ' must contain a valid clip under 150 kB.');
        }
        const bytes = decodeClip(clip.data);
        const mime = audioMime(bytes);
        if (!mime || mime !== clip.type || bytes.length > MAX_CLIP_BYTES) {
            throw new Error(soundEvents[event] + ' must be a WAV, Ogg, or MP3 file under 150 kB.');
        }
        clips[event] = { type: mime, data: clip.data };
    }
    if (!Object.keys(clips).length) throw new Error('Add at least one sound.');
    return { format, version, name: name.trim(), description: description?.trim() || '', sounds: clips };
}

export function parsePack(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_PACK_BYTES) {
        throw new Error('A .pckchess file must be under 850 kB.');
    }
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        throw new Error('Could not read this .pckchess file.');
    }
    return validatePack(value);
}

export function packFilename(name) {
    return (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'sounds') + '.pckchess';
}

