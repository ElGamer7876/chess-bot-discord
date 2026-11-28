# Chess Bot

Play chess using Discord commands, the Discord Activity, or the web board. The website, API, and PostgreSQL run on the VPS. Cinammon hosts the Discord bot. GitHub hosts the source code.

## Chess libraries

[chessops](https://github.com/niklasf/chessops) provides the rules and handles SAN, UCI, FEN, and PGN. The original project code is MIT-licensed. chessops is installed through npm and is licensed under GPL-3.0-or-later.

The default board uses [Chessground](https://github.com/lichess-org/chessground) and the styles shipped with its npm package. The client that integrates Chessground is distributed under GPL-3.0-or-later. See the exact versions in `package-lock.json` and the GPL text in `LICENSE.chessops.txt`. The green theme keeps the original board. Manrope comes from the VotaLaJugada project and its license is in `public/assets/Manrope-OFL.txt`.

## Development

1. Use Node.js 20.19 or later and a PostgreSQL database for this project.
2. Copy `.env.example` to `.env`. Set the variables and use separate random values for `SESSION_SECRET` and `CHESS_BOT_SECRET`.
3. Run `npm ci`, `npm run build`, `npm test`, and `npm start`. The server initializes its tables and listens on the configured `HOST` and `PORT`.

## Deployment

- Serve the website and API through an HTTPS proxy at `chess.bot.j8.cl`. Keep PostgreSQL and the Node port private.
- In Discord OAuth2, add `https://chess.bot.j8.cl/auth/callback`. Map the Activity root `/` to `chess.bot.j8.cl`.
- In Cinammon, place `bot/chess.cjs` beside the existing `index.js`. Run `node bot/integrate-existing.cjs index.js index.updated.js`, review the generated file, and use it as the startup file. Move any startup backup out of the root or give it a `.backup` extension.
- Configure the Discord token in Cinammon and the OAuth2 client secret on the VPS. Set the same `CHESS_BOT_SECRET` on both. Cinammon also accepts a local `.chess-bot-secret` file containing that value.
- Check `/status`, `/chess status`, the Activity, and a game between two accounts. Link the public Terms of Service and Privacy Policy in the Discord Developer Portal.
- The Privacy Policy page lets signed-in players delete their profile. The retained game record replaces their display name with an anonymized label.

Player UIDs and game numbers start at 1 and are shared by the bot, Activity, and website. PostgreSQL sequences may leave gaps after canceled transactions or concurrent requests.

Use `/chess challenge` in Discord, or challenge a player by UID in the Activity or on the website. Pending challenges appear in **My games**. The opponent can accept on the board or with `/chess accept`. Existing links to games remain valid.
