ALTER TABLE users
    ADD COLUMN IF NOT EXISTS streak_current INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS streak_longest INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS streak_last_active_date DATE;

CREATE TABLE IF NOT EXISTS vote_milestones (
    id SERIAL PRIMARY KEY,
    target_type VARCHAR(16) NOT NULL CHECK (target_type IN ('post', 'comment')),
    target_id INTEGER NOT NULL,
    threshold INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (target_type, target_id, threshold)
);

CREATE INDEX IF NOT EXISTS idx_vote_milestones_target ON vote_milestones (target_type, target_id);
