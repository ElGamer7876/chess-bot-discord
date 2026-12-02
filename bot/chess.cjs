const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder,
} = require('discord.js');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');

const site = new URL(process.env.CHESS_WEB_URL || 'https://chess.bot.j8.cl');
const idOption = command => command.addStringOption(option =>
    option.setName('id').setDescription('Game number').setRequired(true).setMaxLength(19));
const paceOption = option => option.setName('pace').setDescription('Choose a time control')
    .addChoices(...['Bullet', 'Blitz', 'Rapid', 'Daily'].map(name => ({ name, value: name.toLowerCase() })));
const colorOption = option => option.setName('color').setDescription('Your color in a casual game')
    .addChoices({ name: 'White', value: 'white' }, { name: 'Black', value: 'black' }, { name: 'Random', value: 'random' });
const variantOption = option => option.setName('variant').setDescription('Choose standard chess or casual Giveaway')
    .addChoices({ name: 'Standard', value: 'standard' }, { name: 'Giveaway', value: 'giveaway' });
const data = new SlashCommandBuilder()
    .setName('chess')
    .setDescription('Play and view chess games')
    .addSubcommand(command => command.setName('challenge').setDescription('Challenge another player')
        .addUserOption(option => option.setName('opponent').setDescription('Player to challenge').setRequired(true))
        .addStringOption(paceOption)
        .addIntegerOption(option => option.setName('minutes').setDescription('Starting time per player in minutes').setMinValue(1).setMaxValue(180))
        .addIntegerOption(option => option.setName('increment').setDescription('Seconds added per move').setMinValue(0).setMaxValue(60))
        .addIntegerOption(option => option.setName('days').setDescription('Days per move for a custom Daily game').setMinValue(1).setMaxValue(14))
        .addBooleanOption(option => option.setName('untimed').setDescription('Play a casual game without a clock'))
        .addBooleanOption(option => option.setName('rated').setDescription('Update each player’s Elo after the game'))
        .addStringOption(variantOption)
        .addStringOption(colorOption))
    .addSubcommand(command => command.setName('bot').setDescription('Play against Stockfish 19')
        .addStringOption(paceOption)
        .addBooleanOption(option => option.setName('rated').setDescription('Update your Elo against a matched opponent'))
        .addIntegerOption(option => option.setName('elo').setDescription('Custom Elo for a casual game').setMinValue(600).setMaxValue(3190))
        .addIntegerOption(option => option.setName('minelo').setDescription('Minimum Elo for a casual range').setMinValue(600).setMaxValue(3190))
        .addIntegerOption(option => option.setName('maxelo').setDescription('Maximum Elo for a casual range').setMinValue(600).setMaxValue(3190))
        .addStringOption(colorOption))
    .addSubcommand(command => command.setName('puzzles').setDescription('Open a new chess puzzle on the web or in the Activity'))
    .addSubcommand(command => command.setName('fourplayer').setDescription('Invite three players to a casual team game')
        .addStringOption(option => option.setName('clock').setDescription('Time per seat')
            .addChoices(...['3+2', '5+2', '10+5'].map(value => ({ name: value, value })))))
    .addSubcommand(command => command.setName('openchallenge').setDescription('Share an open challenge in this channel')
        .addStringOption(paceOption)
        .addBooleanOption(option => option.setName('rated').setDescription('Update Elo after the game'))
        .addStringOption(variantOption)
        .addStringOption(colorOption))
    .addSubcommand(command => idOption(command.setName('move').setDescription('Play a move'))
        .addStringOption(option => option.setName('move').setDescription('Example: Nf3, g1f3, or a7a8q').setRequired(true).setMaxLength(30)))
    .addSubcommand(command => idOption(command.setName('position').setDescription('View the board and whose turn it is')))
    .addSubcommand(command => idOption(command.setName('turn').setDescription('See the current turn, clocks, and last move')))
    .addSubcommand(command => idOption(command.setName('accept').setDescription('Accept a challenge')))
    .addSubcommand(command => idOption(command.setName('decline').setDescription('Decline a challenge')))
    .addSubcommand(command => idOption(command.setName('cancel').setDescription('Cancel a challenge you sent')))
    .addSubcommand(command => idOption(command.setName('draw').setDescription('Offer or accept a draw')))
    .addSubcommand(command => idOption(command.setName('declinedraw').setDescription('Decline your opponent’s draw offer')))
    .addSubcommand(command => idOption(command.setName('claim').setDescription('Claim a draw by repetition or the fifty-move rule')))
    .addSubcommand(command => idOption(command.setName('abort').setDescription('Abort before both players have moved')))
    .addSubcommand(command => idOption(command.setName('resign').setDescription('Resign from a game')))
    .addSubcommand(command => idOption(command.setName('rematch').setDescription('Challenge your previous opponent to another game')))
    .addSubcommand(command => command.setName('continue').setDescription('Find your active games and pending challenges'))
    .addSubcommand(command => command.setName('profile').setDescription('Find your chess UID and ratings'))
    .addSubcommand(command => command.setName('status').setDescription('Check the service status'))
    .addSubcommand(command => command.setName('open').setDescription('Launch the chess Activity in Discord'))
    .addSubcommandGroup(group => {
        group.setName('friends').setDescription('Search for players and manage friends')
            .addSubcommand(command => command.setName('list').setDescription('Show your friends and pending requests'))
            .addSubcommand(command => command.setName('search').setDescription('Find a player')
                .addStringOption(option => option.setName('query').setDescription('@username, display name or chess UID').setRequired(true).setMaxLength(100)));
        for (const [name, label] of [['request', 'Send a friend request'], ['accept', 'Accept an incoming request'],
            ['remove', 'Remove a friend or dismiss a request']]) {
            group.addSubcommand(command => command.setName(name).setDescription(label)
                .addStringOption(option => option.setName('uid').setDescription('Player’s chess UID').setRequired(true).setMaxLength(19)));
        }
        return group;
    });

