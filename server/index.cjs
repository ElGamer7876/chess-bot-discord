const express = require('express');
const { join } = require('node:path');
const { randomBytes, createHmac, timingSafeEqual } = require('node:crypto');
const { db, initialize, player, changeGame, readGame, recentGames, ratings, leaderboard, expireGames,
    accountSettings, updateSettings, publicProfile, friends, pendingFriends, findPlayers, changeFriend, removeProfile, setUsername } = require('./store.cjs');
const { GameError } = require('./game.mjs');
const { SOUND_PACK_TYPE, MAX_PACK_BYTES, parsePack, validatePack, packFilename } = require('../public/sound-pack.mjs');
const { listSoundPacks, soundPack, publishSoundPack, setSoundPackVisibility } = require('./sounds.cjs');
const { lobbyCounts, lobbyAction } = require('./lobby.cjs');
const { readChat, postChat } = require('./chat.cjs');
const { engineAvailable, engineStatus, botGame, playEngineTurn, analyzeGame, analyzePosition } = require('./engine.mjs');
const { nextPuzzle, tryPuzzle } = require('./puzzles.mjs');
const { webNotices, readNotice, leaseDiscordNotices, finishDiscordNotice, leaseFourPlayerNotices, finishFourPlayerNotice } = require('./notifications.cjs');
const { leaseDailyNotices, finishDailyNotice } = require('./daily-notices.cjs');
const { reportFairPlay, scanFairPlayGame, fairPlayReview } = require('./fair-play.mjs');
const { liveGames, liveFourPlayerGames } = require('./tv.cjs');
const { createOpenChallenge, openChallenge, changeOpenChallenge, listedChallenges } = require('./open-challenges.cjs');
const { createFourPlayer, fourPlayerRoom, listFourPlayer, fourPlayerCounts, recentFourPlayer, matchFourPlayer, playBughouseEngineTurn, playFourPlayerEngineTurn, reviewFourPlayerRoom } =
    require('./four-player.cjs');
const { fourPlayerEngineAvailable } = require('./four-player-engine.cjs');
const { renderBoardImage } = require('./board-image.cjs');

const app = express();
const root = join(__dirname, '..', 'public');
const origin = new URL(process.env.PUBLIC_ORIGIN || 'https://chess.bot.j8.cl');
const clientId = process.env.DISCORD_CLIENT_ID || '1316515282549866578';
const clientSecret = process.env.DISCORD_CLIENT_SECRET;
const botSecret = process.env.CHESS_BOT_SECRET;
const sessionSecret = process.env.SESSION_SECRET;
const production = origin.protocol === 'https:';
const redirectUri = new URL('/auth/callback', origin).href;
const cookieOptions = { httpOnly: true, secure: production, sameSite: 'lax', path: '/' };
const upstream = 'https://discord.com/api/v10';
const sessionDuration = 8 * 60 * 60 * 1000;

function equal(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string' || !right) return false;
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && timingSafeEqual(a, b);
}

function cookie(req, name) {
    return req.headers.cookie?.split(';').map(value => value.trim())
        .find(value => value.startsWith(name + '='))?.slice(name.length + 1);
}

function sign(payload) {
    return createHmac('sha256', sessionSecret).update(payload).digest('base64url');
}

function createSession(user) {
    const payload = Buffer.from(JSON.stringify({ user, expires: Date.now() + sessionDuration })).toString('base64url');
    return payload + '.' + sign(payload);
}

function session(req) {
    if (!sessionSecret) return null;
    const value = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1] || cookie(req, 'chess_session');
    if (!value || value.length > 2048) return null;
    const [payload, signature, extra] = value.split('.');
    if (extra || !equal(signature, sign(payload))) return null;
    try {
        const data = JSON.parse(Buffer.from(payload, 'base64url'));
        return data.expires > Date.now() && data.user?.uid ? data.user : null;
    } catch {
        return null;
    }
}

