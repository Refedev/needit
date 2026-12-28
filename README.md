<div align="center">

# Needit

**Modern, Türkçe topluluk tabanlı sosyal tartışma ve içerik paylaşım platformu.**

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5.2-000000?style=flat-square&logo=express&logoColor=white)](https://expressjs.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon%20%2F%20PGlite-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-4.8-010101?style=flat-square&logo=socketdotio&logoColor=white)](https://socket.io/)
[![Bootstrap](https://img.shields.io/badge/Bootstrap-5.3-7952B3?style=flat-square&logo=bootstrap&logoColor=white)](https://getbootstrap.com/)
[![PWA](https://img.shields.io/badge/PWA-Ready-b83206?style=flat-square&logo=pwa&logoColor=white)](#-gerçek-zamanlı-katman--pwa)

*Reddit benzeri dallanan yorumlar, canlı DM ve bildirimler, karma/coin ekonomisi, özel akışlar ve sıfır kurulumlu yerel geliştirme deneyimi.*

</div>

---

## Teknoloji Yığını & Framework'ler

Needit, ön yüzde derleyici/bundler gerektirmeyen (**zero-build**) sade bir **Vanilla ES Modules** mimarisi; arka yüzde ise **Express 5 + PostgreSQL** kullanır. Herhangi bir React, Vue veya Next.js katmanı yoktur.

| Katman | Teknoloji / Kütüphane | Rolü ve Kullanım Amacı |
| --- | --- | --- |
| **Backend Framework** | **Node.js** + **Express `^5.2.1`** | REST API, SSR OpenGraph/JSON-LD meta enjeksiyonu, pretty URL yönlendirmeleri (`/n/:name`, `/u/:username`) |
| **Frontend Mimarisi** | **Vanilla JavaScript (Native ES Modules)** | Derleyici (Vite/Webpack) olmadan doğrudan tarayıcıda çalışan modüler sayfa ve bileşen yapısı (`public/js/`) |
| **UI & Tasarım Sistemi** | **Bootstrap `5.3.0`** + **Bootstrap Icons `1.11.3`** | *Sıcak Kâğıt & Köz* (Light / Obsidian Dark) tema token'ları, duyarlı ızgara, mobil alt gezinme barı |
| **Editör & Medya UI** | **Quill `1.3.6`** & **Cropper.js `1.5.13`** | Zengin metin gönderi oluşturucu ve profil/topluluk avatar kırpma aracı |
| **Veritabanı** | **PostgreSQL (`pg ^8.21.0`)** / **Neon** | Üretim ilişkisel veritabanı, tam metin arama (`tsvector`) ve SQL migrasyonları |
| **Yerel / Test DB** | **PGlite (`@electric-sql/pglite ^0.6.1`)** | Kurulumsuz, bellek içi (in-memory) PostgreSQL emülasyonu (`DEV_IN_MEMORY_DB=true`) |
| **Gerçek Zamanlı** | **Socket.IO `^4.8.3`** | Canlı DM, yazıyor göstergesi, çevrimiçi varlık bilgisi, anlık bildirim ve yeni yorum/gönderi akışı |
| **PWA & Bildirim** | **Service Worker** + **`web-push ^4.0.0`** | Anlık sayfa kabuğu önbellekleme (`sw.js`), Web Push (VAPID) ve Brave/masaüstü tarayıcı bildirim yedeği |
| **Güvenlik & Doğrulama** | **Helmet `^8.3.0`**, **Zod `^4.6.7`**, **DOMPurify `^3.5.0`**, **`sanitize-html ^2.18.2`**, **`bcryptjs ^3.0.3`**, **`jsonwebtoken ^9.0.3`**, **`express-rate-limit ^8.3.0`** | CSP başlıkları, istek/şema doğrulama, XSS temizleme, `httpOnly` oturum + refresh token rotasyonu ve hız sınırlama |
| **Harici Servisler** | **Cloudinary `^2.11.0` (`multer ^2.1.1`)**, **Resend HTTP API**, **Google OAuth 2.0 (PKCE)**, **Cloudflare Turnstile** | Görsel/video yükleme, doğrulama/şifre sıfırlama e-postaları, Google ile giriş + kullanıcı adı seçimi ve bot koruması |
| **Test Altyapısı** | **Node Test Runner (`node:test`)** + **Supertest `^7.3.2`** + **Socket.IO Client `^4.8.4`** | API, güvenlik, OAuth, frontend CSP/emoji/contrast ve gerçek zamanlı uçtan uca otomatik test paketi (`11 paket / 62 test`) |

---

## Öne Çıkan Özellikler

### Topluluklar, Moderasyon & Keşif
- **Topluluk Kurucu Alanı & Merkezi Mod Kuyruğu:** Ayarlar > Gelişmiş altında karma ve hesap yaşı eşikli gizli topluluk kurma stüdyosu (`GET /api/communities/eligibility`) ve yönetilen tüm topluluklar için tek merkezli şikayet kuyruğu (`GET /api/communities/mod/queue`).
- **Gelişmiş Topluluk Yönetimi:** Kurallar, gönderi sabitleme/kilitleme/kaldırma, kullanıcı yasaklama, renkli gönderi/üye flair şablonları, topluluk Wiki'si ve moderasyon günlüğü (`mod_logs`).
- **Özel Akışlar & Ana Sayfa Araçları:** Seçilen topluluklardan oluşan Özel Akışlar (`/m/:id`), hızlı içerik filtreleri (`Tümü`, `Anketler`, `Görsel / Medya`, `Bağlantılar`, `Kaydedilenler`), kişisel özet kartı ve *Şu An Konuşulanlar* (`GET /api/posts/discussions`).

### Zengin İçerik & Reddit Tarzı Tartışmalar
- **Canlı Gönderi Kartı Editörü:** `/submit` üzerinde önizleme hissi veren sadeleştirilmiş gönderi kartı; metin içine gömülü çoklu medya (Cloudinary), anket, crosspost, SSRF korumalı bağlantı önizlemesi ve spoiler/NSFW/OC bayrakları.
- **Dallanan Yorum Ağacı:** Sol tarafta tıklanabilir daraltma/genişletme çizgisi, kıvrımlı yanıt bağlantıları, Markdown + `u/` & `n/` otomatik tamamlama, yorum içi görsel ekleme, `OP` / `MOD` rozetleri ve canlı yorum sayacı.
- **Arama & Sıralama:** `hot`, `new`, `rising`, `controversial`, `top` sıralamaları, PostgreSQL `tsvector` tam metin arama, `Ctrl+K` hızlı komut paleti ve klavye kısayolları (`J`/`K`/`A`/`Z`/`S`/`/`/`?`).

### Gerçek Zamanlı Katman, Ekonomi & PWA
- **Anlık Mesajlaşma & Bildirimler:** Socket.IO ile yazıyor göstergeli DM, çevrimiçi durumu, okundu bilgisi, VAPID Web Push ve Google Push servisini kapatan masaüstü Brave gibi tarayıcılar için otomatik Masaüstü Bildirim (`Notification` API) yedeği.
- **Karma, Coin, Ödüller & Başarımlar:** Gönderi ve yorum karması ayrımı, coin ekonomisi, envanterden yeniden hediye edilebilen ödüller ve profil sayfasında canlı **Başarım İlerlemesi** kartları.
- **Hızlı Geçiş & Açık Beta Geri Bildirim Panosu:** Versiyonlu ES modülleri (`?v=`), SSR navbar kabuğu, `sw.js` Stale-While-Revalidate sayfa önbelleklemesi ve Ayarlar içinde yol haritası durum etiketli (`Açık / İnceleniyor / Planlandı / Tamamlandı`) geri bildirim panosu.
- **SEO & Beslemeler:** Dinamik OpenGraph + `<link rel="canonical">`, JSON-LD, `robots.txt`, `sitemap.xml`, site geneli `/rss.xml` ve topluluk bazlı `/n/:name/rss` (`/n/:name.rss`).

---

## Proje Yapısı

```text
needit/
├── config/          # Ortam değişkenleri (env), Cloudinary ve ödül/başarım kataloğu
├── db/
│   ├── migrations/  # Sıralı SQL şema migrasyonları (001..012+)
│   ├── database.js  # pg / PGlite bağlantı ve migrasyon yöneticisi
│   ├── migrate.js   # CLI migrasyon çalıştırıcı
│   └── reset.js     # Temiz veritabanı sıfırlama aracı (db:reset)
├── middleware/      # JWT doğrulama (auth), Zod doğrulama ve merkezi hata yakalayıcı
├── routes/          # auth, posts, comments, communities, dm, feeds, notifications, users, feedback
├── socket/          # Socket.IO kimlik doğrulama, çevrimiçi durum, DM ve canlı oda yönetimi
├── utils/           # SSR OG/canonical enjeksiyonu, Web Push, Resend e-posta, OAuth PKCE, link önizleme, XSS
├── public/          # Zero-build frontend (HTML sayfalar, style.css, sw.js ve Vanilla ES modülleri)
│   └── js/pages/    # Sayfa bazlı JS modülleri (feed, post, create, community, profile, settings, search...)
├── scripts/         # Seed ve in-memory geliştirme sunucusu başlatıcıları
├── tests/           # node:test tabanlı 11 test paketi (API, güvenlik, frontend, OAuth, PWA, QoL)
└── server.js        # Ana Express + HTTP + Socket.IO giriş noktası
```

---

## Hızlı Başlangıç (Sıfır Kurulum — In-Memory DB)

Harici PostgreSQL kurmadan saniyeler içinde yerel ortamda çalıştırmak için:

```bash
npm install
npm run dev:memory
```

Tarayıcıdan `http://localhost:3000` adresini açabilirsiniz. Örnek topluluklar ve demo kullanıcılar (`demo_admin`, `elif_dev`, `mert_tasarim` — şifre: `DemoPass123!`) eklemek için:

```bash
DEV_IN_MEMORY_DB=true npm run seed
```

---

## PostgreSQL (Neon / Yerel) & Docker ile Çalıştırma

1. `.env.example` dosyasını `.env` olarak kopyalayıp `DATABASE_URL` ve en az 32 karakterlik `JWT_SECRET` değerlerini girin.
2. Migrasyonları çalıştırıp sunucuyu başlatın:
   ```bash
   npm run migrate
   npm run seed      # isteğe bağlı demo verisi
   npm start
   ```
3. Veritabanını tamamen sıfırlayıp (`public` şemasını yeniden kurup) tüm migrasyonları baştan uygulamak için:
   ```bash
   npm run db:reset
   # Demo verilerle birlikte sıfırlamak için:
   npm run db:reset -- --seed
   ```
4. Alternatif olarak tek komutla Docker Compose:
   ```bash
   docker compose up --build
   ```

### Yararlı NPM Komutları

| Komut | Açıklama |
| --- | --- |
| `npm run dev:memory` | Bellek içi PGlite veritabanı ile kurulumsuz geliştirme sunucusunu başlatır |
| `npm run dev` | `--watch` modu ile Express sunucusunu başlatır |
| `npm run migrate` | `db/migrations/*.sql` dosyalarını sırayla uygular |
| `npm run db:reset` | Veritabanını sıfırlar ve migrasyonları baştan çalıştırır |
| `npm run seed` | Örnek kullanıcılar, topluluklar ve gönderiler ekler |
| `npm test` | Tüm otomatik test paketlerini (`tests/*.test.js`) çalıştırır |

---

## Ortam Değişkenleri & Harici Servisler

Tüm değişkenlerin şablonu [`.env.example`](.env.example) dosyasında bulunur:

| Değişken | Amaç |
| --- | --- |
| `DATABASE_URL`, `DEV_IN_MEMORY_DB` | PostgreSQL/Neon bağlantı adresi veya yerel in-memory PGlite modu |
| `JWT_SECRET`, `APP_BASE_URL`, `CORS_ORIGIN`, `TRUST_PROXY` | Oturum güvenliği, üretim domain'i, CORS ve reverse proxy ayarı |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Görsel ve video medya yüklemeleri |
| `RESEND_API_KEY`, `EMAIL_FROM` | E-posta doğrulama ve şifre sıfırlama (`RESEND_API_KEY` yoksa bağlantılar konsola yazılır) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | Google OAuth 2.0 + PKCE ile tek tıkla giriş (`/api/auth/google/callback`) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push bildirimleri (`npx web-push generate-vapid-keys` ile üretilir) |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Kayıt formunda opsiyonel Cloudflare Turnstile bot koruması |
| `COMMUNITY_MIN_KARMA`, `COMMUNITY_MIN_ACCOUNT_AGE_DAYS` | Topluluk kurma eşikleri (varsayılan: `50` karma, `7` gün) |

---

## Test & Güvenlik Doğrulaması

```bash
npm test
npm audit --omit=dev
```
