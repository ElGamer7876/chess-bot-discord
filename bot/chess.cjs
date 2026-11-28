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
        .addIntegerOption(option => option.setName('minutes').setDescription('Starting time per player in minutes').setMinValue(1).setMaxValue(180))
        .addIntegerOption(option => option.setName('increment').setDescription('Seconds added per move').setMinValue(0).setMaxValue(60)))
    .addSubcommand(command => idOption(command.setName('move').setDescription('Play a move'))
        .addStringOption(option => option.setName('move').setDescription('Example: Nf3, g1f3, or a7a8q').setRequired(true).setMaxLength(30)))
    .addSubcommand(command => idOption(command.setName('position').setDescription('View the board and whose turn it is')))
    .addSubcommand(command => idOption(command.setName('accept').setDescription('Accept a challenge')))
    .addSubcommand(command => idOption(command.setName('decline').setDescription('Decline a challenge')))
    .addSubcommand(command => idOption(command.setName('draw').setDescription('Offer or accept a draw')))
    .addSubcommand(command => idOption(command.setName('claim').setDescription('Claim a draw by repetition or the fifty-move rule')))
    .addSubcommand(command => idOption(command.setName('resign').setDescription('Resign from a game')))
    .addSubcommand(command => command.setName('profile').setDescription('Find your chess UID'))
    .addSubcommand(command => command.setName('status').setDescription('Check the service status'))
    .addSubcommand(command => command.setName('open').setDescription('Launch the chess Activity in Discord'));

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

function actor(user) {
    return { id: user.id, name: user.globalName || user.username };
}

function safeName(name) {
    return name.replace(/[\x00-\x1f`*_~|<>@]/g, '');
}

function clock(ms) {
    const sec = Math.ceil(ms / 1000);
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
    const content = [
        '**Game #' + game.id + '** · ' + state,
        safeName(game.white.name) + ' (White) · ' + clock(game.whiteMs),
        safeName(game.black.name) + ' (Black) · ' + clock(game.blackMs),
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
        else await interaction.deferReply({ flags: ['profile', 'status'].includes(command) ? MessageFlags.Ephemeral : undefined });
        try {
            if (command === 'profile') {
                const profile = await request('/api/bot/profile', { actor: actor(interaction.user) });
                return await interaction.editReply('Your chess UID is **' + profile.uid + '**.');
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
                Object.assign(payload, {
                    rival: actor(target), minutes: interaction.options.getInteger('minutes') ?? 10,
                    increment: interaction.options.getInteger('increment') ?? 5,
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