const operations = {
    challenge: 'challenge', move: 'move', position: 'view', turn: 'view', accept: 'accept',
    decline: 'decline', cancel: 'cancel', draw: 'draw', declinedraw: 'reject_draw',
    claim: 'claim', abort: 'abort', resign: 'resign', rematch: 'rematch',
};
const labels = { operational: 'Operational', unavailable: 'Offline', unknown: 'No signal' };
const pieces = {
    K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
    k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
};
const noMentions = { parse: [], repliedUser: false };
const titleCase = name => name[0].toUpperCase() + name.slice(1);

function actor(user) {
    return { id: user.id, name: user.globalName || user.username };
}

function safeName(name) {
    return name.replace(/[\x00-\x1f\x7f`*_~|<>@\\\[\]()#]/g, '');
}

function clock(ms, daily) {
    const sec = Math.ceil(ms / 1000);
    if (daily && sec >= 3600) return Math.floor(sec / 86400) + 'd ' + Math.floor(sec % 86400 / 3600) + 'h';
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}

function renderBoard(fen) {
    const rows = fen.split(' ')[0].split('/').map((row, index) => {
        const squares = [...row].flatMap(piece => pieces[piece] || Array(Number(piece)).fill('·'));
        return (8 - index) + ' ' + squares.join(' ');
    });
    return ['```', ...rows, '  a b c d e f g h', '```'].join('\n');
}

function renderGame(game) {
    const link = new ButtonBuilder().setLabel('Open board')
        .setStyle(ButtonStyle.Link).setURL(new URL('/games/' + game.id, site).href);
    const components = [new ActionRowBuilder().addComponents(link)];
    if (game.status === 'pending') {
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('chess:accept:' + game.id).setLabel('Accept').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('chess:decline:' + game.id).setLabel('Decline').setStyle(ButtonStyle.Secondary),
        ));
    }
    const turn = game.turn === 'w' ? game.white : game.black;
    let state = 'Challenge pending';
    if (game.status === 'cancelled') state = {
        'opening timeout': 'Aborted: an opening move was not played',
        'challenge expired': 'Challenge expired',
    }[game.reason] || 'Game canceled';
    if (game.status === 'active') state = 'To move: ' + safeName(turn.name) +
        (game.history.length ? ' · Last move: ' + game.history.at(-1) : '');
    if (game.result) state = game.result + ' · ' + game.reason;
    const control = game.control;
    const playerLine = (side, color) => {
        const player = game[side];
        const after = game.ratings?.[side]?.after;
        const delta = after === undefined ? null : after - player.elo;
        const elo = control && !control.untimed && player.elo !== undefined ?
            ' · ' + player.elo + (delta === null ? '' : ' → ' + after + ' (' + (delta >= 0 ? '+' : '') + delta + ')') : '';
        const time = control?.untimed ? '' : ' · ' + clock(game[side + 'Ms'], control?.days);
        return safeName(player.name) + ' (' + color + ')' + elo + time;
    };
    const content = [
        '**Game #' + game.id + '** · ' + state,
        ...(game.variant === 'giveaway' ? ['Giveaway · Captures are mandatory'] : []),
        ...(control?.untimed ? ['No clock · Casual'] : control ? [titleCase(control.category) + ' · ' + (control.days ?
            control.days + 'd per move' : control.minutes + '+' + control.increment) + ' · ' + (game.rated ? 'Rated' : 'Casual')] : []),
        playerLine('white', 'White'),
        playerLine('black', 'Black'),
        renderBoard(game.fen),
    ].join('\n');
    return { content, components, allowedMentions: noMentions };
}

function renderOpenChallenge(challenge) {
    const { code, creator, status, control, rated, color, game } = challenge;
    const url = new URL(game ? '/games/' + game : '/challenge/' + code, site);
    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel(game ? 'Open game' : 'Open invitation').setStyle(ButtonStyle.Link).setURL(url.href));
    if (status === 'open') {
        buttons.addComponents(
            new ButtonBuilder().setCustomId('chess:invite_accept:' + code).setLabel('Accept').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('chess:invite_cancel:' + code).setLabel('Cancel').setStyle(ButtonStyle.Secondary));
    }
    const pace = control.days ? control.days + 'd per move' : control.minutes + '+' + control.increment;
    const timing = (challenge.variant === 'giveaway' ? 'Giveaway · ' : '') +
        (control.untimed ? 'No clock' : titleCase(control.category) + ' · ' + pace);
    const seat = color === 'random' ? 'Random colors' : safeName(creator) + ' plays ' + color;
    const message = game ? 'Game #' + game + ' has started.' : status === 'open' ?
        timing + ' · ' + (rated ? 'Rated' : 'Casual') + ' · ' + seat + ' · Expires <t:' +
            Math.floor(Date.parse(challenge.expiresAt) / 1000) + ':R>' : 'Challenge ' + status + '.';
    return { content: '**Open challenge by ' + safeName(creator) + '**\n' + message,
        components: [buttons], allowedMentions: noMentions };
}

function configuredSecret() {
    try {
        return readFileSync(join(__dirname, '.chess-bot-secret'), 'utf8').trim();
    } catch (error) {
        if (error.code !== 'ENOENT') console.error('Could not read the chess API configuration:', error.code);
        return '';
    }
}

function setup(secret = configuredSecret()) {
    let heartbeatInFlight = false;
    let noticesInFlight = false;

    async function request(path, payload) {
        const headers = payload ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret } : {};
        const response = await fetch(new URL(path, site), {
            headers, method: payload ? 'POST' : 'GET',
            body: payload ? JSON.stringify(payload) : undefined,
            signal: AbortSignal.timeout(8000),
        });
        if (response.status === 204) return null;
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'The API could not complete your request.');
        return result;
    }

    async function heartbeat(connected) {
        if (!secret || heartbeatInFlight) return;
        heartbeatInFlight = true;
        try {
            await request('/api/bot/heartbeat', { connected });
        } catch {
            // The next periodic heartbeat retries automatically.
        } finally {
            heartbeatInFlight = false;
        }
    }

    async function deliverNotices(client, path) {
        const notices = await request(path, {});
        for (const notice of notices) {
            let disposition = 'done';
            const { game, uid, discord_id: discordId, color, opponent, ply, kind, deadline } = notice;
            try {
                const board = new ButtonBuilder().setLabel('Open board').setStyle(ButtonStyle.Link)
                    .setURL(new URL('/games/' + game, site).href);
                const name = safeName(opponent);
                const end = 'Move by <t:' + Math.floor(Number(deadline) / 1000) + ':R>.';
                const content = !kind ? 'Game #' + game + ' has started. You play ' + titleCase(color) + ' against ' + name + '.' :
                    'Daily game #' + game + ' against ' + name + '. ' +
                    (kind === 'deadline' ? 'Your time is running out. ' : 'It’s your turn. ') + end;
                const key = kind ? [game, uid, ply, kind].join(':') : game + ':' + uid;
                await client.users.send(discordId, {
                    content, components: [new ActionRowBuilder().addComponents(board)], allowedMentions: noMentions,
                    nonce: createHash('sha256').update(key).digest('hex').slice(0, 24), enforceNonce: true,
                });
            } catch (error) {
                if (![50007, 10013].includes(Number(error.code))) disposition = 'retry';
            }
            await request(path + '/finish', { game, uid, ply, kind, disposition }).catch(() => {});
        }
    }

    async function notify(client) {
        if (!secret || noticesInFlight) return;
        noticesInFlight = true;
        try {
            await Promise.allSettled([
                deliverNotices(client, '/api/bot/notifications'),
                deliverNotices(client, '/api/bot/notifications/daily'),
            ]);
        } finally {
            noticesInFlight = false;
        }
    }

    async function run(interaction) {
        const button = interaction.isButton();
        const command = button ? null : interaction.options.getSubcommand();
        const social = !button && interaction.options.getSubcommandGroup?.() === 'friends';
        if (command === 'puzzles') {
            await interaction.reply({ content: 'Open Puzzles: ' + new URL('/puzzles', site).href, flags: MessageFlags.Ephemeral });
            return;
        }
        if (command === 'open' && typeof interaction.launchActivity === 'function') {
            try {
                await interaction.launchActivity();
            } catch {
                await interaction.reply({
                    content: 'Open the Activity from the Discord App Launcher. Web board: ' + site.href,
                    flags: MessageFlags.Ephemeral,
                });
            }
            return;
        }
        if (command === 'open') {
            await interaction.reply({
                content: 'Open the Activity from the Discord App Launcher. Web board: ' + site.href,
                flags: MessageFlags.Ephemeral,
            });
            return;
        }
        if (!secret) {
            await interaction.reply({ content: 'The website connection has not been configured.', flags: MessageFlags.Ephemeral });
            return;
        }
        if (button) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        else await interaction.deferReply({ flags: social || ['profile', 'status', 'continue'].includes(command) ? MessageFlags.Ephemeral : undefined });
        try {
            if (command === 'fourplayer') {
                const room = await request('/api/bot/four-player', {
                    actor: actor(interaction.user), control: interaction.options.getString('clock') ?? '5+2',
                });
                const url = new URL('/four-player/' + room.code, site);
                return await interaction.editReply({
                    content: '**4 Player Chess · Teams · ' + room.control + '**\nThree seats are open.',
                    components: [new ActionRowBuilder().addComponents(
                        new ButtonBuilder().setLabel('Open team game').setStyle(ButtonStyle.Link).setURL(url.href))],
                    allowedMentions: noMentions,
                });
            }
            if (command === 'openchallenge' || button && interaction.customId.startsWith('chess:invite_')) {
                const [, action, code] = button ? interaction.customId.split(':') : [];
                const payload = { actor: actor(interaction.user), code,
                    operation: button ? action.slice('invite_'.length) : 'create' };
                if (!button) Object.assign(payload, {
                    preset: interaction.options.getString('pace') ?? 'rapid', requestId: interaction.id,
                    rated: interaction.options.getBoolean('rated') ?? false,
                    color: interaction.options.getString('color') ?? 'random',
                    variant: interaction.options.getString('variant') ?? undefined,
                });
                const challenge = await request('/api/bot/open-challenge', payload);
                const message = renderOpenChallenge(challenge);
                if (!button) return await interaction.editReply(message);
                await interaction.message.edit(message).catch(() => {});
                return await interaction.editReply(challenge.game ? 'Your game has started: ' +
                    new URL('/games/' + challenge.game, site).href : 'The challenge was canceled.');
            }
            if (social) {
                const result = await request('/api/bot/friends', {
                    actor: actor(interaction.user), operation: command,
                    query: interaction.options.getString('query'), uid: interaction.options.getString('uid'),
                });
                const relationships = { friend: 'Friend', incoming: 'Incoming request', outgoing: 'Request sent' };
                const content = Array.isArray(result) ? result.slice(0, 12).map(item =>
                    safeName(item.name) + (item.username ? ' · `@' + item.username + '`' : '') + ' · UID ' + item.uid +
                    (item.relationship ? ' · ' + relationships[item.relationship] : '')).join('\n') +
                    (result.length > 12 ? '\nSee more on the web board.' : '') : 'Friend list updated.';
                return await interaction.editReply({ content: content || 'No players found.', allowedMentions: noMentions });
            }
            if (command === 'profile') {
                const profile = await request('/api/bot/profile', { actor: actor(interaction.user) });
                const elo = profile.ratings?.map(item => titleCase(item.category) + ': **' + item.elo + '**').join(' · ');
                const handle = profile.username ? '`@' + profile.username + '` · ' : '';
                return await interaction.editReply(handle + 'Chess UID **' + profile.uid + '**' + (elo ? '\n' + elo : ''));
            }
            if (command === 'continue') {
                const games = await request('/api/bot/continue', { actor: actor(interaction.user) });
                const lines = games.slice(0, 8).map(game => '[#' + game.id + '](' + new URL('/games/' + game.id, site).href + ') · ' +
                    safeName(game.white) + ' vs. ' + safeName(game.black) + ' · ' + (game.status === 'active' ? 'In progress' : 'Challenge'));
                if (games.length > 8) lines.push('[All games](' + new URL('/#my-games', site).href + ')');
                return await interaction.editReply({ content: lines.join('\n') || 'You have no games or challenges to continue.', allowedMentions: noMentions });
            }
            if (command === 'status') {
                const status = await request('/api/status');
                return await interaction.editReply('API: ' + labels[status.api] + '\nDatabase: ' +
                    labels[status.database] + '\nBot: ' + labels[status.bot] + '\n' + new URL('/status', site).href);
            }
            if (command === 'bot') {
                const game = await request('/api/bot/engine', {
                    actor: actor(interaction.user), preset: interaction.options.getString('pace') ?? 'rapid',
                    rated: interaction.options.getBoolean('rated') ?? true,
                    color: interaction.options.getString('color') ?? 'random',
                    customElo: interaction.options.getInteger('elo') ?? undefined,
                    minElo: interaction.options.getInteger('minelo') ?? undefined,
                    maxElo: interaction.options.getInteger('maxelo') ?? undefined,
                });
                return await interaction.editReply(renderGame(game));
            }
            const [, action, buttonId] = button ? interaction.customId.split(':') : [];
            const payload = {
                actor: actor(interaction.user), operation: button ? action : operations[command],
                id: button ? buttonId : interaction.options.getString('id'), requestId: interaction.id,
            };
            let target;
            if (command === 'challenge') {
                target = interaction.options.getUser('opponent', true);
                if (target.bot) throw new Error('Choose a human opponent.');
                const preset = interaction.options.getString('pace');
                const minutes = interaction.options.getInteger('minutes');
                const increment = interaction.options.getInteger('increment');
                const days = interaction.options.getInteger('days');
                const untimed = interaction.options.getBoolean('untimed') === true;
                const clockChoices = [!!preset, days !== null, untimed, minutes !== null || increment !== null];
                if (clockChoices.filter(Boolean).length > 1) throw new Error('Choose one time control.');
                const timing = untimed ? { untimed } : days !== null ? { days } :
                    preset ? { preset } : { minutes: minutes ?? 10, increment: increment ?? 5 };
                Object.assign(payload, {
                    ...timing, rival: actor(target), rated: interaction.options.getBoolean('rated') ?? false,
                    color: interaction.options.getString('color') ?? 'white',
                    variant: interaction.options.getString('variant') ?? undefined,
                });
            }
            if (command === 'move') payload.move = interaction.options.getString('move', true);
            const game = await request('/api/bot/game', payload);
            const message = renderGame(game);
            if (target) {
                message.content = '<@' + target.id + '>\n' + message.content;
                message.allowedMentions = { ...noMentions, users: [target.id] };
            }
            if (button) {
                await interaction.message.edit(message).catch(() => {});
                return await interaction.editReply('Challenge updated. ' + new URL('/games/' + game.id, site).href);
            }
            await interaction.editReply(message);
        } catch (error) {
            const message = error.name === 'TimeoutError' || error instanceof SyntaxError || error instanceof TypeError
                ? 'The chess website did not respond. Please try again.' : error.message;
            await interaction.editReply({ content: message, allowedMentions: noMentions }).catch(() => {});
        }
    }

    return { data, run, heartbeat, notify };
}

module.exports = { setup };
