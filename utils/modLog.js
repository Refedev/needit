async function logModAction(db, { communityId, moderatorId, action, targetType = null, targetId = null, details = '' }) {
    if (!communityId || !action) return;
    try {
        await db.query(
            `INSERT INTO mod_logs (community_id, moderator_id, action, target_type, target_id, details)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [communityId, moderatorId || null, String(action).slice(0, 40), targetType, targetId || null, String(details || '').slice(0, 500)]
        );
    } catch {
        // never break primary moderation flow if audit log insert fails
    }
}

module.exports = {
    logModAction
};
