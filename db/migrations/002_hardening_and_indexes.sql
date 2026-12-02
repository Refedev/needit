DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'posts' AND column_name = 'is_edited' AND data_type = 'integer'
    ) THEN
        ALTER TABLE posts ALTER COLUMN is_edited DROP DEFAULT;
        ALTER TABLE posts ALTER COLUMN is_edited TYPE BOOLEAN USING (is_edited <> 0);
        ALTER TABLE posts ALTER COLUMN is_edited SET DEFAULT FALSE;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'comments' AND column_name = 'is_edited' AND data_type = 'integer'
    ) THEN
        ALTER TABLE comments ALTER COLUMN is_edited DROP DEFAULT;
        ALTER TABLE comments ALTER COLUMN is_edited TYPE BOOLEAN USING (is_edited <> 0);
        ALTER TABLE comments ALTER COLUMN is_edited SET DEFAULT FALSE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_votes_vote_type') THEN
        ALTER TABLE votes ADD CONSTRAINT chk_votes_vote_type CHECK (vote_type IN (-1, 1));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_count_nonneg') THEN
        ALTER TABLE user_inventory ADD CONSTRAINT chk_inventory_count_nonneg CHECK (count >= 0);
    END IF;
END $$;

DELETE FROM user_exclusive_awards a
USING user_exclusive_awards b
WHERE a.id > b.id AND a.user_id = b.user_id AND a.award_type = b.award_type;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_user_exclusive_awards') THEN
        ALTER TABLE user_exclusive_awards ADD CONSTRAINT uq_user_exclusive_awards UNIQUE (user_id, award_type);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_user_id ON posts (user_id);
CREATE INDEX IF NOT EXISTS idx_comments_post_id_created ON comments (post_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_comments_user_id ON comments (user_id);
CREATE INDEX IF NOT EXISTS idx_votes_post_id ON votes (post_id);
CREATE INDEX IF NOT EXISTS idx_votes_user_id ON votes (user_id);
CREATE INDEX IF NOT EXISTS idx_messages_sender_receiver_created ON messages (sender_id, receiver_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_messages_receiver_sender_created ON messages (receiver_id, sender_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_post_awards_post_id ON post_awards (post_id);
CREATE INDEX IF NOT EXISTS idx_user_exclusive_awards_user_id ON user_exclusive_awards (user_id);
