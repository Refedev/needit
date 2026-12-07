const POPULAR_AUTHOR_KARMA_THRESHOLD = 100;

const AWARD_CATALOG = {
    'Gümüş': {
        type: 'Gümüş',
        icon: 'bi-award-fill',
        tier: 'silver',
        cost: 50,
        recipientCoins: 0,
        color: 'secondary',
        description: 'Harika gönderi!'
    },
    'Altın': {
        type: 'Altın',
        icon: 'bi-trophy-fill',
        tier: 'gold',
        cost: 100,
        recipientCoins: 25,
        color: 'warning',
        description: 'Altın değerinde içerik! Yazara +25 Coin kazandırır.'
    },
    'Elmas': {
        type: 'Elmas',
        icon: 'bi-gem',
        tier: 'diamond',
        cost: 300,
        recipientCoins: 100,
        color: 'info',
        description: 'Efsanevi paylaşım! Yazara +100 Coin kazandırır.'
    }
};

const EXCLUSIVE_AWARDS = {
    'İlk Gönderi': {
        type: 'İlk Gönderi',
        icon: 'bi-rocket-takeoff-fill',
        tier: 'primary',
        coinReward: 25,
        description: 'İlk gönderini paylaştın! (+25 Coin)'
    },
    'Popüler Yazar': {
        type: 'Popüler Yazar',
        icon: 'bi-stars',
        tier: 'gold',
        coinReward: 150,
        description: `${POPULAR_AUTHOR_KARMA_THRESHOLD}+ Karma sınırını aştın! (+150 Coin)`
    },
    'Topluluk Kurucusu': {
        type: 'Topluluk Kurucusu',
        icon: 'bi-bank2',
        tier: 'indigo',
        coinReward: 50,
        description: 'İlk topluluğunu kurdun! (+50 Coin)'
    }
};

/**
 * Grants an exclusive badge/award idempotently and awards its one-time coin bonus.
 */
async function grantExclusiveAward(dbClient, userId, awardType) {
    const award = EXCLUSIVE_AWARDS[awardType];
    if (!award || !userId) return false;

    const result = await dbClient.query(
        `INSERT INTO user_exclusive_awards (user_id, award_type)
         VALUES ($1, $2)
         ON CONFLICT (user_id, award_type) DO NOTHING
         RETURNING id`,
        [userId, awardType]
    );

    if (result.rows.length > 0) {
        if (award.coinReward > 0) {
            await dbClient.query(
                'UPDATE users SET coins = coins + $1 WHERE id = $2',
                [award.coinReward, userId]
            );
        }
        return true;
    }

    return false;
}

module.exports = {
    POPULAR_AUTHOR_KARMA_THRESHOLD,
    AWARD_CATALOG,
    EXCLUSIVE_AWARDS,
    grantExclusiveAward
};
