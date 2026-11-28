# Chess Bot

Partidas de ajedrez para la aplicación de Discord existente, la Actividad y el tablero web. La web y la API comparten PostgreSQL en el VPS. Cinammon ejecuta el adaptador Node.js dentro del bot que ya está instalado.

GitHub aloja el código fuente. Puedes clonarlo con `git clone https://github.com/ElGamer7876/chess-bot-discord.git`. El sitio y la API se ejecutan en el VPS. El bot se ejecuta en Cinammon.

## Componentes de ajedrez

Las reglas, los movimientos en SAN y UCI, el FEN y la exportación PGN usan [chessops](https://github.com/niklasf/chessops), la biblioteca que también usa el [cliente de ejemplo de Lichess](https://github.com/lichess-org/api-demo). El código original del proyecto conserva la licencia MIT. chessops se instala por separado con npm y se distribuye bajo GPL-3.0-or-later. Su texto de licencia está en `LICENSE.chessops.txt`.

El tablero predeterminado usa [Chessground](https://github.com/lichess-org/chessground), con los estilos publicados en su paquete npm. El cliente que integra Chessground se distribuye bajo GPL-3.0-or-later. Consulta el código del proyecto en este repositorio, la versión exacta de la biblioteca en `package-lock.json` y el texto GPL en `LICENSE.chessops.txt`. El tema verde conserva el tablero anterior. La tipografía Manrope se reutilizó desde VotaLaJugada y su licencia OFL está en `public/assets/Manrope-OFL.txt`.

## Desarrollo

1. Usa Node.js 20.19 o posterior y una base de datos PostgreSQL propia del proyecto.
2. Copia `.env.example` a `.env` y configura las variables. Usa valores aleatorios distintos para `SESSION_SECRET` y `CHESS_BOT_SECRET`.
3. Ejecuta `npm ci`, `npm run build`, `npm test` y `npm start`. El servidor crea las tablas al arrancar y escucha en la dirección indicada por `HOST` y `PORT`.

## Despliegue

- Publica el servicio del VPS detrás de un proxy HTTPS en `chess.bot.j8.cl`. Conserva PostgreSQL y el puerto de Node en la red privada.
- En OAuth2 de la aplicación existente, agrega `https://chess.bot.j8.cl/auth/callback`. En las asignaciones de la Actividad, asigna `/` a `chess.bot.j8.cl`.
- En Cinammon, coloca `bot/chess.cjs` junto a `index.js`. Genera una copia del arranque actual con `node bot/integrate-existing.cjs index.js index.updated.js`, revísala y úsala como el nuevo `index.js`. Retira la copia `index.updated.js` del directorio de arranque o guárdala con extensión `.backup`. El adaptador conserva el cliente y los comandos existentes, y añade `/ajedrez`.
- Define `CHESS_BOT_SECRET` con el mismo valor en los dos servicios. En Cinammon, el adaptador también acepta un archivo local `.chess-bot-secret` con el valor en una sola línea. El token de Discord se configura por separado en **Conexión con Discord**. El secreto del cliente OAuth2 se guarda únicamente en el VPS.
- Comprueba `/status`, el comando `/ajedrez estado`, la Actividad y una partida entre dos cuentas. Los retos pendientes se muestran solo a sus participantes. Las partidas activas o terminadas se pueden ver por número.

Los UIDs y los números de partida son enteros de PostgreSQL que empiezan en 1. Se comparten entre Discord, la Actividad y la web. Las secuencias pueden dejar huecos después de transacciones canceladas o solicitudes simultáneas.

En Discord puedes retar a alguien con `/ajedrez retar`. Desde la Actividad o el sitio, el formulario **Retar a un jugador** pide el UID del rival. Los retos aparecen en **Mis partidas** y se pueden aceptar desde el tablero o con `/ajedrez aceptar`.
