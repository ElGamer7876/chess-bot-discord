const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder,
} = require('discord.js');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const site = new URL(process.env.CHESS_WEB_URL || 'https://chess.bot.j8.cl');
const idOption = command => command.addStringOption(option =>
    option.setName('id').setDescription('Game number').setRequired(true).setMaxLength(19));
const data = new SlashCommandBuilder()
    .setName('chess')
    .setDescription('Play and view chess games')
    .addSubcommand(command => command.setName('challenge').setDescription('Challenge another player')
        .addUserOption(option => option.setName('opponent').setDescription('Player to challenge').setRequired(true))
        .addStringOption(option => option.setName('pace').setDescription('Choose a preset or use custom minutes and increment')
            .addChoices(...['Bullet', 'Blitz', 'Rapid', 'Daily'].map(name => ({ name, value: name.toLowerCase() }))))
        .addIntegerOption(option => option.setName('minutes').setDescription('Starting time per player in minutes').setMinValue(1).setMaxValue(180))
        .addIntegerOption(option => option.setName('increment').setDescription('Seconds added per move').setMinValue(0).setMaxValue(60))
        .addBooleanOption(option => option.setName('rated').setDescription('Update each player’s Elo after the game')))
    .addSubcommand(command => idOption(command.setName('move').setDescription('Play a move'))
        .addStringOption(option => option.setName('move').setDescription('Example: Nf3, g1f3, or a7a8q').setRequired(true).setMaxLength(30)))
    .addSubcommand(command => idOption(command.setName('position').setDescription('View the board and whose turn it is')))
    .addSubcommand(command => idOption(command.setName('accept').setDescription('Accept a challenge')))
    .addSubcommand(command => idOption(command.setName('decline').setDescription('Decline a challenge')))
    .addSubcommand(command => idOption(command.setName('draw').setDescription('Offer or accept a draw')))
    .addSubcommand(command => idOption(command.setName('claim').setDescription('Claim a draw by repetition or the fifty-move rule')))
    .addSubcommand(command => idOption(command.setName('resign').setDescription('Resign from a game')))
    .addSubcommand(command => command.setName('profile').setDescription('Find your chess UID and ratings'))
    .addSubcommand(command => command.setName('status').setDescription('Check the service status'))
    .addSubcommand(command => command.setName('open').setDescription('Launch the chess Activity in Discord'))
    .addSubcommandGroup(group => {
        group.setName('friends').setDescription('Search for players and manage friends')
            .addSubcommand(command => command.setName('list').setDescription('Show your friends and pending requests'))
            .addSubcommand(command => command.setName('search').setDescription('Find a player')
                .addStringOption(option => option.setName('query').setDescription('Display name or chess UID').setRequired(true).setMaxLength(100)));
        for (const [name, label] of [['request', 'Send a friend request'], ['accept', 'Accept an incoming request'],
            ['remove', 'Remove a friend or dismiss a request']]) {
            group.addSubcommand(command => command.setName(name).setDescription(label)
                .addStringOption(option => option.setName('uid').setDescription('Player’s chess UID').setRequired(true).setMaxLength(19)));
        }
        return group;
    });

const operations = {
    challenge: 'challenge', move: 'move', position: 'view', accept: 'accept',
    decline: 'decline', draw: 'draw', claim: 'claim', resign: 'resign',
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
    if (game.status === 'cancelled') state = 'Challenge canceled';
    if (game.status === 'active') state = 'To move: ' + safeName(turn.name) +
        (game.history.length ? ' · Last move: ' + game.history.at(-1) : '');
    if (game.result) state = game.result + ' · ' + game.reason;
    const control = game.control;
    const playerLine = (side, color) => {
        const player = game[side];
        const after = game.ratings?.[side]?.after;
        const delta = after === undefined ? null : after - player.elo;
        const elo = control && player.elo !== undefined ?
            ' · ' + player.elo + (delta === null ? '' : ' → ' + after + ' (' + (delta >= 0 ? '+' : '') + delta + ')') : '';
        return safeName(player.name) + ' (' + color + ')' + elo + ' · ' + clock(game[side + 'Ms'], control?.days);
    };
    const content = [
        '**Game #' + game.id + '** · ' + state,
        ...(control ? [titleCase(control.category) + ' · ' + (control.days ?
            control.days + 'd per move' : control.minutes + '+' + control.increment) + ' · ' + (game.rated ? 'Rated' : 'Casual')] : []),
        playerLine('white', 'White'),
        playerLine('black', 'Black'),
        renderBoard(game.fen),
    ].join('\n');
    return { content, components, allowedMentions: noMentions };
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

    async function run(interaction) {
        const button = interaction.isButton();
        const command = button ? null : interaction.options.getSubcommand();
        const social = !button && interaction.options.getSubcommandGroup?.() === 'friends';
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
        else await interaction.deferReply({ flags: social || ['profile', 'status'].includes(command) ? MessageFlags.Ephemeral : undefined });
        try {
            if (social) {
                const result = await request('/api/bot/friends', {
                    actor: actor(interaction.user), operation: command,
                    query: interaction.options.getString('query'), uid: interaction.options.getString('uid'),
                });
                const relationships = { friend: 'Friend', incoming: 'Incoming request', outgoing: 'Request sent' };
                const content = Array.isArray(result) ? result.slice(0, 12).map(item =>
                    safeName(item.name) + ' · UID ' + item.uid +
                    (item.relationship ? ' · ' + relationships[item.relationship] : '')).join('\n') +
                    (result.length > 12 ? '\nSee more on the web board.' : '') : 'Friend list updated.';
                return await interaction.editReply({ content: content || 'No players found.', allowedMentions: noMentions });
            }
            if (command === 'profile') {
                const profile = await request('/api/bot/profile', { actor: actor(interaction.user) });
                const elo = profile.ratings?.map(item => titleCase(item.category) + ': **' + item.elo + '**').join(' · ');
                return await interaction.editReply('Your chess UID is **' + profile.uid + '**.' + (elo ? '\n' + elo : ''));
            }
            if (command === 'status') {
                const status = await request('/api/status');
                return await interaction.editReply('API: ' + labels[status.api] + '\nDatabase: ' +
                    labels[status.database] + '\nBot: ' + labels[status.bot] + '\n' + new URL('/status', site).href);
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
                if (preset && (minutes !== null || increment !== null)) throw new Error('Choose a preset or enter a custom clock.');
                Object.assign(payload, {
                    rival: actor(target), preset: preset ?? undefined, minutes: minutes ?? 10,
                    increment: increment ?? 5, rated: interaction.options.getBoolean('rated') ?? false,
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

    return { data, run, heartbeat };
}

module.exports = { setup };