async function requireSession(req) {
    const user = session(req);
    if (!user) throw new GameError('Sign in with Discord to play.', 401);
    const { rows } = await db.query('SELECT name, username FROM players WHERE discord_id = $1 AND uid = $2', [user.id, user.uid]);
    if (!rows[0]) throw new GameError('Sign in with Discord again.', 401);
    return { ...user, ...rows[0] };
}

function requireUsername(user) {
    if (!user.username) throw new GameError('Choose a chess username in Settings or with /chess username before playing.', 409);
    return user;
}

async function webPlayer(req) {
    return requireUsername(await requireSession(req));
}

async function botPlayer(actor) {
    return requireUsername(await player(db, actor));
}

async function optionalSession(req) {
    if (!session(req)) return null;
    return requireSession(req).catch(error => {
        if (error.status !== 401) throw error;
        return null;
    });
}

function identity(discord) {
    return { id: discord.id, name: discord.global_name || discord.username };
}

async function authorize(code, redirect) {
    if (!clientSecret || !sessionSecret) throw new GameError('Sign-in is not configured yet.', 503);
    if (typeof code !== 'string' || !code.length || code.length > 1024) {
        throw new GameError('Discord did not return a valid code.');
    }
    const body = new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code,
    });
    if (redirect) body.set('redirect_uri', redirectUri);
    const exchange = await fetch(upstream + '/oauth2/token', { method: 'POST', body, signal: AbortSignal.timeout(10000) });
    if (!exchange.ok) throw new GameError('Discord could not validate this session.', 401);
    const { access_token: accessToken } = await exchange.json();
    const profile = await fetch(upstream + '/users/@me', {
        headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(10000),
    });
    if (!profile.ok) throw new GameError('Discord could not confirm your identity.', 401);
    const user = identity(await profile.json());
    const account = await player(db, user);
    return { accessToken, token: createSession({ id: user.id, uid: account.uid }), profile: account };
}

const asyncRoute = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);

app.disable('x-powered-by');
app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors https://discord.com https://*.discord.com https://discordapp.com https://*.discordapp.com https://*.discordsays.com");
    if (req.path.startsWith('/api/') || req.path.startsWith('/auth/')) res.set('Cache-Control', 'no-store');
    next();
});
app.post('/api/sound-packs',
    express.json({ limit: MAX_PACK_BYTES }),
    express.raw({ type: SOUND_PACK_TYPE, limit: MAX_PACK_BYTES }), asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    if (!Buffer.isBuffer(req.body) && !req.is('application/json')) throw new GameError('Upload a .pckchess file.');
    let pack;
    try {
        pack = Buffer.isBuffer(req.body) ?
            parsePack(new TextDecoder('utf-8', { fatal: true }).decode(req.body)) : validatePack(req.body);
    } catch (error) {
        throw new GameError(error.message);
    }
    res.status(201).json(await publishSoundPack(user.uid, pack));
}));
app.use(express.json({ limit: '12kb' }));

app.get('/auth/login', (req, res) => {
    const state = randomBytes(32).toString('base64url');
    res.cookie('chess_state', state, { ...cookieOptions, maxAge: 10 * 60 * 1000 });
    res.cookie('chess_return', safeReturn(req.query.next), { ...cookieOptions, maxAge: 10 * 60 * 1000 });
    const query = new URLSearchParams({
        client_id: clientId, response_type: 'code', scope: 'identify', redirect_uri: redirectUri, state,
    });
    res.redirect('https://discord.com/oauth2/authorize?' + query);
});

