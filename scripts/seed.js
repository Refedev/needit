const bcrypt = require('bcryptjs');
const { initDb, pool, closeDb } = require('../db/database');

async function seedDatabase({ closeOnFinish = true } = {}) {
    await initDb();

    const demoPassHash = await bcrypt.hash('DemoPass123!', 10);
    const demoUsers = [
        { username: 'demo_admin', bio: 'Needit platform kurucusu ve teknoloji meraklısı.', karma: 140, coins: 200 },
        { username: 'elif_dev', bio: 'Full-stack geliştirici, PostgreSQL ve arayüz tutkunu.', karma: 85, coins: 120 },
        { username: 'mert_tasarim', bio: 'Arayüz tasarımı, tipografi ve karanlık tema koleksiyoneri.', karma: 65, coins: 90 }
    ];

    const userIds = {};
    for (const u of demoUsers) {
        const res = await pool.query(
            `INSERT INTO users (username, password, bio, karma, post_karma, comment_karma, coins)
             VALUES ($1, $2, $3, $4, $4, 0, $5)
             ON CONFLICT (username) DO NOTHING
             RETURNING id`,
            [u.username, demoPassHash, u.bio, u.karma, u.coins]
        );
        if (res.rows[0]) {
            userIds[u.username] = res.rows[0].id;
        } else {
            const ex = await pool.query('SELECT id FROM users WHERE username = $1', [u.username]);
            userIds[u.username] = ex.rows[0].id;
        }
    }

    const demoCommunities = [
        {
            name: 'teknoloji',
            display_name: 'Teknoloji & Yazılım',
            description: 'Yazılım geliştirme, açık kaynak projeler, yapay zeka ve donanım tartışmaları.',
            banner_color: '#3b76f6',
            wiki_content: '# n/teknoloji Wiki\n\nHoş geldiniz! Bu toplulukta kod paylaşabilir, mimari tartışabilir ve rehberler yayınlayabilirsiniz.\n\n- Kod bloklarını `backtick` ile biçimlendirin.\n- Kaynak paylaşırken bağlantıyı eklemeyi unutmayın.',
            flairs: [
                { label: 'Rehber', bg: '#2563eb', text: '#ffffff', kind: 'post' },
                { label: 'Haber', bg: '#059669', text: '#ffffff', kind: 'post' },
                { label: 'Tartışma', bg: '#7c3aed', text: '#ffffff', kind: 'post' },
                { label: 'Geliştirici', bg: '#1e293b', text: '#f8fafc', kind: 'user' }
            ]
        },
        {
            name: 'tasarim',
            display_name: 'UI/UX & Tasarım',
            description: 'Dijital ürün tasarımı, tipografi, renk sistemleri ve etkileşim notları.',
            banner_color: '#ec4899',
            wiki_content: '# n/tasarim Wiki\n\nKendi arayüz çalışmalarınızı **OC** etiketiyle paylaşarak topluluktan yapıcı geri bildirim alabilirsiniz.',
            flairs: [
                { label: 'İlham', bg: '#db2777', text: '#ffffff', kind: 'post' },
                { label: 'Geri Bildirim', bg: '#d97706', text: '#ffffff', kind: 'post' },
                { label: 'Tasarımcı', bg: '#be185d', text: '#ffffff', kind: 'user' }
            ]
        },
        {
            name: 'oyun',
            display_name: 'Oyun Dünyası',
            description: 'Indie yapımlar, oyun incelemeleri ve çok oyunculu buluşmalar.',
            banner_color: '#8b5cf6',
            wiki_content: '# n/oyun Wiki\n\nHikaye bozan paylaşımlarda lütfen **Spoiler** işaretini kullanın.',
            flairs: [
                { label: 'İnceleme', bg: '#7c3aed', text: '#ffffff', kind: 'post' },
                { label: 'Indie', bg: '#0d9488', text: '#ffffff', kind: 'post' }
            ]
        },
        {
            name: 'bilim',
            display_name: 'Bilim & Uzay',
            description: 'Fizik, astronomi, biyoloji ve güncel bilimsel araştırmalar.',
            banner_color: '#0891b2',
            wiki_content: '# n/bilim Wiki\n\nBilimsel iddialarda güvenilir kaynak bağlantısı paylaşmaya özen gösterelim.',
            flairs: [
                { label: 'Araştırma', bg: '#0284c7', text: '#ffffff', kind: 'post' },
                { label: 'Soru-Cevap', bg: '#4f46e5', text: '#ffffff', kind: 'post' }
            ]
        }
    ];

    const commIds = {};
    for (const c of demoCommunities) {
        const res = await pool.query(
            `INSERT INTO communities (name, display_name, description, banner_color, creator_id, wiki_content)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (name) DO NOTHING
             RETURNING id`,
            [c.name, c.display_name, c.description, c.banner_color, userIds.demo_admin, c.wiki_content]
        );
        if (res.rows[0]) {
            commIds[c.name] = res.rows[0].id;
        } else {
            const ex = await pool.query('SELECT id FROM communities WHERE name = $1', [c.name]);
            commIds[c.name] = ex.rows[0].id;
        }

        await pool.query(
            `INSERT INTO community_members (community_id, user_id, role, user_flair)
             VALUES ($1, $2, 'admin', 'Kurucu')
             ON CONFLICT (community_id, user_id) DO NOTHING`,
            [commIds[c.name], userIds.demo_admin]
        );
        await pool.query(
            `INSERT INTO community_members (community_id, user_id, role)
             VALUES ($1, $2, 'member')
             ON CONFLICT (community_id, user_id) DO NOTHING`,
            [commIds[c.name], userIds.elif_dev]
        );

        for (const f of c.flairs) {
            await pool.query(
                `INSERT INTO community_flairs (community_id, label, bg_color, text_color, kind)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (community_id, label, kind) DO NOTHING`,
                [commIds[c.name], f.label, f.bg, f.text, f.kind]
            );
        }
    }

    const existingPosts = await pool.query('SELECT COUNT(*)::int AS cnt FROM posts');
    if (existingPosts.rows[0].cnt === 0) {
        const p1 = await pool.query(
            `INSERT INTO posts (user_id, community_id, type, title, content, flair, is_pinned, is_oc)
             VALUES ($1, $2, 'text', $3, $4, 'Rehber', TRUE, TRUE)
             RETURNING id`,
            [
                userIds.demo_admin,
                commIds.teknoloji,
                'Needit v2’ye Hoş Geldiniz: Yeni Özellikler Rehberi',
                '<p>Topluluk flair şablonları, canlı yorum bildirimi, özel akışlar, Markdown yorum araç çubuğu ve karanlık tema iyileştirmeleri yayında!</p>'
            ]
        );

        const p2 = await pool.query(
            `INSERT INTO posts (user_id, community_id, type, title, content, flair, poll_ends_at)
             VALUES ($1, $2, 'poll', $3, $4, 'Tartışma', NOW() + INTERVAL '5 days')
             RETURNING id`,
            [
                userIds.elif_dev,
                commIds.teknoloji,
                'Yeni projenizde hangi veritabanını tercih ediyorsunuz?',
                '<p>Küçük ve orta ölçekli web projelerinde seçiminiz hangisi oluyor?</p>'
            ]
        );
        await pool.query(
            `INSERT INTO poll_options (post_id, label) VALUES ($1, 'PostgreSQL'), ($1, 'SQLite / PGlite'), ($1, 'MySQL / MariaDB')`,
            [p2.rows[0].id]
        );

        const p3 = await pool.query(
            `INSERT INTO posts (user_id, community_id, type, title, content, flair, is_oc)
             VALUES ($1, $2, 'text', $3, $4, 'İlham', TRUE)
             RETURNING id`,
            [
                userIds.mert_tasarim,
                commIds.tasarim,
                'Obsidian Karanlık Tema ve Vektör İkon Geçişi Notları',
                '<p>Emojileri vektör Bootstrap Icons ile değiştirmek kart hizalamasını ve kontrast tutarlılığını belirgin şekilde artırdı.</p>'
            ]
        );

        await pool.query(
            `INSERT INTO posts (user_id, community_id, type, title, content, flair)
             VALUES ($1, $2, 'text', $3, $4, 'Indie')`,
            [
                userIds.elif_dev,
                commIds.oyun,
                'Bu hafta sonu oynadığınız en iyi indie oyun hangisiydi?',
                '<p>Kısa ama atmosferi güçlü yapım önerilerinizi yorumlarda paylaşın.</p>'
            ]
        );

        await pool.query(
            `INSERT INTO posts (user_id, community_id, type, title, content, flair)
             VALUES ($1, $2, 'text', $3, $4, 'Araştırma')`,
            [
                userIds.demo_admin,
                commIds.bilim,
                'James Webb Teleskobu ile ötegezegen atmosferi ölçümleri nasıl yapılıyor?',
                '<p>Işık tayfı (spektroskopi) analizi sayesinde su buharı ve metan izlerini nasıl ayırt ettiğimizi özetledim.</p>'
            ]
        );

        await pool.query(
            `INSERT INTO posts (user_id, community_id, type, title, content, crosspost_of)
             VALUES ($1, $2, 'text', $3, $4, $5)`,
            [
                userIds.mert_tasarim,
                commIds.tasarim,
                'Tasarım ekibi için Needit v2 yenilikleri',
                '<p>Teknoloji topluluğundaki duyurunun tasarım tarafını da burada tartışalım.</p>',
                p1.rows[0].id
            ]
        );

        const c1 = await pool.query(
            `INSERT INTO comments (post_id, user_id, content)
             VALUES ($1, $2, 'Harika güncelleme! Özellikle **lightbox** ve özel akışlar çok kullanışlı olmuş.')
             RETURNING id`,
            [p1.rows[0].id, userIds.elif_dev]
        );
        await pool.query(
            `INSERT INTO comments (post_id, user_id, parent_id, content)
             VALUES ($1, $2, $3, 'Teşekkürler u/elif_dev! Geri bildirimlere göre geliştirmeye devam ediyoruz.')`,
            [p1.rows[0].id, userIds.demo_admin, c1.rows[0].id]
        );
        await pool.query(
            `INSERT INTO comments (post_id, user_id, content)
             VALUES ($1, $2, 'Renk paleti ve oy butonlarındaki ok geçişi karanlık temada çok temiz duruyor.')`,
            [p3.rows[0].id, userIds.demo_admin]
        );

        await pool.query(
            `INSERT INTO post_follows (user_id, post_id)
             SELECT user_id, id FROM posts
             ON CONFLICT (user_id, post_id) DO NOTHING`
        );
    }

    if (closeOnFinish) {
        console.log('[seed] Demo verileri başarıyla oluşturuldu (giriş şifresi: DemoPass123!).');
        await closeDb();
    }
}

if (require.main === module) {
    seedDatabase({ closeOnFinish: true }).catch(async (err) => {
        console.error('[seed] Hata:', err);
        await closeDb();
        process.exit(1);
    });
}

module.exports = { seedDatabase };
