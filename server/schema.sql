CREATE TABLE IF NOT EXISTS players (
    uid bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    discord_id text UNIQUE NOT NULL,
    name text NOT NULL
);

ALTER TABLE players ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '';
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

CREATE TABLE IF NOT EXISTS game_requests (
    actor bigint NOT NULL REFERENCES players(uid),
    request_id text NOT NULL,
    operation text NOT NULL,
    game_id bigint NOT NULL REFERENCES games(id),
    PRIMARY KEY (actor, request_id)
);

CREATE TABLE IF NOT EXISTS service_heartbeats (
    service text PRIMARY KEY,
    connected boolean NOT NULL,
    observed_at timestamptz NOT NULL DEFAULT now()
);
