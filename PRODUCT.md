# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Birincil kitle (Açık karar):** Genel amaçlı herkese açık topluluk ve forum kullanıcıları; belirli bir niş hedef kitle henüz kesinleştirilmedi.
- **Misafir okuyucular:** Akışı inceleyen, arama yapan ve deneme sürümünde geri bildirim bırakan ziyaretçiler.
- **Kayıtlı üyeler:** `n/` topluluklarına katılan, gönderi/anket/medya paylaşan, oylama ve iç içe yorum yapan, özel akış oluşturan ve DM üzerinden iletişim kuran kullanıcılar.
- **Topluluk kurucuları ve moderatörler:** Kurallar, flair şablonları, topluluk Wiki’si, şikayet kuyruğu, sabitleme/kilitleme/kaldırma ve yasaklama araçlarıyla topluluk düzenini yöneten üyeler.

## Product Purpose

Kullanıcıların ilgi alanlarına göre topluluklar (`n/`) kurabildiği, metin/medya/bağlantı/anket paylaşabildiği, iç içe yorumlarla tartışabildiği ve canlı bildirim/mesajlaşmayla etkileşime girdiği **Türkçe odaklı, sade ve gürültüsüz modern bir topluluk tartışma platformu** sunmak; deneme (beta) sürecinde açık kullanıcı geri bildirimiyle ürünü hızlıca olgunlaştırmak.

## Positioning

Gürültülü ve kalabalık sosyal ağ akışları yerine **Türkçe odaklı, sade ve gürültüsüz tartışma deneyimi** sunar; ayrıca deneme sürümü boyunca uygulama içi herkese açık ve oylanabilir geri bildirim panosuyla geliştirme sürecini kullanıcılarla şeffaf biçimde yürütür.

## Operating Context

- Masaüstü ve mobil web tarayıcıları (PWA manifest ve çevrimdışı düşüş sayfası dahil).
- Tek geliştirici tarafından aktif olarak geliştirilen ve test edilen deneme (beta) ortamı; geri bildirimler `/settings?tab=feedback` (`/feedback`) üzerinden toplanır.

## Capabilities and Constraints

- **Temel Yetenekler:**
  - `n/` toplulukları (oluşturma, katılım, sessize alma, kurallar, gönderi/üye flair şablonları, Wiki, moderasyon günlüğü, şikayet/yasaklama araçları) ve `/m/:id` özel akışlar.
  - Zengin metin (Quill), çoklu medya yükleme (Cloudinary), anket, crosspost, bağlantı önizleme, spoiler/NSFW/OC işaretleme; iç içe yorumlar, yorum arama ve permalink.
  - Gönderi ve yorum karması ayrımı, coin bakiyesi, envanter ve başarım/ödül sistemi.
  - Gerçek zamanlı Socket.IO (bildirimler, canlı yeni gönderi/yorum uyarıları, çevrimiçi durum, okundu ve yazıyor göstergeli DM).
  - E-posta/şifre (Resend doğrulama & şifre sıfırlama), Google OAuth 2.0 (PKCE) ve ilk girişte `/welcome` kullanıcı adı seçimi.
  - Merkezi `/settings` (hesap, görünüm, bildirim tercihleri, veri dışa aktarma/silme, açık beta geri bildirim panosu), `Ctrl+K` komut paleti ve klavye kısayolları.
- **Teknik ve Ürün Kısıtları:**
  - Express 5, PostgreSQL (yerel geliştirme/testte in-memory PGlite), Socket.IO, sunucu taraflı HTML sayfaları + Vanilla ES Modules + Bootstrap 5; katı CSP (inline `<script>` ve `on*=` yasak), kök-göreli (`/`) yerel varlıklar, `httpOnly` oturum çerezleri, otomatik testlerle korunan sıfır Unicode emoji politikası.
- **Açık Kararlar:**
  - Niş birincil hedef kitle profili ve canlı üretim lansmanı sonrası açık beta geri bildirim panosunun erişim kapsamı henüz kesinleşmedi.

## Brand Commitments

- **Ürün Adı ve Adlandırma:** Needit; topluluklar `n/<ad>`, profiller `u/<kullanıcı_adı>`, ürün arayüz dili Türkçe.
- **Deneme Sürümü Şeffaflığı:** Açık geri bildirim panosu (`/settings?tab=feedback`) korunur ve hızlı yineleme desteklenir.
- **Mevcut Marka Varlıkları:** `public/icons/icon.svg`, `public/icons/icon-192.png`, `public/icons/icon-512.png`, `public/manifest.json`.

## Evidence on Hand

- **Mevcut kod tabanı:** `public/` altındaki uygulama sayfaları (`index.html`, `login.html`, `welcome.html`, `create.html`, `post.html`, `profile.html`, `community.html`, `search.html`, `settings.html`, `404.html`, `offline.html`), `routes/`, `db/migrations/` (`001`–`012`) ve yerel demo veri tohumlayıcısı (`scripts/seed.js`).
- **Mevcut olmayanlar (eklenmemeli):** Canlı üretim kullanıcı sayısı, trafik istatistiği, müşteri referansı veya dış basın alıntısı bulunmuyor.

## Product Principles

1. **Sade ve gürültüsüz tartışma:** Okuma ve tartışma akışını öne çıkar, gereksiz görsel kalabalıktan kaçın.
2. **Türkçe doğal topluluk deneyimi:** Etiketlerden URL yapısına (`n/`, `u/`) kadar tutarlı ve anlaşılır bir Türkçe dil benimse.
3. **Şeffaf beta yinelemesi:** Kullanıcı geri bildirimlerini doğrudan ürün içinde topla, görünür kıl ve hızla iyileştir.
4. **Hafif ve güvenli temel:** Katı CSP, doğrulanabilir test disiplini ve yalın tarayıcı mimarisini koru.
