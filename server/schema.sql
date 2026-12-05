CREATE TABLE IF NOT EXISTS players (
    uid bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    discord_id text UNIQUE NOT NULL,
    name text NOT NULL
);

ALTER TABLE players ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '';
ALTER TABLE players ADD COLUMN IF NOT EXISTS username text;
CREATE UNIQUE INDEX IF NOT EXISTS players_username_unique ON players (lower(username)) WHERE username IS NOT NULL;
ALTER TABLE players ADD COLUMN IF NOT EXISTS preferences jsonb NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS games (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    white_uid bigint NOT NULL REFERENCES players(uid),
    black_uid bigint NOT NULL REFERENCES players(uid),
    state jsonb NOT NULL,
    CHECK (white_uid <> black_uid)
);

CREATE INDEX IF NOT EXISTS games_white_idx ON games (white_uid, id DESC);
CREATE INDEX IF NOT EXISTS games_black_idx ON games (black_uid, id DESC);

CREATE TABLE IF NOT EXISTS player_ratings (
    uid bigint NOT NULL REFERENCES players(uid),
    category text NOT NULL CHECK (category IN ('bullet', 'blitz', 'rapid', 'classical', 'daily')),
    elo integer NOT NULL DEFAULT 1500,
    played integer NOT NULL DEFAULT 0,
    PRIMARY KEY (uid, category)
);

CREATE INDEX IF NOT EXISTS player_ratings_leaderboard_idx ON player_ratings (category, elo DESC, uid) WHERE played > 0;

CREATE TABLE IF NOT EXISTS variant_ratings (
    uid bigint NOT NULL REFERENCES players(uid),
    category text NOT NULL CHECK (category IN ('bullet', 'blitz', 'rapid', 'classical', 'daily')),
    variant text NOT NULL,
    elo integer NOT NULL DEFAULT 1500,
    played integer NOT NULL DEFAULT 0,
    PRIMARY KEY (uid, category, variant)
);

CREATE TABLE IF NOT EXISTS friendships (
    first_uid bigint NOT NULL REFERENCES players(uid),
    second_uid bigint NOT NULL REFERENCES players(uid),
    requested_by bigint NOT NULL,
    accepted boolean NOT NULL DEFAULT false,
    PRIMARY KEY (first_uid, second_uid),
    CHECK (first_uid < second_uid),
    CHECK (requested_by IN (first_uid, second_uid))
);

CREATE INDEX IF NOT EXISTS friendships_second_idx ON friendships (second_uid);

CREATE TABLE IF NOT EXISTS sound_packs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    author_uid bigint NOT NULL REFERENCES players(uid),
    content_hash text NOT NULL,
    manifest jsonb NOT NULL,
    published boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (author_uid, content_hash)
);

CREATE INDEX IF NOT EXISTS sound_packs_public_idx ON sound_packs (id DESC) WHERE published;

CREATE TABLE IF NOT EXISTS lobby_queue (
    uid bigint PRIMARY KEY REFERENCES players(uid),
    preset text NOT NULL,
    rated boolean NOT NULL,
    color text NOT NULL CHECK (color IN ('white', 'black', 'random')),
    elo integer NOT NULL,
    joined_at timestamptz NOT NULL DEFAULT now(),
    touched_at timestamptz NOT NULL DEFAULT now(),
    game_id bigint REFERENCES games(id)
);

CREATE INDEX IF NOT EXISTS lobby_queue_preset_idx ON lobby_queue (preset, rated, touched_at);
ALTER TABLE lobby_queue ADD COLUMN IF NOT EXISTS min_elo integer;
ALTER TABLE lobby_queue ADD COLUMN IF NOT EXISTS max_elo integer;
ALTER TABLE lobby_queue ADD COLUMN IF NOT EXISTS variant text NOT NULL DEFAULT 'standard';
CREATE INDEX IF NOT EXISTS lobby_queue_variant_preset_idx ON lobby_queue (variant, preset, rated, touched_at);

CREATE TABLE IF NOT EXISTS game_messages (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    game_id bigint NOT NULL REFERENCES games(id),
    sender_uid bigint NOT NULL REFERENCES players(uid),
    body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (char_length(body) BETWEEN 1 AND 500)
);

CREATE INDEX IF NOT EXISTS game_messages_game_idx ON game_messages (game_id, id DESC);

CREATE TABLE IF NOT EXISTS puzzle_attempts (
    uid bigint NOT NULL REFERENCES players(uid),
    puzzle_id text NOT NULL,
    ply integer NOT NULL DEFAULT 0,
    solved boolean NOT NULL DEFAULT false,
    shown_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (uid, puzzle_id)
);

CREATE TABLE IF NOT EXISTS game_notifications (
    game_id bigint NOT NULL REFERENCES games(id),
    uid bigint NOT NULL REFERENCES players(uid),
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz,
    dm_finished_at timestamptz,
    dm_lease timestamptz,
    PRIMARY KEY (game_id, uid)
);

