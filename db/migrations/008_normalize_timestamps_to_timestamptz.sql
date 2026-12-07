DO $$
DECLARE
    rec RECORD;
BEGIN
    FOR rec IN
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('users', 'posts', 'comments', 'votes', 'messages', 'post_awards', 'user_exclusive_awards')
          AND data_type = 'timestamp without time zone'
    LOOP
        EXECUTE format(
            'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ USING (%I AT TIME ZONE ''UTC'')',
            rec.table_name,
            rec.column_name,
            rec.column_name
        );
        IF rec.column_name = 'created_at' THEN
            EXECUTE format(
                'ALTER TABLE %I ALTER COLUMN %I SET DEFAULT NOW()',
                rec.table_name,
                rec.column_name
            );
        END IF;
    END LOOP;
END $$;
