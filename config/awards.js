const POPULAR_AUTHOR_KARMA_THRESHOLD = 100;

const AWARD_CATALOG = {
    'Gümüş': {
        type: 'Gümüş',
        icon: '🥈',
        cost: 50,
        color: 'secondary',
        description: 'Harika gönderi!'
    },
    'Altın': {
        type: 'Altın',
        icon: '🥇',
        cost: 100,
        color: 'warning',
        description: 'Altın değerinde içerik!'
    },
    'Elmas': {
        type: 'Elmas',
        icon: '💎',
        cost: 300,
        color: 'info',
        description: 'Efsanevi paylaşım!'
    }
};

const EXCLUSIVE_AWARDS = {
    'İlk Gönderi': {
        type: 'İlk Gönderi',
        icon: '🚀',
        description: 'İlk gönderini paylaştın!'
    },
    'Popüler Yazar': {
        type: 'Popüler Yazar',
        icon: '🌟',
        description: `${POPULAR_AUTHOR_KARMA_THRESHOLD}+ Karma sınırını aştın!`
    },
    'Topluluk Kurucusu': {
        type: 'Topluluk Kurucusu',
        icon: '🏛️',
        description: 'İlk topluluğunu kurdun!'
    }
};

/**
 * Grants an exclusive badge/award idempotently.
 */
async function grantExclusiveAward(dbClient, userId, awardType) {
    if (!EXCLUSIVE_AWARDS[awardType] || !userId) return false;

    const result = await dbClient.query(
        `INSERT INTO user_exclusive_awards (user_id, award_type)
         VALUES ($1, $2)
         ON CONFLICT (user_id, award_type) DO NOTHING
         RETURNING id`,
        [userId, awardType]
    );

    return result.rows.length > 0;
}

module.exports = {
    POPULAR_AUTHOR_KARMA_THRESHOLD,
    AWARD_CATALOG,
    EXCLUSIVE_AWARDS,
    grantExclusiveAward
};