CREATE INDEX IF NOT EXISTS game_notifications_uid_idx ON game_notifications (uid, game_id DESC) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS game_notifications_delivery_idx ON game_notifications (game_id) WHERE dm_finished_at IS NULL;

CREATE TABLE IF NOT EXISTS daily_notifications (
    game_id bigint NOT NULL REFERENCES games(id),
    uid bigint NOT NULL REFERENCES players(uid),
    ply integer NOT NULL CHECK (ply >= 0),
    kind text NOT NULL CHECK (kind IN ('turn', 'deadline')),
    finished_at timestamptz,
    lease_until timestamptz NOT NULL,
    PRIMARY KEY (game_id, ply, kind)
);

CREATE INDEX IF NOT EXISTS games_active_daily_idx ON games (id)
    WHERE state->>'status' = 'active' AND state->'control'->>'category' = 'daily' AND NOT (state ? 'engine');

CREATE TABLE IF NOT EXISTS fair_play_reports (
    game_id bigint NOT NULL REFERENCES games(id),
    reporter_uid bigint NOT NULL REFERENCES players(uid),
    player_uid bigint NOT NULL REFERENCES players(uid),
    reason text NOT NULL CHECK (reason IN ('engine', 'assistance', 'manipulation', 'other')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (game_id, reporter_uid)
);

CREATE TABLE IF NOT EXISTS fair_play_checks (
    game_id bigint PRIMARY KEY REFERENCES games(id),
    progress jsonb NOT NULL DEFAULT '{"index":0,"white":[],"black":[]}',
    completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS game_requests (
    actor bigint NOT NULL REFERENCES players(uid),
    request_id text NOT NULL,
    operation text NOT NULL,
    game_id bigint NOT NULL REFERENCES games(id),
    PRIMARY KEY (actor, request_id)
);

CREATE TABLE IF NOT EXISTS open_challenges (
    code text PRIMARY KEY,
    creator_uid bigint NOT NULL REFERENCES players(uid),
    request_id text NOT NULL,
    control jsonb NOT NULL,
    rated boolean NOT NULL,
    color text NOT NULL CHECK (color IN ('white', 'black', 'random')),
    expires_at timestamptz NOT NULL,
    cancelled_at timestamptz,
    game_id bigint REFERENCES games(id),
    accepted_by bigint REFERENCES players(uid),
    UNIQUE (creator_uid, request_id)
);
ALTER TABLE open_challenges ADD COLUMN IF NOT EXISTS variant text NOT NULL DEFAULT 'standard';
ALTER TABLE open_challenges ADD COLUMN IF NOT EXISTS listed boolean NOT NULL DEFAULT false;
ALTER TABLE open_challenges ADD COLUMN IF NOT EXISTS private_game boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS service_heartbeats (
    service text PRIMARY KEY,
    connected boolean NOT NULL,
    observed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS four_player_rooms (
    code text PRIMARY KEY,
    state jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS four_player_notifications (
    code text NOT NULL REFERENCES four_player_rooms(code) ON DELETE CASCADE,
    uid bigint NOT NULL REFERENCES players(uid),
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz,
    PRIMARY KEY (code, uid)
);
ALTER TABLE four_player_notifications ADD COLUMN IF NOT EXISTS dm_finished_at timestamptz;
ALTER TABLE four_player_notifications ADD COLUMN IF NOT EXISTS dm_lease timestamptz;
CREATE INDEX IF NOT EXISTS four_player_notifications_delivery_idx ON four_player_notifications (created_at)
WHERE dm_finished_at IS NULL;

CREATE INDEX IF NOT EXISTS four_player_bughouse_engine_queue
ON four_player_rooms (((state->'engine'->>'lastAt')::bigint), code)
WHERE state->>'status' = 'active' AND state ? 'engine' AND state->>'mode' = 'bughouse';

CREATE INDEX IF NOT EXISTS four_player_engine_queue
ON four_player_rooms (((state->'engine'->>'lastAt')::bigint), code)
WHERE state->>'status' = 'active' AND state ? 'engine' AND state->>'mode' IN ('teams', 'ffa');
CREATE INDEX IF NOT EXISTS four_player_engine_queue_v2
ON four_player_rooms (((state->'engine'->>'lastAt')::bigint), code)
WHERE state->>'status' = 'active' AND state ? 'engine' AND state->>'mode' IN ('teams', 'ffa', 'chaturaji');

CREATE TABLE IF NOT EXISTS four_player_ratings (
    uid bigint NOT NULL REFERENCES players(uid),
    control text NOT NULL,
    elo integer NOT NULL DEFAULT 1500,
    played integer NOT NULL DEFAULT 0,
    PRIMARY KEY (uid, control)
);

