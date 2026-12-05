const assert = require('node:assert/strict');
const { test } = require('node:test');
const { audioMime, encodeClip, decodeClip, parsePack, packFilename } = require('../public/sound-pack.mjs');

function playableWav() {
    const wav = Buffer.alloc(64);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16000, 24);
    wav.writeUInt32LE(32000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(wav.length - 44, 40);
    return wav;
}

test('a versioned WAV pack round-trips and produces a .pckchess filename', () => {
    const wav = playableWav();
    const clip = { type: audioMime(wav), data: encodeClip(wav) };
    const pack = { format: 'pckchess', version: 1, name: 'Quiet Moves', description: '', sounds: { move: clip } };
    assert.equal(clip.type, 'audio/wav');
    assert.deepEqual(Buffer.from(decodeClip(parsePack(JSON.stringify(pack)).sounds.move.data)), wav);
    assert.equal(packFilename(pack.name), 'quiet-moves.pckchess');
});

test('packs reject unknown events, external sources and mismatched audio types', () => {
    const pack = { format: 'pckchess', version: 1, name: 'Clicks' };
    assert.throws(() => parsePack(JSON.stringify({ ...pack, sounds: { unknown: {} } })), /unknown sound event/);
    assert.throws(() => parsePack(JSON.stringify({ ...pack, sounds: { move: { type: 'audio/wav', url: 'https://example.com/x' } } })), /valid clip/);
    assert.throws(() => parsePack(JSON.stringify({ ...pack, sounds: { move: { type: 'audio/ogg', data: encodeClip(playableWav()) } } })), /WAV, Ogg, or MP3/);
});

test('result-specific sounds survive pack import while older packs still work', () => {
    const clip = { type: 'audio/wav', data: encodeClip(playableWav()) };
    const pack = { format: 'pckchess', version: 1, name: 'Results', sounds: { end: clip, win: clip, loss: clip, draw: clip } };
    assert.deepEqual(Object.keys(parsePack(JSON.stringify(pack)).sounds), ['end', 'win', 'loss', 'draw']);
    assert.deepEqual(Object.keys(parsePack(JSON.stringify({ ...pack, sounds: { end: clip } })).sounds), ['end']);
});

