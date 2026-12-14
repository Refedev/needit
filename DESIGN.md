---
name: Needit
description: Sıcak kâğıt zemini, gece arduvazı modu ve kıvılcım turuncusu vurgularla Türkçe topluluk tartışma sistemi
colors:
  kivilcim-light: "#b83206"
  kivilcim-hover-light: "#992905"
  kivilcim-dark: "#ff642e"
  kivilcim-hover-dark: "#ff7e4d"
  alev-oyu: "#ff4500"
  indigo-inis: "#6366f1"
  kehribar-karma: "#92400e"
  altin-sikke: "#854d0e"
  moderator-zumrudu: "#059669"
  onay-yesili: "#166534"
  uyari-kirmizisi: "#b91c1c"
  fildisi-zemin: "#f5f3ef"
  fildisi-kart: "#ffffff"
  fildisi-ray: "#faf8f5"
  fildisi-ince: "#edeae4"
  fildisi-hover: "#e3dfd7"
  arduvaz-zemin: "#08090f"
  arduvaz-kart: "#11131c"
  arduvaz-ray: "#0d0f17"
  arduvaz-ince: "#191c28"
  arduvaz-hover: "#222737"
  komur-murekkep: "#141210"
  sicak-tas-gri: "#645e56"
  fildisi-murekkep: "#f3f1ed"
  arduvaz-gri: "#9398a8"
typography:
  display:
    fontFamily: "'Bricolage Grotesque', 'Plus Jakarta Sans', sans-serif"
    fontSize: "2rem"
    fontWeight: 800
    lineHeight: 1.15
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "'Bricolage Grotesque', 'Plus Jakarta Sans', sans-serif"
    fontSize: "1.35rem"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  title:
    fontFamily: "'Bricolage Grotesque', 'Plus Jakarta Sans', sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.02em"
  body:
    fontFamily: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: "0em"
  label:
    fontFamily: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif"
    fontSize: "0.84rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.01em"
rounded:
  thumb: "10px"
  sm: "12px"
  md: "14px"
  card: "16px"
  dialog: "18px"
  feature: "22px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "14px"
  lg: "20px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.kivilcim-light}"
    textColor: "{colors.fildisi-kart}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "8px 18px"
  button-primary-hover:
    backgroundColor: "{colors.kivilcim-hover-light}"
    textColor: "{colors.fildisi-kart}"
  button-soft:
    backgroundColor: "{colors.fildisi-ince}"
    textColor: "{colors.komur-murekkep}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "6px 14px"
  button-soft-hover:
    backgroundColor: "{colors.fildisi-hover}"
    textColor: "{colors.komur-murekkep}"
  vote-pill:
    backgroundColor: "{colors.fildisi-ince}"
    textColor: "{colors.sicak-tas-gri}"
    rounded: "{rounded.pill}"
    height: "34px"
    padding: "0 4px"
  action-pill:
    backgroundColor: "{colors.fildisi-ince}"
    textColor: "{colors.sicak-tas-gri}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    height: "34px"
    padding: "0 13px"
  post-card:
    backgroundColor: "{colors.fildisi-kart}"
    textColor: "{colors.komur-murekkep}"
    rounded: "{rounded.card}"
    padding: "16px"
  input-soft:
    backgroundColor: "{colors.fildisi-ince}"
    textColor: "{colors.komur-murekkep}"
    rounded: "{rounded.sm}"
    padding: "8px 12px"
---

# Design System: Needit

## Overview

**Creative North Star: "Sıcak Kâğıt & Köz"**

Needit, tartışma ve topluluk okuma deneyimini sıcak bir editoryal zemine taşıyarak belirgin yüzen kartlar üzerinde kurgular. Açık temada fildişi kâğıt yüzeyleri uzun okumayı taşırken, koyu temada gece arduvazı katmanları içeriği odakta tutar; tek bir kıvılcım turuncusu vurgu ve buzlu cam üst/alt barlar arayüze derinlik katar.