app.get('/auth/callback', asyncRoute(async (req, res) => {
    if (!equal(req.query.state, cookie(req, 'chess_state'))) throw new GameError('Your Discord session has expired.', 401);
    res.clearCookie('chess_state', cookieOptions);
    res.clearCookie('chess_return', cookieOptions);
    const auth = await authorize(req.query.code, true);
    res.cookie('chess_session', auth.token, { ...cookieOptions, maxAge: sessionDuration });
    let returnPath = '';
    try { returnPath = decodeURIComponent(cookie(req, 'chess_return') || ''); } catch { /* Use the home page. */ }
    res.redirect(safeReturn(returnPath));
}));

function safeReturn(path) {
    if (['/privacy', '/settings', '/friends', '/puzzles', '/tv', '/leaderboard', '/review', '/four-player', '/four-player#chaturaji'].includes(path)) return path;
    return typeof path === 'string' && (/^\/(?:games|partidas|players)\/[1-9][0-9]{0,18}$/.test(path) ||
        /^\/@[a-z0-9_]{3,24}\/?$/i.test(path) || /^\/(?:challenge|four-player)\/[a-f0-9]{32}$/.test(path)) ? path : '/';
}

app.get('/api/config', (_req, res) => res.json({ clientId }));
app.get('/api/tv', asyncRoute(async (req, res) => res.json(await liveGames(req.query.mode))));
app.get('/api/tv/four-player', asyncRoute(async (_req, res) => res.json(await liveFourPlayerGames())));
app.get('/api/leaderboard', asyncRoute(async (req, res) => res.json(await leaderboard(req.query.mode, req.query.variant))));
app.get('/api/lobby', asyncRoute(async (req, res) => res.json({ modes: await lobbyCounts(req.query.variant), engine: engineAvailable(req.query.variant) })));
app.get('/api/engine/status', (req, res) => res.json(req.query.variant === 'chaturaji' ? {
    available: fourPlayerEngineAvailable('chaturaji'), primary: { id: 'flutteraji', name: 'Flutteraji' }, alternatives: [],
} : engineStatus(req.query.variant)));
app.post('/api/four-player', asyncRoute(async (req, res) => {
    res.status(201).json(await createFourPlayer(await webPlayer(req), req.body || {}));
}));
app.get('/api/four-player', asyncRoute(async (_req, res) => res.json(await listFourPlayer())));
app.get('/api/four-player/counts', asyncRoute(async (req, res) => res.json({ modes: await fourPlayerCounts(req.query.mode) })));
app.get('/api/me/four-player', asyncRoute(async (req, res) => res.json(await recentFourPlayer((await requireSession(req)).uid))));
app.post('/api/four-player/quick', asyncRoute(async (req, res) => {
    res.json(await matchFourPlayer(await webPlayer(req), req.body || {}));
}));
app.get('/api/four-player/:code/review', asyncRoute(async (req, res) => {
    res.json(await reviewFourPlayerRoom(req.params.code, await requireSession(req), req.query));
}));
app.get('/api/four-player/:code', asyncRoute(async (req, res) => {
    res.json(await fourPlayerRoom(req.params.code, await optionalSession(req)));
}));
app.post('/api/four-player/:code', asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    if (!['leave', 'resign'].includes(req.body?.operation)) requireUsername(user);
    res.json(await fourPlayerRoom(req.params.code, user, req.body || {}));
}));
app.post('/api/lobby', asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    if (req.body?.action === 'join') requireUsername(user);
    res.json(await lobbyAction(user.uid, req.body || {}));
}));
app.post('/api/engine/game', asyncRoute(async (req, res) => {
    res.status(201).json(await botGame(await webPlayer(req), req.body || {}));
}));
app.post('/api/puzzles/next', asyncRoute(async (req, res) => {
    res.json(await nextPuzzle((await webPlayer(req)).uid, req.body?.difficulty));
}));
app.post('/api/puzzles/:id/move', asyncRoute(async (req, res) => {
    res.json(await tryPuzzle((await webPlayer(req)).uid, req.params.id, req.body?.move));
}));
app.post('/api/activity/session', asyncRoute(async (req, res) => res.json(await authorize(req.body?.code, false))));
app.get('/api/me', asyncRoute(async (req, res) => res.json(await player(db, await requireSession(req)))));
app.post('/api/me/username', asyncRoute(async (req, res) => {
    res.json(await setUsername((await requireSession(req)).uid, req.body?.username));
}));
app.get('/api/me/game-notifications', asyncRoute(async (req, res) => {
    res.json(await webNotices((await requireSession(req)).uid));
}));
app.post('/api/me/game-notifications/:id', asyncRoute(async (req, res) => {
    await readNotice((await requireSession(req)).uid, req.params.id);
    res.json({ read: true });
}));
app.get('/api/me/four-player-notifications', asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    const { rows } = await db.query(`SELECT n.code, r.state->>'mode' AS mode FROM four_player_notifications n
        JOIN four_player_rooms r ON r.code = n.code
        WHERE n.uid = $1 AND n.read_at IS NULL AND r.state->>'status' = 'active'
            AND n.created_at >= now() - interval '1 day'
        ORDER BY n.created_at LIMIT 5`, [user.uid]);
    res.json(rows);
}));
app.post('/api/me/four-player-notifications/:code', asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    if (!/^[a-f0-9]{32}$/.test(req.params.code)) throw new GameError('Room not found.', 404);
    await db.query('UPDATE four_player_notifications SET read_at = now() WHERE code = $1 AND uid = $2',
        [req.params.code, user.uid]);
    res.json({ read: true });
}));
app.get('/api/fair-play/review', asyncRoute(async (req, res) => {
    res.json(await fairPlayReview((await requireSession(req)).id));
}));
app.get('/api/me/ratings', asyncRoute(async (req, res) => {
    res.json(await ratings((await requireSession(req)).uid, req.query.variant));
}));
app.get('/api/me/settings', asyncRoute(async (req, res) => {
    res.json(await accountSettings((await requireSession(req)).uid));
}));
app.post('/api/me/settings', asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    if (!req.is('application/json')) throw new GameError('Send valid settings.');
    res.json(await updateSettings(user.uid, req.body));
}));
app.get('/api/friends', asyncRoute(async (req, res) => {
    res.json(await friends((await requireSession(req)).uid));
}));
app.get('/api/friends/pending', asyncRoute(async (req, res) => {
    res.json(await pendingFriends((await requireSession(req)).uid));
}));
app.get('/api/players', asyncRoute(async (req, res) => {
    res.json(await findPlayers((await requireSession(req)).uid, req.query.q));
}));
app.get('/api/players/:uid', asyncRoute(async (req, res) => {
    res.json(await publicProfile(req.params.uid, (await optionalSession(req))?.uid));
}));
app.post('/api/friends/:uid', asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    if (!req.is('application/json')) throw new GameError('Send a valid friendship action.');
    await changeFriend(user.uid, req.params.uid, req.body?.operation);
    res.json({ updated: true });
}));
app.get('/api/sound-packs', asyncRoute(async (req, res) => {
    res.json(await listSoundPacks({ query: req.query.q, before: req.query.before }));
}));
app.get('/api/sound-packs/mine', asyncRoute(async (req, res) => {
    res.json(await listSoundPacks({ owner: (await requireSession(req)).uid }));
}));
app.get('/api/sound-packs/:id', asyncRoute(async (req, res) => {
    const manifest = await soundPack(req.params.id, (await optionalSession(req))?.uid);
    res.attachment(packFilename(manifest.name)).set('Content-Type', SOUND_PACK_TYPE).send(JSON.stringify(manifest));
}));
app.post('/api/sound-packs/:id/visibility', asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    if (!req.is('application/json')) throw new GameError('Send valid sound pack settings.');
    await setSoundPackVisibility(user.uid, req.params.id, req.body?.published);
    res.json({ updated: true });
}));
app.post('/api/me/delete', asyncRoute(async (req, res) => {
    if (!req.is('application/json') || req.get('origin') !== origin.origin || req.body?.confirm !== true) {
        throw new GameError('Confirm deletion from this website.', 403);
    }
    await removeProfile(await requireSession(req));
    res.clearCookie('chess_session', cookieOptions);
    res.json({ deleted: true });
}));
app.get('/api/games', asyncRoute(async (req, res) => {
    res.json(await recentGames((await requireSession(req)).uid));
}));
app.post('/api/games', asyncRoute(async (req, res) => {
    const user = await webPlayer(req);
    const opponent = req.body?.opponent ?? req.body?.rivalUid;
    if (!req.is('application/json') || typeof opponent !== 'string') throw new GameError('Enter your opponent’s @username or UID.');
    let rivalUid = opponent.trim();
    if (rivalUid.startsWith('@')) {
        const [player] = await findPlayers(user.uid, rivalUid);
        if (!player || player.username?.toLowerCase() !== rivalUid.slice(1).toLowerCase()) {
            throw new GameError('No player found with that username.', 404);
        }
        rivalUid = player.uid;
    }
    const { minutes, increment, days, untimed, preset, rated, color, requestId, variant } = req.body;
    res.status(201).json(await changeGame(user, { operation: 'challenge', rivalUid, minutes, increment, days, untimed, preset, rated, color, requestId, variant }));
}));
app.get('/api/open-challenges', asyncRoute(async (_req, res) => res.json(await listedChallenges())));
app.post('/api/open-challenges', asyncRoute(async (req, res) => {
    if (!req.is('application/json') || !req.body) throw new GameError('Enter a time control.');
    res.status(201).json(await createOpenChallenge(await webPlayer(req), req.body));
}));
app.get('/api/open-challenges/:code', asyncRoute(async (req, res) => {
    const challenge = await openChallenge(req.params.code, (await optionalSession(req))?.uid);
    res.json({ ...challenge, shareUrl: new URL('/challenge/' + challenge.code, origin).href });
}));
app.post('/api/open-challenges/:code', asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    if (req.body?.operation === 'accept') requireUsername(user);
    res.json(await changeOpenChallenge(user, req.params.code, req.body?.operation));
}));
app.get('/api/games/:id/chat', asyncRoute(async (req, res) => res.json(await readChat(req.params.id, (await requireSession(req)).uid))));
app.post('/api/games/:id/chat', asyncRoute(async (req, res) => {
    const user = await requireSession(req);
    await postChat(req.params.id, user.uid, req.body?.message);
    res.json({ sent: true });
}));
app.get('/api/games/:id/analysis', asyncRoute(async (req, res) => {
    res.json(await analyzeGame(req.params.id, (await requireSession(req)).uid, req.query.ply));
}));
app.post('/api/analysis/position', asyncRoute(async (req, res) => {
    await requireSession(req);
    res.json(await analyzePosition(req.body?.fen, req.body?.variant, req.body?.duck));
}));
app.post('/api/games/:id/fair-play', asyncRoute(async (req, res) => {
    await reportFairPlay(req.params.id, (await requireSession(req)).uid, req.body?.reason);
    res.json({ reported: true });
}));
app.get('/api/games/:id', asyncRoute(async (req, res) => {
    res.json(await readGame(req.params.id, (await optionalSession(req))?.uid));
}));
app.post('/api/games/:id', asyncRoute(async (req, res) => {
    if (!req.is('application/json') || !req.body || req.body.operation === 'challenge') {
        throw new GameError('Invalid game action.');
    }
    const user = await requireSession(req);
    if (['accept', 'move', 'rematch'].includes(req.body.operation)) requireUsername(user);
    res.json(await changeGame(user, req.body, req.params.id));
}));

