CREATE TABLE IF NOT EXISTS players (
    uid bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    discord_id text UNIQUE NOT NULL,
    name text NOT NULL
);

CREATE TABLE IF NOT EXISTS games (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    white_uid bigint NOT NULL REFERENCES players(uid),
    black_uid bigint NOT NULL REFERENCES players(uid),
    state jsonb NOT NULL,
    CHECK (white_uid <> black_uid)
);

CREATE INDEX IF NOT EXISTS games_white_idx ON games (white_uid, id DESC);
CREATE INDEX IF NOT EXISTS games_black_idx ON games (black_uid, id DESC);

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