Sistem gürültülü klasik forum kalabalığını, mor/camgöbeği neon parlamalı yapay zeka şablonlarını, ham Unicode emojileri ve koyu modda bozulan sabit beyaz/siyah yüzeyleri reddeder. İnce kenarlıklar ve hover’da güçlenen gölgeler tüm sayfalar arasında tutarlı bir görsel ritim sağlar.

**Key Characteristics:**
- Fildişi açık kağıt ve Gece Arduvazı koyu katmanlar arasında simetrik CSS değişkenleri
- Tek ana vurgu olarak Kıvılcım turuncusu ve oy yönlerine ayrılmış anlamsal renkler
- Başlıklarla gövdeyi ayıran Bricolage Grotesque ve Plus Jakarta Sans yazı çifti
- Belirgin yüzen kartlar, güçlü hover yükselmesi ve buzlu cam üst/alt barlar
- Sıfır Unicode emoji; baştan sona tutarlı Bootstrap Icons (`1.11.3`) vektör simge dili

## Colors

Sıcak nötr yüzeyler üzerine tek bir baskın köz turuncusu ve okunaklı anlamsal rozet tonları yerleşir.

### Primary
- **Kıvılcım (Açık / Koyu):** Birincil işlem düğmeleri, aktif sekmeler, odak halkaları ve marka vurguları.

### Secondary
- **Alev Oyu & İndigo İniş:** Sırasıyla yukarı oy (`upvote`) ve aşağı oy (`downvote`) aktif durumları.
- **Kehribar Karma & Altın Sikke:** Karma rozetleri, coin bakiyesi ve uyarı şeritleri.
- **Moderatör Zümrüdü, Onay Yeşili & Uyarı Kırmızısı:** `MOD` rozeti, doğrulama/sabitleme ve `NSFW`/silme durumları.

### Neutral
- **Fildişi Merdiveni (Açık):** Sayfa zemini, yüzen kart, oy rayı, ikincil dolgu, hover ve kömür/taş mürekkepleri.
- **Gece Arduvazı Merdiveni (Koyu):** Derin gece zemini, arduvaz kart/ray, hover ve fildişi/arduvaz metin tonları.

### Named Rules

**The Dual Canvas Rule.** Sabit açık sınıflar (`bg-white`, `bg-light`, `text-dark`, `btn-light`) hiçbir HTML veya JS dosyasında kullanılmaz; her yüzey ve metin tema değişkenlerinden beslenir.

**The Single Ember Rule.** Kıvılcım turuncusu birincil eylemler için saklanır; yukarı/aşağı oylar ve moderasyon rozetleri kendi anlamsal rollerinin dışına taşınmaz.

## Typography

**Display / Body Fonts:** Başlıklarda, marka işaretinde, gönderi başlıklarında ve istatistik değerlerinde Bricolage Grotesque; gövde metinleri ve kontrol etiketlerinde Plus Jakarta Sans kullanılır.

### Hierarchy
- **Display** (`800`, `2rem`, `1.15`, `-0.03em`): Marka logosu, karşılama başlıkları ve profil vurgu sayıları.
- **Headline** (`700`, `1.35rem`, `1.25`, `-0.02em`): Sayfa başlıkları, gönderi detay ve modal başlıkları.
- **Title** (`700`, `1.125rem`, `1.35`, `-0.02em`): Akış kartı ve topluluk başlıkları.
- **Body** (`400`, `1rem`, `1.6`, `0em`): Gönderi içeriği, yorumlar ve form girdileri (`compact` `14.5px`, `comfortable` `16.5px`).
- **Label** (`600`, `0.84rem`, `1.2`, `0.01em`): Hap düğmeler, sıralama çipleri ve rozetler (`0.68rem`, `800`).

### Named Rules

**The Editorial Contrast Rule.** Başlıklar ve sayısal göstergeler her zaman Bricolage Grotesque ile sıkı negatif harf aralığı taşırken, tartışma gövdesi Plus Jakarta Sans ile nötr aralıkta okunur kalır.

## Layout

