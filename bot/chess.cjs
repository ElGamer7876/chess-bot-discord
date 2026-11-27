const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder,
} = require('discord.js');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const site = new URL(process.env.CHESS_WEB_URL || 'https://chess.bot.j8.cl');
const idOption = command => command.addStringOption(option =>
    option.setName('id').setDescription('Número de partida').setRequired(true).setMaxLength(19));
const data = new SlashCommandBuilder()
    .setName('ajedrez')
    .setDescription('Juega y consulta partidas de ajedrez')
    .addSubcommand(command => command.setName('retar').setDescription('Reta a otro jugador')
        .addUserOption(option => option.setName('rival').setDescription('Jugador al que retar').setRequired(true))
        .addIntegerOption(option => option.setName('minutos').setDescription('Tiempo inicial por jugador').setMinValue(1).setMaxValue(180))
        .addIntegerOption(option => option.setName('incremento').setDescription('Segundos añadidos por jugada').setMinValue(0).setMaxValue(60)))
    .addSubcommand(command => idOption(command.setName('mover').setDescription('Juega una pieza'))
        .addStringOption(option => option.setName('jugada').setDescription('Ejemplo: Nf3, g1f3 o a7a8q').setRequired(true).setMaxLength(30)))
    .addSubcommand(command => idOption(command.setName('posicion').setDescription('Consulta el tablero y el turno')))
    .addSubcommand(command => idOption(command.setName('aceptar').setDescription('Acepta un reto')))
    .addSubcommand(command => idOption(command.setName('rechazar').setDescription('Rechaza un reto')))
    .addSubcommand(command => idOption(command.setName('tablas').setDescription('Ofrece o acepta tablas')))
    .addSubcommand(command => idOption(command.setName('reclamar').setDescription('Reclama tablas por repetición o 50 jugadas')))
    .addSubcommand(command => idOption(command.setName('rendirse').setDescription('Abandona la partida')))
    .addSubcommand(command => command.setName('perfil').setDescription('Consulta tu UID de ajedrez'))
    .addSubcommand(command => command.setName('estado').setDescription('Verifica el estado del servicio'))
    .addSubcommand(command => command.setName('abrir').setDescription('Abre la Actividad de ajedrez en Discord'));

const operations = {
    retar: 'challenge', mover: 'move', posicion: 'view', aceptar: 'accept',
    rechazar: 'decline', tablas: 'draw', reclamar: 'claim', rendirse: 'resign',
};
const labels = { operational: 'Disponible', unavailable: 'Sin conexión', unknown: 'Sin señal' };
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
    const link = new ButtonBuilder().setLabel('Tablero web')
        .setStyle(ButtonStyle.Link).setURL(new URL('/partidas/' + game.id, site).href);
    const components = [new ActionRowBuilder().addComponents(link)];
    if (game.status === 'pending') {
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('chess:accept:' + game.id).setLabel('Aceptar').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('chess:decline:' + game.id).setLabel('Rechazar').setStyle(ButtonStyle.Secondary),
        ));
    }
    const turn = game.turn === 'w' ? game.white : game.black;
    let state = 'Reto pendiente';
    if (game.status === 'cancelled') state = 'Reto cancelado';
    if (game.status === 'active') state = 'Turno de ' + safeName(turn.name) +
        (game.history.length ? ' · Última jugada: ' + game.history.at(-1) : '');
    if (game.result) state = game.result + ' · ' + game.reason;
    const content = [
        '**Partida #' + game.id + '** · ' + state,
        safeName(game.white.name) + ' (blancas) · ' + clock(game.whiteMs),
        safeName(game.black.name) + ' (negras) · ' + clock(game.blackMs),
        renderBoard(game.fen),
    ].join('\n');
    return { content, components, allowedMentions: noMentions };
}

function configuredSecret() {
    try {
        return readFileSync(join(__dirname, '.chess-bot-secret'), 'utf8').trim();
    } catch (error) {
        if (error.code !== 'ENOENT') console.error('No se pudo leer la configuración de la API de ajedrez:', error.code);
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
        if (!response.ok) throw new Error(result.error || 'La API no pudo completar la solicitud.');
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
        if (command === 'abrir' && typeof interaction.launchActivity === 'function') {
            try {
                await interaction.launchActivity();
            } catch {
                await interaction.reply({
                    content: 'Abre la Actividad desde el lanzador de Discord. Tablero web: ' + site.href,
                    flags: MessageFlags.Ephemeral,
                });
            }
            return;
        }
        if (command === 'abrir') {
            await interaction.reply({
                content: 'Abre la Actividad desde el lanzador de Discord. Tablero web: ' + site.href,
                flags: MessageFlags.Ephemeral,
            });
            return;
        }
        if (!secret) {
            await interaction.reply({ content: 'La conexión con el sitio está pendiente de configuración.', flags: MessageFlags.Ephemeral });
            return;
        }
        if (button) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        else await interaction.deferReply({ flags: ['perfil', 'estado'].includes(command) ? MessageFlags.Ephemeral : undefined });
        try {
            if (command === 'perfil') {
                const profile = await request('/api/bot/profile', { actor: actor(interaction.user) });
                return await interaction.editReply('Tu UID de ajedrez es **' + profile.uid + '**.');
            }
            if (command === 'estado') {
                const status = await request('/api/status');
                return await interaction.editReply('API: ' + labels[status.api] + '\nBase de datos: ' +
                    labels[status.database] + '\nBot: ' + labels[status.bot] + '\n' + new URL('/status', site).href);
            }
            const [, action, buttonId] = button ? interaction.customId.split(':') : [];
            const payload = {
                actor: actor(interaction.user), operation: button ? action : operations[command],
                id: button ? buttonId : interaction.options.getString('id'), requestId: interaction.id,
            };
            let target;
            if (command === 'retar') {
                target = interaction.options.getUser('rival', true);
                if (target.bot) throw new Error('Elige una persona como rival.');
                Object.assign(payload, {
                    rival: actor(target), minutes: interaction.options.getInteger('minutos') ?? 10,
                    increment: interaction.options.getInteger('incremento') ?? 5,
                });
            }
            if (command === 'mover') payload.move = interaction.options.getString('jugada', true);
            const game = await request('/api/bot/game', payload);
            const message = renderGame(game);
            if (target) {
                message.content = '<@' + target.id + '>\n' + message.content;
                message.allowedMentions = { ...noMentions, users: [target.id] };
            }
            if (button) {
                await interaction.message.edit(message).catch(() => {});
                return await interaction.editReply('Reto actualizado. ' + new URL('/partidas/' + game.id, site).href);
            }
            await interaction.editReply(message);
        } catch (error) {
            const message = error.name === 'TimeoutError' || error instanceof SyntaxError || error instanceof TypeError
                ? 'El sitio de ajedrez no respondió. Puedes volver a intentarlo.' : error.message;
            await interaction.editReply({ content: message, allowedMentions: noMentions }).catch(() => {});
        }
    }

    return { data, run, heartbeat };
}

module.exports = { setup };
