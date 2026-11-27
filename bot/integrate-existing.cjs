const fs = require('node:fs');

function integrate(source) {
    if (source.includes("require('./chess.cjs')")) return source;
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
            "        client.user.setActivity('/ajedrez', { type: ActivityType.Playing });\n        void chess.heartbeat(true);",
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
    return updated;
}

if (require.main === module) {
    const input = process.argv[2];
    const output = process.argv[3];
    if (!input || !output) throw new Error('Uso: node integrate-existing.cjs index.js index.updated.js');
    fs.writeFileSync(output, integrate(fs.readFileSync(input, 'utf8')), { flag: 'wx' });
}

module.exports = { integrate };
