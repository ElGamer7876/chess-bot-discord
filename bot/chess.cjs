const {
    ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder,
    SlashCommandBuilder, TextInputBuilder, TextInputStyle,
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
const variantNames = {
    standard: 'Standard', chess960: 'Chess960', crazyhouse: 'Crazyhouse', kingofthehill: 'King of the Hill',
    '3check': 'Three-Check', giveaway: 'Giveaway (Antichess)', atomic: 'Atomic', horde: 'Horde', racingkings: 'Racing Kings',
    duck: 'Duck Chess', nocastling: 'No Castling', torpedo: 'Torpedo', sideways: 'Sideways Pawns',
    shatranj: 'Shatranj', chaturanga: 'Chaturanga', hoppelpoppel: 'Hoppel-Poppel',
};
const variantOption = option => option.setName('variant').setDescription('Choose a chess variant')
    .addChoices(...Object.entries(variantNames).map(([value, name]) => ({ name, value })));
const roomOption = command => command.addStringOption(option => option.setName('room')
    .setDescription('Room code or invitation link').setRequired(true).setMaxLength(160));
const teamClock = option => option.setName('clock').setDescription('Time per seat')
    .addChoices(...['3+2', '5+2', '10+5'].map(value => ({ name: value, value })));
const teamRated = option => option.setName('rated').setDescription('Update your rating in this mode');
const fourMode = option => option.setName('mode').setDescription('Choose the four-player rules')
    .addChoices({ name: 'Teams', value: 'teams' }, { name: 'Free-for-All', value: 'ffa' }, { name: 'Bughouse', value: 'bughouse' }, { name: 'Chaturaji', value: 'chaturaji' });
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
    .addSubcommand(command => command.setName('bot').setDescription('Play with a chess bot')
        .addStringOption(paceOption)
        .addStringOption(variantOption)
        .addBooleanOption(option => option.setName('rated').setDescription('Update your Elo against a matched opponent'))
        .addStringOption(option => option.setName('engine').setDescription('Alternative Duck Chess engine for casual games')
            .addChoices({ name: 'Fairy-Stockfish', value: 'fairy-stockfish' }))
        .addIntegerOption(option => option.setName('elo').setDescription('Custom Elo for a casual game').setMinValue(600).setMaxValue(3190))
        .addIntegerOption(option => option.setName('minelo').setDescription('Minimum Elo for a casual range').setMinValue(600).setMaxValue(3190))
        .addIntegerOption(option => option.setName('maxelo').setDescription('Maximum Elo for a casual range').setMinValue(600).setMaxValue(3190))
        .addStringOption(colorOption))
    .addSubcommand(command => command.setName('puzzles').setDescription('Open a new chess puzzle on the web or in the Activity'))
    .addSubcommand(command => command.setName('username').setDescription('Choose your required chess username')
        .addStringOption(option => option.setName('name').setDescription('3–24 letters, digits or underscores').setRequired(true).setMinLength(3).setMaxLength(24)))
    .addSubcommandGroup(group => group.setName('fourplayer').setDescription('Play four-player chess')
        .addSubcommand(command => command.setName('create').setDescription('Invite three players to a four-player game')
            .addStringOption(teamClock).addStringOption(fourMode).addBooleanOption(teamRated)
            .addBooleanOption(option => option.setName('listed').setDescription('List this room in the public lobby')))
        .addSubcommand(command => command.setName('play').setDescription('Find three other players without a room host')
            .addStringOption(teamClock).addStringOption(fourMode).addBooleanOption(teamRated))
        .addSubcommand(command => command.setName('bot').setDescription('Play four-player chess with three engine seats')
            .addStringOption(teamClock).addStringOption(fourMode).addBooleanOption(teamRated)
            .addIntegerOption(option => option.setName('elo').setDescription('Custom Elo for a casual game').setMinValue(600).setMaxValue(3190))
            .addIntegerOption(option => option.setName('minelo').setDescription('Minimum Elo for a casual range').setMinValue(600).setMaxValue(3190))
            .addIntegerOption(option => option.setName('maxelo').setDescription('Maximum Elo for a casual range').setMinValue(600).setMaxValue(3190)))
        .addSubcommand(command => roomOption(command.setName('join').setDescription('Take an open seat')))
        .addSubcommand(command => roomOption(command.setName('position').setDescription('View the board, turn and clocks')))
        .addSubcommand(command => roomOption(command.setName('leave').setDescription('Leave a waiting room')))
        .addSubcommand(command => roomOption(command.setName('resign').setDescription('Resign from the game')))
        .addSubcommand(command => roomOption(command.setName('move').setDescription('Move a piece using two squares'))
            .addStringOption(option => option.setName('from').setDescription('Starting square, e.g. d2').setRequired(true).setMaxLength(3))
            .addStringOption(option => option.setName('to').setDescription('Destination square, e.g. d4').setRequired(true).setMaxLength(3))
            .addStringOption(option => option.setName('promotion').setDescription('Piece to promote to')
                .addChoices(...[['Queen','q'], ['Rook','r'], ['Bishop','b'], ['Knight','n']].map(([name, value]) => ({ name, value })))))
        .addSubcommand(command => roomOption(command.setName('drop').setDescription('Drop a reserve piece on your Bughouse board'))
            .addStringOption(option => option.setName('piece').setDescription('Piece received from your teammate').setRequired(true)
                .addChoices(...[['Pawn','p'], ['Knight','n'], ['Bishop','b'], ['Rook','r'], ['Queen','q']].map(([name, value]) => ({ name, value }))))
            .addStringOption(option => option.setName('square').setDescription('Empty destination, e.g. f3').setRequired(true).setMaxLength(2))))
    .addSubcommand(command => command.setName('openchallenge').setDescription('Share an open challenge in this channel')
        .addStringOption(paceOption)
        .addBooleanOption(option => option.setName('rated').setDescription('Update Elo after the game'))
        .addStringOption(variantOption)
        .addBooleanOption(option => option.setName('listed').setDescription('List the invitation in the public web lobby'))
        .addStringOption(colorOption))
    .addSubcommand(command => idOption(command.setName('move').setDescription('Play a move'))
        .addStringOption(option => option.setName('move').setDescription('Example: Nf3, g1f3, a7a8q, N@f3 for a pocket drop, or e2e4@d5 in Duck Chess').setRequired(true).setMaxLength(30)))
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

const fourColors = ['Red', 'Blue', 'Yellow', 'Green'];
function fourRoomCode(input) {
    if (/^[a-f0-9]{32}$/.test(input)) return input;
    try {
        const url = new URL(input);
        const code = url.origin === site.origin && /^\/four-player\/([a-f0-9]{32})\/?$/.exec(url.pathname)?.[1];
        if (code) return code;
    } catch {
        // Invalid links receive the same validation message.
    }
    throw new Error('Enter a valid room code or Chess Bot invite link.');
}

function renderFourRoom(room) {
    const ffa = ['ffa', 'chaturaji'].includes(room.mode);
    const bughouse = room.mode === 'bughouse';
    const link = new ButtonBuilder().setLabel('Open board').setStyle(ButtonStyle.Link)
        .setURL(new URL('/four-player/' + room.code, site).href);
    const buttons = new ActionRowBuilder().addComponents(link);
    if (room.status === 'waiting' && !room.quick) buttons.addComponents(new ButtonBuilder().setLabel('Join game')
        .setStyle(ButtonStyle.Success).setCustomId('chess:room_join:' + room.code));
    if (room.status === 'active') buttons.addComponents(new ButtonBuilder().setLabel('Play move')
        .setStyle(ButtonStyle.Primary).setCustomId('chess:room_move:' + room.code));
    const status = room.status === 'active' ? (bughouse ? room.boards.map((board, index) =>
        (index === 0 ? 'A' : 'B') + ' · ' + fourColors[board.turn] + ' to move' + (board.check ? ' (check)' : '')).join(' | ') :
        fourColors[room.turn] + ' to move' + (room.checked === room.turn ? ' · In check' : '')) :
        room.status === 'waiting' ? room.seats.filter(Boolean).length + ' of 4 players ready' :
        room.status === 'cancelled' ? 'Cancelled · ' + room.reason :
        (room.winner == null ? 'Draw' : ffa ? fourColors[room.winner] + ' wins' :
            room.winner === 0 ? 'Red and Yellow win' : 'Blue and Green win') + ' · ' + room.reason;
    const seats = room.seats.map((seat, index) => {
        if (!seat) return fourColors[index] + ' · Open seat';
        const deadline = bughouse ? room.boards?.find(board => board.turn === index)?.openingDeadline :
            index === room.turn ? room.openingDeadline : null;
        const time = deadline ? deadline - room.serverTime : room.clocks[index];
        const score = ffa ? ' · ' + room.points[index].toLocaleString('en', { maximumFractionDigits: 1 }) + ' pts' : '';
        const change = room.ratings?.[index];
        const elo = change ? ' · ' + change.before + ' → ' + change.after :
            room.rated && seat.elo != null ? ' · ' + seat.elo + ' Elo' : '';
        return fourColors[index] + ' · ' + safeName(seat.name) + ' · ' + clock(Math.max(0, time)) + score + elo;
    });
    const lines = ['**4 Player Chess · ' + (bughouse ? 'Bughouse' : room.mode === 'chaturaji' ? 'Chaturaji' : ffa ? 'Free-for-All' : 'Teams') + ' · ' + room.control + ' · ' +
        (room.rated ? 'Rated' : 'Casual') + '**', status, ...seats];
    if (room.lastMove) lines.push('Last move: ' + (bughouse ? room.lastMove.san : room.lastMove.from + '–' + room.lastMove.to));
    for (const [index, board] of (room.boards || []).entries()) {
        lines.push('Board ' + (index === 0 ? 'A' : 'B') + ' reserves · White: ' + pocketLabel(board.pockets.white) +
            ' · Black: ' + pocketLabel(board.pockets.black));
    }
    lines.push('Room code: `' + room.code + '`');
    return { content: lines.join('\n'), components: [buttons], allowedMentions: noMentions };
}

function clock(ms, daily) {
    const sec = Math.ceil(ms / 1000);
    if (daily && sec >= 3600) return Math.floor(sec / 86400) + 'd ' + Math.floor(sec % 86400 / 3600) + 'h';
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}

function renderBoard(fen, duck) {
    const rows = fen.split(/[ \[]/, 1)[0].replaceAll('~', '').split('/').map((row, index) => {
        const squares = [...row].flatMap(piece => pieces[piece] || Array(Number(piece)).fill('·'));
        if (duck?.[1] === String(8 - index)) squares['abcdefgh'.indexOf(duck[0])] = '🦆';
        return (8 - index) + ' ' + squares.join(' ');
    });
    return ['```', ...rows, '  a b c d e f g h', '```'].join('\n');
}

function renderFourBoard(board) {
    const size = board.length === 64 ? 8 : 14;
    const rows = Array.from({ length: size }, (_, row) => {
        const y = size - 1 - row;
        const squares = Array.from({ length: size }, (_, x) => {
            if (size === 14 && (x < 3 || x > 10) && (y < 3 || y > 10)) return '  ';
            const piece = board[y * size + x];
            return piece ? (piece.dead ? 'x' : fourColors[piece.color][0]) + piece.role.toUpperCase() : '· ';
        });
        return String(y + 1).padStart(2) + ' ' + squares.join(' ');
    });
    return ['```', ...rows, '   ' + [...'abcdefghijklmn'.slice(0, size)].map(file => file + ' ').join(' '), '```'].join('\n');
}

function pocketLabel(pocket) {
    return Object.entries({ pawn: 'P', knight: 'N', bishop: 'B', rook: 'R', queen: 'Q' })
        .filter(([role]) => pocket[role]).map(([role, symbol]) => symbol + '×' + pocket[role]).join(' ') || 'empty';
}

function renderGame(game) {
    const link = new ButtonBuilder().setLabel('Open board')
        .setStyle(ButtonStyle.Link).setURL(new URL('/games/' + game.id, site).href);
    const components = [new ActionRowBuilder().addComponents(link)];
    components[0].addComponents(new ButtonBuilder().setLabel('Refresh board')
        .setStyle(ButtonStyle.Secondary).setCustomId('chess:view:' + game.id));
    if (game.status === 'active') components[0].addComponents(new ButtonBuilder().setLabel('Play move')
        .setStyle(ButtonStyle.Primary).setCustomId('chess:play_move:' + game.id));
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
        ...(game.variant && game.variant !== 'standard' ? [variantNames[game.variant]] : []),
        ...(game.remainingChecks ? ['Checks remaining · White ' + game.remainingChecks.white + ' · Black ' + game.remainingChecks.black] : []),
        ...(game.pockets ? ['Pocket · White: ' + pocketLabel(game.pockets.white) + ' · Black: ' + pocketLabel(game.pockets.black)] : []),
        ...(control?.untimed ? ['No clock · Casual'] : control ? [titleCase(control.category) + ' · ' + (control.days ?
            control.days + 'd per move' : control.minutes + '+' + control.increment) + ' · ' + (game.rated ? 'Rated' : 'Casual')] : []),
        playerLine('white', 'White'),
        playerLine('black', 'Black'),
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
    const timing = (challenge.variant && challenge.variant !== 'standard' ? variantNames[challenge.variant] + ' · ' : '') +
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

    async function attachBoards(message, boards) {
        if (!boards.length) return message;
        try {
            const files = await Promise.all(boards.map(async ({ title, ...board }, index) => {
                const response = await fetch(new URL('/api/bot/board-image', site), {
                    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
                    method: 'POST', body: JSON.stringify(board), signal: AbortSignal.timeout(4000),
                });
                if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) throw new Error('Board image unavailable');
                return new AttachmentBuilder(Buffer.from(await response.arrayBuffer()), {
                    name: 'chessboard-' + (index + 1) + '.png', description: title,
                });
            }));
            return { ...message, attachments: [], files };
        } catch {
            const lines = boards.map(position => position.fen ? renderBoard(position.fen, position.duck) : renderFourBoard(position.board));
            return { ...message, attachments: [], content: message.content + '\n' + lines.join('\n') };
        }
    }

    const picturedGame = game => attachBoards(renderGame(game), [{
        title: 'Game #' + game.id + ' chessboard', fen: game.fen, lastMove: game.lastMove, duck: game.duck,
    }]);

    const picturedRoom = room => attachBoards(renderFourRoom(room), room.boards ?
        room.boards.map((board, index) => ({ title: 'Bughouse board ' + (index === 0 ? 'A' : 'B'), fen: board.fen, lastMove: board.lastMove })) :
        room.board ? [{ title: 'Four-player chessboard', board: room.board, lastMove: [room.lastMove?.from, room.lastMove?.to] }] : []);

    async function playFromPicture(interaction, kind, id) {
        const room = kind === 'room_move';
        const customId = 'chess:modal:' + interaction.id;
        const field = new TextInputBuilder().setCustomId('move').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30)
            .setLabel('Move').setPlaceholder(room ? 'd2d4, a7a8q or N@f3 in Bughouse' : 'Nf3, e2e4 or e2e4@d5 in Duck Chess');
        const modal = new ModalBuilder().setCustomId(customId).setTitle('Play a chess move')
            .addComponents(new ActionRowBuilder().addComponents(field));
        await interaction.showModal(modal);
        const submit = await interaction.awaitModalSubmit({
            filter: candidate => candidate.customId === customId && candidate.user.id === interaction.user.id,
            time: 120_000,
        }).catch(() => null);
        if (!submit) return;
        await submit.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const move = submit.fields.getTextInputValue('move').trim();
            const actorData = actor(submit.user);
            if (!room) {
                const game = await request('/api/bot/game', { actor: actorData, operation: 'move', id, move, requestId: submit.id });
                await submit.editReply(await picturedGame(game));
                return;
            }
            const fileMove = /^([a-n](?:1[0-4]|[1-9]))[ -]?([a-n](?:1[0-4]|[1-9]))([qrbn])?$/i.exec(move);
            const current = await request('/api/bot/four-player/' + id, { actor: actorData, operation: 'position' });
            if (current.mode !== 'bughouse' && !fileMove) throw new Error('Enter two board squares, for example d2d4.');
            const payload = current.mode === 'bughouse' ? { move } : { from: fileMove[1].toLowerCase(),
                to: fileMove[2].toLowerCase(), promotion: fileMove[3]?.toLowerCase() };
            const updated = await request('/api/bot/four-player/' + id, { actor: actorData, operation: 'move', ...payload });
            await submit.editReply(await picturedRoom(updated));
        } catch (error) {
            await submit.editReply({ content: error.message, allowedMentions: noMentions });
        }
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

    async function deliverFourPlayerNotices(client) {
        const path = '/api/bot/notifications/four-player';
        const notices = await request(path, {});
        const labels = { teams: 'Teams', ffa: 'Free-for-All', bughouse: 'Bughouse', chaturaji: 'Chaturaji' };
        for (const notice of notices) {
            let disposition = 'done';
            try {
                const board = new ButtonBuilder().setLabel('Open board').setStyle(ButtonStyle.Link)
                    .setURL(new URL('/four-player/' + notice.code, site).href);
                await client.users.send(notice.discord_id, {
                    content: (labels[notice.mode] || 'Four-player chess') + ' has started.',
                    components: [new ActionRowBuilder().addComponents(board)], allowedMentions: noMentions,
                    nonce: createHash('sha256').update('four:' + notice.code + ':' + notice.uid).digest('hex').slice(0, 24),
                    enforceNonce: true,
                });
            } catch (error) {
                if (![50007, 10013].includes(Number(error.code))) disposition = 'retry';
            }
            await request(path + '/finish', { code: notice.code, uid: notice.uid, disposition }).catch(() => {});
        }
    }

    async function notify(client) {
        if (!secret || noticesInFlight) return;
        noticesInFlight = true;
        try {
            await Promise.allSettled([
                deliverNotices(client, '/api/bot/notifications'),
                deliverNotices(client, '/api/bot/notifications/daily'),
                deliverFourPlayerNotices(client),
            ]);
        } finally {
            noticesInFlight = false;
        }
    }

    async function run(interaction) {
        const button = interaction.isButton();
        const command = button ? null : interaction.options.getSubcommand();
        const group = button ? null : interaction.options.getSubcommandGroup?.();
        const social = group === 'friends';
        if (!group && command === 'puzzles') {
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
        const pictureMove = button && /^chess:(play_move|room_move):([a-f0-9]+)$/.exec(interaction.customId);
        if (pictureMove) return playFromPicture(interaction, pictureMove[1], pictureMove[2]);
        if (button) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        else {
            const privateRoom = group === 'fourplayer' && !(command === 'create' && interaction.options.getBoolean('listed') === true);
            const privateReply = privateRoom || social || ['profile', 'status', 'continue', 'username', 'position'].includes(command);
            await interaction.deferReply({ flags: privateReply ? MessageFlags.Ephemeral : undefined });
        }
        try {
            if (!group && command === 'username') {
                const account = await request('/api/bot/username', {
                    actor: actor(interaction.user), username: interaction.options.getString('name', true),
                });
                return await interaction.editReply('Your chess username is `@' + account.username + '`.');
            }
            const joinButton = button && interaction.customId.startsWith('chess:room_join:');
            if (group === 'fourplayer' || joinButton) {
                const player = actor(interaction.user);
                if (['create', 'play', 'bot'].includes(command)) {
                    const room = await request('/api/bot/four-player', {
                        actor: player, control: interaction.options.getString('clock') ?? '5+2', quick: command === 'play',
                        mode: interaction.options.getString('mode') ?? (command === 'bot' ? 'bughouse' : 'teams'),
                        bots: command === 'bot',
                        ...(command === 'bot' && {
                            customElo: interaction.options.getInteger('elo') ?? undefined,
                            minElo: interaction.options.getInteger('minelo') ?? undefined,
                            maxElo: interaction.options.getInteger('maxelo') ?? undefined,
                        }),
                        rated: interaction.options.getBoolean('rated') ?? false,
                        visibility: command === 'create' && interaction.options.getBoolean('listed') ? 'public' : 'private',
                    });
                    return await interaction.editReply(await picturedRoom(room));
                }
                const code = fourRoomCode(joinButton ? interaction.customId.split(':')[2] : interaction.options.getString('room', true));
                const payload = { actor: player, operation: joinButton ? 'join' : command };
                if (command === 'move') Object.assign(payload, {
                    from: interaction.options.getString('from', true).trim().toLowerCase(),
                    to: interaction.options.getString('to', true).trim().toLowerCase(),
                    promotion: interaction.options.getString('promotion') ?? undefined,
                });
                if (command === 'drop') Object.assign(payload, {
                    piece: interaction.options.getString('piece', true),
                    to: interaction.options.getString('square', true).trim().toLowerCase(),
                });
                const room = await request('/api/bot/four-player/' + code, payload);
                const message = await picturedRoom(room);
                if (joinButton) await interaction.message.edit(message).catch(() => {});
                return await interaction.editReply(message);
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
                    listed: interaction.options.getBoolean('listed') ?? false,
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
                const games = await request('/api/bot/continue', { actor: actor(interaction.user), includeFour: true });
                const names = { teams: 'Teams', ffa: 'Free-for-All', bughouse: 'Bughouse', chaturaji: 'Chaturaji' };
                const lines = games.slice(0, 8).map(game => game.fourPlayer ?
                    '[' + (names[game.mode] || 'Four-player') + '](' + new URL('/four-player/' + game.code, site).href + ') · ' +
                        game.control + ' · ' + (game.status === 'active' ? 'In progress' : 'Waiting') :
                    '[#' + game.id + '](' + new URL('/games/' + game.id, site).href + ') · ' +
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
                    variant: interaction.options.getString('variant') ?? 'standard',
                    rated: interaction.options.getBoolean('rated') ?? true,
                    color: interaction.options.getString('color') ?? 'random',
                    customElo: interaction.options.getInteger('elo') ?? undefined,
                    engine: interaction.options.getString('engine') ?? undefined,
                    minElo: interaction.options.getInteger('minelo') ?? undefined,
                    maxElo: interaction.options.getInteger('maxelo') ?? undefined,
                });
                return await interaction.editReply(await picturedGame(game));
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
            const message = await picturedGame(game);
            if (target) {
                message.content = '<@' + target.id + '>\n' + message.content;
                message.allowedMentions = { ...noMentions, users: [target.id] };
            }
            if (button) {
                await interaction.message.edit(message).catch(() => {});
                if (action === 'view') return await interaction.editReply(message);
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