app.use('/api/bot', (req, res, next) => {
    if (!equal(req.headers.authorization, botSecret && 'Bearer ' + botSecret)) {
        return res.status(401).json({ error: 'Access denied.' });
    }
    next();
});
app.post('/api/bot/board-image', asyncRoute(async (req, res) => {
    const png = await renderBoardImage(req.body);
    res.set('Cache-Control', 'no-store').type('png').send(png);
}));
app.post('/api/bot/profile', asyncRoute(async (req, res) => {
    const profile = await player(db, req.body?.actor);
    res.json({ ...profile, ratings: await ratings(profile.uid) });
}));
app.post('/api/bot/username', asyncRoute(async (req, res) => {
    const account = await player(db, req.body?.actor);
    res.json(await setUsername(account.uid, req.body?.username));
}));
app.post('/api/bot/four-player', asyncRoute(async (req, res) => {
    const { actor, quick, ...config } = req.body || {};
    const user = await botPlayer(actor);
    if (quick === true) return res.json(await matchFourPlayer(user, config));
    res.status(201).json(await createFourPlayer(user, config));
}));
app.post('/api/bot/four-player/:code', asyncRoute(async (req, res) => {
    const { actor, ...input } = req.body || {};
    const account = await player(db, actor);
    const viewing = input.operation === 'position';
    if (!viewing && !['leave', 'resign'].includes(input.operation)) requireUsername(account);
    res.json(await fourPlayerRoom(req.params.code, account, viewing ? undefined : input));
}));
app.post('/api/bot/engine', asyncRoute(async (req, res) => {
    const { actor, ...config } = req.body || {};
    if (typeof actor?.name !== 'string') throw new GameError('Invalid Discord identity.');
    res.json(await botGame(await botPlayer(actor), config));
}));
app.post('/api/bot/continue', asyncRoute(async (req, res) => {
    const profile = await player(db, req.body?.actor);
    const [games, rooms] = await Promise.all([recentGames(profile.uid),
        req.body?.includeFour === true ? recentFourPlayer(profile.uid) : []]);
    res.json([...games.filter(game => game.status === 'active' || game.status === 'pending'),
        ...rooms.filter(room => room.status === 'active' || room.status === 'waiting').map(room => ({ ...room, fourPlayer: true }))]);
}));
app.post('/api/bot/notifications', asyncRoute(async (_req, res) => res.json(await leaseDiscordNotices())));
app.post('/api/bot/notifications/finish', asyncRoute(async (req, res) => {
    await finishDiscordNotice(req.body);
    res.sendStatus(204);
}));
app.post('/api/bot/notifications/daily', asyncRoute(async (_req, res) => res.json(await leaseDailyNotices())));
app.post('/api/bot/notifications/daily/finish', asyncRoute(async (req, res) => {
    await finishDailyNotice(req.body);
    res.sendStatus(204);
}));
app.post('/api/bot/notifications/four-player', asyncRoute(async (_req, res) => res.json(await leaseFourPlayerNotices())));
app.post('/api/bot/notifications/four-player/finish', asyncRoute(async (req, res) => {
    await finishFourPlayerNotice(req.body);
    res.sendStatus(204);
}));
app.post('/api/bot/friends', asyncRoute(async (req, res) => {
    const { actor, operation, uid, query } = req.body || {};
    if (typeof actor?.name !== 'string') throw new GameError('Invalid Discord identity.');
    const profile = await player(db, actor);
    if (operation === 'list') return res.json(await friends(profile.uid));
    if (operation === 'search') return res.json(await findPlayers(profile.uid, query));
    await changeFriend(profile.uid, uid, operation);
    res.json({ updated: true });
}));
app.post('/api/bot/game', asyncRoute(async (req, res) => {
    const { actor, id, ...input } = req.body || {};
    if (typeof actor?.name !== 'string') throw new GameError('Invalid Discord identity.');
    if (input.operation === 'view') {
        const profile = await player(db, actor);
        return res.json(await readGame(id, profile.uid));
    }
    if (['challenge', 'accept', 'move', 'rematch'].includes(input.operation)) await botPlayer(actor);
    if (input.operation === 'challenge') return res.json(await changeGame(actor, input));
    res.json(await changeGame(actor, input, id));
}));
app.post('/api/bot/open-challenge', asyncRoute(async (req, res) => {
    const { actor, operation, code, ...input } = req.body || {};
    if (typeof actor?.name !== 'string') throw new GameError('Invalid Discord identity.');
    if (operation === 'create' || operation === 'accept') await botPlayer(actor);
    if (operation === 'create') return res.status(201).json(await createOpenChallenge(actor, input));
    res.json(await changeOpenChallenge(actor, code, operation));
}));
app.post('/api/bot/heartbeat', asyncRoute(async (req, res) => {
    if (typeof req.body?.connected !== 'boolean') throw new GameError('Invalid status.');
    await db.query(`INSERT INTO service_heartbeats (service, connected) VALUES ('discord', $1)
        ON CONFLICT (service) DO UPDATE SET connected = excluded.connected, observed_at = now()`, [req.body.connected]);
    res.sendStatus(204);
}));
app.get('/api/status', asyncRoute(async (_req, res) => {
    let database = 'operational';
    let bot = 'unknown';
    let observedAt = null;
    try {
        const { rows } = await db.query(`SELECT connected, observed_at, now() - observed_at < interval '90 seconds' AS fresh
            FROM service_heartbeats WHERE service = 'discord'`);
        if (rows[0]) {
            observedAt = rows[0].observed_at;
            bot = rows[0].fresh && rows[0].connected ? 'operational' : 'unavailable';
        }
    } catch {
        database = 'unavailable';
    }
    res.json({ api: 'operational', database, bot, observedAt, checkedAt: new Date().toISOString() });
}));

