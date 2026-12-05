# Chess Bot

Play chess using Discord commands, the Discord Activity, or the web board. The website, API, and PostgreSQL run on the VPS. Cinammon hosts the Discord bot. GitHub hosts the source code.

## Chess libraries

[chessops](https://github.com/niklasf/chessops) provides the rules and handles SAN, UCI, FEN, and PGN. The original project code and chessops are distributed under the GNU General Public License v3 or later. See `LICENSE` and `LICENSE.chessops.txt`.

The default board uses [Chessground](https://github.com/lichess-org/chessground). The green theme keeps the original board. The interface stylesheet adapts the lobby, game layout, clocks, header and colors from [Lila](https://github.com/lichess-org/lila/tree/d1b21d37a68ac425b376ebcf176e65170b3504d7/ui), copyright the Lila authors, under AGPL-3.0-or-later. Its license is in `public/assets/Lila-AGPL.txt`. Noto Sans by Google and Roboto by Christian Robertson are distributed under Apache-2.0. The corresponding source for this deployment is in this repository.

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

Use `/chess challenge` in Discord, or challenge a player by UID in the Activity or on the website. Direct challenges support a custom Daily clock of 1–14 days per move and casual games without a clock. Pending challenges and games you can continue appear in **My games**. The opponent can accept on the board or with `/chess accept`. New challenges expire after ten minutes, or one day for Daily and untimed challenges. Existing links to games remain valid.

Choose **Create a game** for a shareable invitation or use `/chess openchallenge` to post one in Discord. Public invitations appear under **Lobby** with the time control and rating. Private invitations are shared by link, and the resulting game is visible only to the players. Use **Challenge a friend** for a direct invitation. The first signed-in player to accept an open challenge starts the game.

Choose Bullet (1+0), Blitz (3+2), Rapid (10+5), Daily (one day for each move), or a custom live clock. Custom live clocks are classified using the [Lichess time-control thresholds](https://lichess.org/faq#time-controls). Each rating starts at 1500. Its K-factor is 80 for the first eight rated games in that category, 48 for the next twelve, and 32 afterward. Casual games and games created before ratings were introduced do not affect Elo.

The two-player catalog includes Standard, Chess960, Crazyhouse, King of the Hill, Three-Check, Giveaway (Antichess), Atomic, Horde, Racing Kings, Duck Chess, No Castling, Torpedo, and Sideways Pawns. Choose a variant for a direct challenge, a public or private invitation, or **Quick pairing**. Rated variants have their own Elo per time category. In Crazyhouse, play a pocket piece with the **Drop a piece** form or enter notation such as `N@f3`. In Duck Chess, move a piece and then choose the duck's square to complete the turn, or submit both actions together as `e2e4@d5`. A king capture ends the game immediately. Sideways pawn moves are recorded as coordinates such as `d4-c4`.

In 4 Player Chess, pick Teams or Free-for-All. Create a public or private room, or choose **Play** to join a separate matchmaking pool for that ruleset without a room host. Both flows support rated and casual games with 3+2, 5+2, and 10+5 clocks. The Discord equivalents are `/chess fourplayer create` and `/chess fourplayer play`, then `/chess fourplayer position` or `/chess fourplayer move`. The first move for each player has a 30-second deadline, then the match clocks run.

In Teams, Red and Yellow face Blue and Green. In Free-for-All, all other players are opponents. Points determine placement, and Free-for-All has its own ratings per clock. Pawns promote on the eighth rank, and gray pieces belonging to eliminated players still occupy squares but yield no points when captured.

Shatranj and Chaturanga use ferzes and alfils in place of queens and bishops. Both sets of rules use single-step pawns, ferz-only promotion, and a loss by stalemate. Shatranj also adjudicates a bare king. In Hoppel-Poppel, knights and bishops exchange their capture patterns and keep their normal quiet moves. All three modes support PGN export and interactive review.

Select **Bughouse** in 4 Player Chess to play on two boards. Captures supply your partner's reserve on the other board. You can drop a piece with the reserve controls, with notation like `N@f3`, or with `/chess fourplayer drop` in Discord. Each board has its own clocks, and the first unblockable checkmate or timeout decides the match. Bughouse has a separate rated pool and supports public, private, and quick-pairing rooms.

Choose **Play with bots** under Bughouse, or run `/chess fourplayer bot`, to start with three Fairy-Stockfish seats. Each bot gets the live position and reserves of its own board. The rules transfer captured pieces to the teammate's reserve. Rated bot rooms lock the engine and its target strength at creation and update the human player's Bughouse Elo when the game finishes.

**Play with bots** also supports Teams via the [4pChess engine](https://github.com/Anurag-Baundwal/4pchess/tree/ef2115fbb9689d614b0e9ab4c5ee2dace1300234) (MIT) and Free-for-All via the Stockfish-derived [4PC FFA engine](https://github.com/Anurag-Baundwal/4pc-ffa-engine/tree/5e329c85cc57988bbde98c4e45eeba6999997bf9) (GPLv3). Set `CHESS_TEAMS_ENGINE_PATH` and `CHESS_FFA_ENGINE_PATH` to the UCI binaries built with `make cli` and `make ffa_engine`, respectively. The server validates each move and maintains the clocks and points. In Discord, pass `mode:Teams` or `mode:Free-for-All` to `/chess fourplayer bot`. A rated room uses the player's current Elo for that mode and time control to set the engine's strength. The strength is an estimate based on search limits.

Chaturaji uses [Flutteraji](https://github.com/Foobork/flutteraji/tree/0dffadeef1d3644b72b85d3eb575ff612d841eec) (MIT) and its Gen 8 NNUE model. `engine/chaturaji-adapter.cpp` bridges its C API. Set `CHESS_CHATURAJI_ENGINE_PATH` and `CHESS_CHATURAJI_WEIGHTS_PATH` to the compiled adapter and weights; the defaults are `/srv/apps/chess-bot/engine/chaturaji` and `/srv/apps/chess-bot/engine/chaturaji.nnue`. The VPS build uses [SIMDe 0.8.2](https://github.com/simd-everywhere/simde/tree/v0.8.2) (MIT) to run without AVX; the server checks every returned move. Strength settings change search iterations and are estimates, not independently calibrated Elo. Ranked games always use Flutteraji.

To reproduce the portable build, check out those pinned versions, replace `#include <immintrin.h>` in Flutteraji's `engine/nnue.h` and `engine/nnue.cpp` with `#define SIMDE_ENABLE_NATIVE_ALIASES` followed by `#include "simde/x86/avx2.h"` and `#include "simde/x86/fma.h"`, then compile the adapter with Flutteraji's `api.cpp`, `board.cpp`, and `nnue.cpp`, including the Flutteraji `engine` and SIMDe root directories. Install the resulting executable and `nnue/checkpoints/gen8.nnue` at the paths above, together with both upstream license files.

After a four-player game finishes, sign in to review positions and ask the mode's engine for a move. Bughouse replays both boards and their shared capture history. Select board A or B for analysis. Older Free-for-All games with a forfeited player show the final position when earlier retirements were not recorded.

**Play with bot** and `/chess bot` accept a two-player variant. Standard and Chess960 use Stockfish 19. Duck Chess uses [WakWak v1.0.0](https://github.com/Silverrzz/wakwak/releases/tag/v1.0.0) (AGPL-3.0), with [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish) as a casual option when its Duck build is installed. Fairy-Stockfish supplies the other two-player variants when it advertises the corresponding UCI ruleset. The server fixes the engine when it creates a game. Rated games always use the variant's primary engine with the player's current Elo for that variant and time control. Engine strength is an estimate. A selected Elo or range keeps the game casual.

Set `CHESS_DUCK_ENGINE_PATH` to a WakWak UCI executable. The Linux release requires AVX2, or an emulator that provides it. For the optional Duck engine, build Fairy-Stockfish with `all=yes` and point `CHESS_FAIRY_DUCK_ENGINE_PATH` to that executable. `CHESS_FAIRY_ENGINE_PATH` configures Fairy-Stockfish for the other variants.

In Discord, position and move commands include an image of the board with the latest move highlighted. Use **Play move** beneath the image to enter a move without leaving Discord. Bughouse shows both boards and accepts a reserve drop such as `N@f3`.

Set a unique username in Settings or with `/chess username` before playing. You can look up players by `@username`. Your account UID stays the same. In **Analysis**, play from the starting board or import a PGN or FEN, then play or type alternative moves and download the resulting PGN. The move tree stays in your browser. When you ask Stockfish 19 to evaluate a standard position, only the selected position is sent to the server.

Find players by display name, `@username`, or UID under **Friends** or with `/chess friends search`. The recipient accepts the request in either client. Challenge a friend from their profile or enter an exact `@username` or UID in the lobby.

In **Settings → Privacy**, choose who can send direct challenges and rematches. The choice applies to the website, Activity, and Discord commands. Invitations already sent remain actionable until their deadline. Quick pairing uses the controls in its own panel.

Player profiles show per-category Elo and recent games at `/players/<uid>`. Signed-in players can edit their bio, display and game preferences, profile visibility, search visibility, and friend request preferences under **Settings**.

Classic sounds play for moves, captures, checks, and game endings after you interact with the page. **Settings → Sounds** lets you adjust the volume, mute sounds, or import and build `.pckchess` files for this device or the community catalog. Version 1 is UTF-8 JSON with `format: "pckchess"`, `version: 1`, a name, a description, and a `sounds` map. The supported keys are `move`, `capture`, `check`, `end`, and the optional result-specific sounds `win`, `loss`, and `draw`. Older packs remain compatible; when a result-specific sound is missing, `end` is used. Each value has a MIME `type` and base64 `data` for a WAV, Ogg, or MP3 clip up to 150 kB. The entire file is limited to 850 kB.

**Settings → Sounds → Use Lichess Piano** uses Enigmahack’s original, AGPL-licensed Lichess Piano set. See the [sound credits](public/assets/sounds/lichess-piano/CREDITS.txt).

**Quick pairing** matches players by time control and game type. Rated games assign colors at random. Casual players can request a color. Lobby counters count distinct human players in active games and current queue entries. In-game chat is shared only by the two players.

Install the official [Stockfish 19](https://github.com/official-stockfish/Stockfish/releases/tag/sf_19) binary at `/srv/apps/chess-bot/engine/stockfish` or set `CHESS_ENGINE_PATH`. The matched opponent targets your current category Elo. Choose a custom strength for an unrated game. Stockfish analyzes reviewed positions after a game finishes. The engine is GPL-3.0; the corresponding source is available from its release.

**Puzzles** starts with 1,000 distinct positions from the [Lichess Open Database](https://database.lichess.org/#puzzles), CC0. The application tracks previously served puzzles per account. When a player has seen the whole collection, it reports that the collection is complete.

In timed games the two opening moves use separate deadlines before the main clocks begin. Missing one of these deadlines aborts the game without changing Elo. Players can queue one premove in the Activity or web board. A game-start notice appears in the web interface and is sent by Discord DM when the player allows it and Discord accepts delivery.

Enable **Discord reminders for Daily moves and deadlines** under **Settings → Privacy** to get a DM when it is your turn and, if the turn is still pending, one hour before the deadline.

Use **Flip board** to change the viewing side. In **Settings → Game behavior**, choose whether to confirm moves played from the board in Daily games or in every game. Queued premoves still run automatically.

Use `/chess continue` to find active games and pending challenges, or `/chess turn` to see the turn, clocks and last move. Players can decline a draw and request a rematch from Discord or the board. Casual rematches reverse the previous colors. Rated rematches draw colors at random.

Fair play reports can be filed by participants in human games. The service keeps private engine-agreement signals from completed rated games for review. Set `FAIR_PLAY_REVIEWERS` to the comma-separated Discord IDs of authorized reviewers to expose `/api/fair-play/review` to those accounts.

**Chess TV** lists live human games between players with public profiles by time category. Anyone can follow the board, clocks, and move history. Spectators do not see the players’ chat.

The public **Leaderboard** shows up to 50 players by Elo for each time category. Players appear after completing a rated game if their profile is public. Integrations can read it without signing in at `GET /api/leaderboard?mode=blitz`.

In **Pairing options**, set the rated or casual mode and an optional opponent Elo range, then pick a time control. Each player’s range must allow the other player. Under **Play with bot**, specify a minimum and maximum Elo or use `/chess bot minelo:1200 maxelo:1800`. The engine picks a value from the range once per game and that game is casual.

Signed-in players can open another player’s profile to see their record against that opponent by time category and review up to ten recent matchups.

**Review** opens a FEN position or a PGN game, including its variations. Paste the text or choose a local file of up to 128 KB. The browser processes imports without uploading them.

