CREATE TABLE IF NOT EXISTS feedback_items (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    author_name VARCHAR(64),
    category VARCHAR(24) NOT NULL DEFAULT 'bug',
    title VARCHAR(120) NOT NULL,
    message TEXT NOT NULL,
    page_url VARCHAR(300),
    rating SMALLINT CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5)),
    status VARCHAR(24) NOT NULL DEFAULT 'open',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS feedback_votes (
    id SERIAL PRIMARY KEY,
    feedback_id INTEGER NOT NULL REFERENCES feedback_items(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(feedback_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_feedback_items_created_at ON feedback_items (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_items_category ON feedback_items (category);
CREATE INDEX IF NOT EXISTS idx_feedback_votes_feedback_id ON feedback_votes (feedback_id);