app.get(['/games/:id', '/partidas/:id', '/settings', '/friends', '/players/:uid', '/@:username', '/puzzles', '/tv', '/leaderboard', '/review', '/challenge/:code'], (_req, res) => res.sendFile(join(root, 'index.html')));
app.get('/status', (_req, res) => res.sendFile(join(root, 'index.html')));
app.get(['/four-player', '/four-player/:code'], (_req, res) => res.sendFile(join(root, 'index.html')));
app.get(['/terms', '/terminos'], (_req, res) => res.sendFile(join(root, 'terminos.html')));
app.get(['/conditions', '/condiciones'], (_req, res) => res.sendFile(join(root, 'condiciones.html')));
app.get('/privacy', (_req, res) => res.sendFile(join(root, 'privacy.html')));
app.use(express.static(root));
app.use((error, _req, res, _next) => {
    const status = Number.isInteger(error.status) && error.status >= 400 ? error.status : 500;
    if (status >= 500) console.error(error.message);
    res.status(status).json({ error: error instanceof GameError ? error.message : 'The service could not complete your request.' });
});

if (require.main === module) {
    app.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1');
    const sweep = async () => {
        await expireGames().catch(error => console.error('Clock check:', error.message));
        setTimeout(sweep, 2000).unref();
    };
    const engineTick = async () => {
        await playEngineTurn().catch(error => console.error('Engine turn:', error.message));
        await playBughouseEngineTurn().catch(error => console.error('Bughouse engine turn:', error.message));
        await playFourPlayerEngineTurn().catch(error => console.error('Four-player engine turn:', error.message));
        setTimeout(engineTick, 400).unref();
    };
    const fairPlayTick = async () => {
        await scanFairPlayGame().catch(error => console.error('Fair play scan:', error.message));
        setTimeout(fairPlayTick, 6000).unref();
    };
    const prepare = () => initialize().then(() => { void sweep(); void engineTick(); void fairPlayTick(); }).catch(error => {
        console.error('PostgreSQL is unavailable:', error.message);
        setTimeout(prepare, 15000).unref();
    });
    prepare();
}

module.exports = app;