Ana akış `1360px` maksimum genişlikte üç sütunlu grid kullanır: `992px` üzerinde `215px / minmax(0, 1fr) / 275px` (`1.25rem` aralık), `1200px` üzerinde `245px / minmax(0, 1fr) / 310px` (`1.5rem` aralık). Yan paneller `top: 76px` ile sabit kalır. `767.98px` altında düzen tek sütuna düşer ve yüzen dock için `calc(92px + env(safe-area-inset-bottom))` alt boşluk eklenir.

## Elevation & Depth

Yüzeyler ince `1px` yarı saydam kenarlıklarla ayrılan kağıt katmanları gibi yükselir; `:hover` durumunda gölge derinliği belirgin biçimde artar, üst bar ve mobil dock ise buzlu cam şeffaflığı taşır.

### Shadow Vocabulary
- **Card Ambient (Açık / Koyu):** `0 1px 2px rgba(24, 20, 16, 0.04), 0 4px 14px rgba(24, 20, 16, 0.035)` / `0 2px 10px rgba(0, 0, 0, 0.30)`.
- **Card Hover & Lifted:** `0 8px 24px rgba(24, 20, 16, 0.09)` / `0 12px 28px rgba(0, 0, 0, 0.48)` — hover kartları, `.auth-card` ve `.cmd-palette-dialog`.
- **Floating Dock & Brand Ember:** `0 10px 32px rgba(0, 0, 0, 0.22), 0 1px 0 rgba(255, 255, 255, 0.06) inset` ve `0 3px 10px rgba(255, 69, 0, 0.28)`.

### Named Rules

**The Frosted Chrome Rule.** Sabit üst bar (`blur(14px)`) ve mobil yüzen dock (`blur(22px) saturate(165%)`) opak bloklar yerine yarı saydam cam katmanları olarak akış derinliğini korur.

## Shapes

Yarıçap merdiveni bileşen ölçeğiyle büyür: medya küçük resimleri `10px`, girdiler ve seçim butonları `12px`, klasik kartlar `14px`, standart gönderi kartları `16px`, komut paleti `18px`, kimlik doğrulama ve mobil dock `22px`; tüm hap düğmeler ve rozetler tam yuvarlak `999px` formundadır.

## Components

- **Buttons (Primary & Soft):** Tam yuvarlak `999px` form; birincil düğme hover’da koyulaşır, `.btn-soft` ince kenarlıktan belirgin hover dolgulu yüzeye geçer.
- **Vote & Action Pills:** `34px` yükseklik, `999px` yarıçap; oylamada yukarı alev, aşağı indigo aktif durum alır; tekil simgeler `34px` dairesel `.icon-pill` kullanır.
- **Post Cards (Card / Classic / Compact):** Yüzey kartları `16px`/`14px`/`12px` köşe ile hover’da kenarlık ve gölge yükseltir; ziyaret edilen başlıklar `0.68` opaklığa geçer.
- **Inputs, Nav & Signature Pieces:** `.bg-soft` alanlar odaklanınca kart yüzeyine geçip `3px` yumuşak halka gösterir; üst bar, yüzen mobil dock, gradyanlı marka ikonu, karma/coin hapları ve `560px` komut paleti aynı dili paylaşır.

## Do's and Don'ts

### Do:
- **Do** use CSS theme custom properties (`--card-bg`, `--surface-subtle`, `--text-main`, `--border-color`) across every surface so light and dark stay consistent.
- **Do** use Bootstrap Icons (`1.11.3`) vector icons (`bi-*`) for every control, badge, empty state, and alert.
- **Do** use `#b83206` (`#992905` on hover) with `#ffffff` ink in light theme and `#ff642e` with `#11131c` ink (`--primary-ink`) in dark theme so primary actions consistently exceed `4.5:1` WCAG AA contrast.

### Don't:
- **Don't** add hardcoded light-only classes (`btn-light`, `bg-white`, `bg-light`, `text-dark`) or inline `<script>` / `on*=` attributes.
- **Don't** introduce raw Unicode emojis, neon purple/cyan glows, or drop-in Inter/Roboto font stacks.
- **Don't** strip `:focus-visible` outlines or ship `<img>` tags with empty or unvalidated `src` attributes.
