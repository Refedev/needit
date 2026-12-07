CREATE TABLE IF NOT EXISTS community_flairs (
    id SERIAL PRIMARY KEY,
    community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
    label VARCHAR(40) NOT NULL,
    bg_color VARCHAR(7) NOT NULL DEFAULT '#3b76f6',
    text_color VARCHAR(7) NOT NULL DEFAULT '#ffffff',
    kind VARCHAR(10) NOT NULL DEFAULT 'post' CHECK (kind IN ('post', 'user')),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(community_id, label, kind)
);
CREATE INDEX IF NOT EXISTS idx_community_flairs_comm ON community_flairs (community_id, kind);

ALTER TABLE community_members ADD COLUMN IF NOT EXISTS user_flair VARCHAR(50);
ALTER TABLE communities ADD COLUMN IF NOT EXISTS wiki_content TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS mod_logs (
    id SERIAL PRIMARY KEY,
    community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
    moderator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR(40) NOT NULL,
    target_type VARCHAR(20),
    target_id INTEGER,
    details TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mod_logs_comm_created ON mod_logs (community_id, created_at DESC);

CREATE TABLE IF NOT EXISTS custom_feeds (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(60) NOT NULL,
    slug VARCHAR(80) NOT NULL,
    description VARCHAR(300) NOT NULL DEFAULT '',
    is_public BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, slug)
);

CREATE TABLE IF NOT EXISTS custom_feed_communities (
    feed_id INTEGER NOT NULL REFERENCES custom_feeds(id) ON DELETE CASCADE,
    community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
    PRIMARY KEY (feed_id, community_id)
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens (user_id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS notif_prefs TEXT;

CREATE INDEX IF NOT EXISTS idx_posts_fts ON posts USING GIN (
    to_tsvector('simple', COALESCE(title, '') || ' ' || COALESCE(content, ''))
);
