const fs = require('node:fs');

function integrate(source) {
    if (source.includes("require('./chess.cjs')")) return localize(source);
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const replacements = [
        [
            "const path = require('path');",
            "const path = require('path');\nconst { setup: setupChess } = require('./chess.cjs');",
        ],
        [
            '    const cfg = readConfig();',
            "    const cfg = readConfig();\n    const chess = setupChess(process.env.CHESS_BOT_SECRET || cfg.chess_api_secret);\n    COMANDOS.push(chess);",
        ],
        [
            "        client.user.setActivity('/ayuda', { type: ActivityType.Listening });",
            "        client.user.setActivity('/ayuda', { type: ActivityType.Listening });\n        void chess.heartbeat(true);",
        ],
        [
            "            if (guildId) await rest.put(Routes.applicationGuildCommands(client.user.id, guildId), { body });\n" +
                "            else await rest.put(Routes.applicationCommands(client.user.id), { body });",
            "            const route = guildId ? Routes.applicationGuildCommands(client.user.id, guildId) : Routes.applicationCommands(client.user.id);\n" +
                "            for (const command of body) await rest.post(route, { body: command });",
        ],
        [
            "    client.on('interactionCreate', async (i) => {\n        if (!i.isChatInputCommand()) return;",
            "    client.on('interactionCreate', async (i) => {\n" +
                "        if (i.isButton() && /^chess:(accept|decline):[1-9][0-9]*$/.test(i.customId)) {\n" +
                "            return chess.run(i).catch(error => console.error('Interacción de ajedrez:', error.message));\n" +
                "        }\n        if (!i.isChatInputCommand()) return;",
        ],
        [
            "    client.on('shardDisconnect', () => saveStatus({ connected: false, message: 'Desconectado, reconectando…' }));",
            "    client.on('shardDisconnect', () => {\n" +
                "        saveStatus({ connected: false, message: 'Desconectado, reconectando…' });\n" +
                "        void chess.heartbeat(false);\n    });\n" +
                "    setInterval(() => { void chess.heartbeat(client.isReady()); }, 30_000).unref();",
        ],
    ];
    let updated = source;
    for (const [before, after] of replacements) {
        const marker = before.replaceAll('\n', newline);
        if (updated.split(marker).length !== 2) throw new Error('El archivo de arranque no coincide con la plantilla revisada: ' + before);
        updated = updated.replace(marker, () => after.replaceAll('\n', newline));
    }
    return localize(updated);
}

function localize(source) {
    source = source.replace('^chess:(accept|decline):[1-9][0-9]*$', '^chess:(?:(accept|decline):[1-9][0-9]*|invite_(?:accept|cancel):[a-f0-9]{32})$');
    source = source.replace(/i\.isButton\(\) && \/\^chess:[^\/\r\n]+\/\.test\(i\.customId\)/,
        'i.isButton() && /^chess:(?:(?:accept|decline|play_move):[1-9][0-9]*|(?:invite_accept|invite_cancel|room_join|room_move):[a-f0-9]{32})$/.test(i.customId)');
    const replacements = [
        [".setName('ayuda')", ".setName('help')"],
        [".setActivity('/ayuda'", ".setActivity('/help'"],
        ['Comprueba que el bot responde', 'Check whether the bot is responding'],
        ['Información del bot', 'Bot information'],
        ['Lista de comandos', 'List available commands'],
        ['Pong. Latencia:', 'Pong. Latency:'],
        ["name: 'Servidores'", "name: 'Servers'"],
        ["name: 'Encendido'", "name: 'Uptime'"],
        ["name: 'Latencia'", "name: 'Latency'"],
        ['Alojado en Cinammon', 'Hosted on Cinammon'],
        ['Algo ha fallado con este comando.', 'This command could not be completed.'],
        ['Interacción de ajedrez:', 'Chess interaction:'],
    ];
    for (const [from, to] of replacements) source = source.replaceAll(from, to);

    const registration = '            for (const command of body) await rest.post(route, { body: command });';
    if (!source.includes('const oldChessCommands =')) {
        const newline = source.includes('\r\n') ? '\r\n' : '\n';
        source = source.replace(registration, () => [
            registration,
            "            const oldChessCommands = new Set(['ajedrez', 'ayuda']);",
            '            for (const command of await rest.get(route)) {',
            '                if (command.type !== 1 || !oldChessCommands.has(command.name)) continue;',
            '                const oldRoute = guildId',
            '                    ? Routes.applicationGuildCommand(client.user.id, guildId, command.id)',
            '                    : Routes.applicationCommand(client.user.id, command.id);',
            '                await rest.delete(oldRoute);',
            '            }',
            '            saveStatus({ registered_commands: body.map(command => command.name) });',
        ].join(newline));
    }
    const receipt = '            saveStatus({ registered_commands: body.map(command => command.name) });';
    if (source.includes(receipt)) {
        const newline = source.includes('\r\n') ? '\r\n' : '\n';
        source = source.replace(registration, () => [
            '            const globalRoute = Routes.applicationCommands(client.user.id);',
            '            let chessRegistration;',
            '            for (const command of body) {',
            '                const registered = await rest.post(route, { body: command });',
            "                if (command.name !== 'chess') continue;",
            '                chessRegistration = guildId ? await rest.post(globalRoute, { body: command }) : registered;',
            '            }',
        ].join(newline));
        source = source.replace(receipt, () => [
            '            saveStatus({',
            '                registered_commands: body.map(command => command.name),',
            '                chess_subcommands: chessRegistration?.options?.map(option => option.name),',
            '                chess_command_version: chessRegistration?.version,',
            '            });',
        ].join(newline));
    }
    const heartbeat = '    setInterval(() => { void chess.heartbeat(client.isReady()); }, 30_000).unref();';
    if (source.includes(heartbeat) && !source.includes('chess.notify(client)')) {
        const newline = source.includes('\r\n') ? '\r\n' : '\n';
        source = source.replace(heartbeat, heartbeat + newline +
            '    setInterval(() => { if (client.isReady()) void chess.notify(client); }, 5000).unref();');
    }
    return source;
}

if (require.main === module) {
    const input = process.argv[2];
    const output = process.argv[3];
    if (!input || !output) throw new Error('Usage: node integrate-existing.cjs index.js index.updated.js');
    fs.writeFileSync(output, integrate(fs.readFileSync(input, 'utf8')), { flag: 'wx' });
}

module.exports = { integrate };
