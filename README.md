# Needit

**Needit**, Reddit benzeri topluluk odaklı bir sosyal tartışma ve içerik paylaşım platformudur. Express 5, PostgreSQL (ve yerel test/geliştirme için sıfır kurulumlu in-memory PGlite), Socket.IO ve Vanilla ES Modules + Bootstrap 5 üzerine kuruludur.

## Özellikler

- **Topluluklar & Moderasyon:** Topluluk oluşturma, katılma, sessize alma, kurallar, gönderi sabitleme/kilitleme/kaldırma, şikayet kuyruğu, kullanıcı yasaklama, renkli gönderi/üye flair şablonları, topluluk Wiki’si ve moderasyon günlüğü (`mod_logs`).
- **Zengin İçerik Türleri:** Quill zengin metin editörü, sürükle-bırak çoklu medya yükleme (Cloudinary), anketler, crosspost, canlı bağlantı önizlemesi (SSRF korumalı) ve spoiler/NSFW/OC filtreleri.
- **Sıralama, Arama & Özel Akışlar:** `hot`, `new`, `rising`, `controversial`, `top` sıralamaları, PostgreSQL Full-Text Search (`tsvector`), gelişmiş filtreler, cursor pagination ve kullanıcıların seçtiği topluluklardan oluşan Özel Akışlar (`/m/:id`).
- **Gerçek Zamanlı Etkileşim (Socket.IO):** Anlık bildirimler, bildirim tercihleri, çevrimiçi durum noktası, gönderi detayında canlı yeni yorum sayacı ve yazıyor göstergeli/okundu takipli özel mesajlaşma (DM).
- **Karma, Coin & Ödüller:** Gönderi/yorum karması ayrımı, coin ekonomisi ve başarım rozetleri.
- **Modern Arayüz & PWA:** Light / Obsidian Dark tema, Bootstrap Icons (`1.11.3`), görsel lightbox, klavye kısayolları (`J`/`K`/`A`/`Z`/`S`/`/`/`?`), manifest & service worker desteği ve özel 404/offline sayfaları.
- **Güvenlik & Üretim Hazırlığı:** Helmet CSP, rate limiting, `httpOnly` cookie + yenilenebilir refresh token, DOMPurify & `sanitize-html` XSS koruması, Zod doğrulaması, gzip sıkıştırma, `robots.txt`, `sitemap.xml`, RSS (`/n/:name.rss`), JSON-LD ve graceful shutdown.

## Hızlı Başlangıç (Sıfır Kurulum — In-Memory DB)

```bash
npm install
npm run dev:memory
```

Tarayıcıdan `http://localhost:3000` adresini açabilirsiniz. Demo kullanıcılar (`demo_admin`, `elif_dev`, `mert_tasarim` — şifre: `DemoPass123!`) ve örnek topluluklar eklemek için:

```bash
DEV_IN_MEMORY_DB=true npm run seed
```

## PostgreSQL & Docker ile Çalıştırma

1. `.env.example` dosyasını `.env` olarak kopyalayıp `DATABASE_URL` ve `JWT_SECRET` (en az 32 karakter) değerlerini girin.
2. Migrasyonları ve seed verisini çalıştırın:
   ```bash
   npm run migrate
   npm run seed
   npm start
   ```
   Veritabanını tamamen sıfırlayıp (`public` şemasını yeniden kurup) tüm migrasyonları baştan uygulamak için:
   ```bash
   npm run db:reset
   # Demo verilerle birlikte sıfırlamak için:
   npm run db:reset -- --seed
   ```
3. Alternatif olarak tek komutla Docker Compose:
   ```bash
   docker compose up --build
   ```

## Testler

```bash
npm test
npm audit --omit=dev
```

## Harici Servis Notları

- **Resend E-posta Doğrulama & Şifre Sıfırlama:** `RESEND_API_KEY`, `EMAIL_FROM` (varsayılan: `Needit <onboarding@resend.dev>`) ve `APP_BASE_URL` ortam değişkenlerini eklediğinizde kayıt doğrulama, tekrar gönderme ve şifremi unuttum e-postaları Resend HTTP API üzerinden gönderilir; `RESEND_API_KEY` tanımlı değilse geliştirme kolaylığı olarak bağlantılar sunucu konsoluna yazdırılır. Üretim ortamında kendi alan adınızı Resend üzerinde doğrulamanız gerekir.
- **Cloudflare Turnstile (Opsiyonel Bot Koruması):** `TURNSTILE_SITE_KEY` ve `TURNSTILE_SECRET_KEY` ortam değişkenleri tanımlandığında `/api/auth/register` uç noktası Turnstile doğrulamasını etkinleştirir.
- **Google ile Giriş (Google OAuth 2.0 + PKCE):**
  1. [Google Cloud Console](https://console.cloud.google.com/apis/credentials) üzerinden **OAuth 2.0 Client ID (Web application)** oluşturun.
  2. **Authorized redirect URIs** listesine `<APP_BASE_URL>/api/auth/google/callback` (yerelde örn. `http://localhost:3000/api/auth/google/callback`) adresini ekleyin.
  3. `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` ve üretimde `APP_BASE_URL` (isteğe bağlı olarak `GOOGLE_CALLBACK_URL`) ortam değişkenlerini `.env` veya barındırma paneline ekleyin.
