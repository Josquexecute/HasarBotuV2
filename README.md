<div align="center">

# 🚗 HasarBotu V2

**Trafik ve Kasko ekspertiz dosyalarını ihbardan kapanışa yöneten, masaüstü öncelikli operasyon uygulaması**

[![License: Proprietary](https://img.shields.io/badge/license-All%20Rights%20Reserved-red.svg)](./LICENSE)
[![Stack](https://img.shields.io/badge/stack-React%20%7C%20TypeScript%20%7C%20Fastify%20%7C%20PostgreSQL-blue.svg)](#-teknoloji-yığını)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6.svg)](#-masaüstü-paketi)

</div>

---

## 📋 Genel Bakış

HasarBotu V2, **Ömer Faruk İŞLEYEN**'e ait; trafik ve kasko dosyalarının ihbar aşamasından kapanışa kadar tüm sürecini yöneten profesyonel bir operasyon uygulamasıdır. Dosya takibi, evrak/fotoğraf doğrulaması, ağır hasar (PERT) değerlendirmesi, değer kaybı hesabı ve raporlama tek bir çatı altında toplanır.

Uygulama **yalnız iki dosya türünü** yönetir: **Trafik** ve **Kasko**. Değer Kaybı, Trafik dosyasında zorunlu, Kasko dosyasında isteğe bağlı bir modüldür — ayrı bir dosya türü değildir.

### Ana modüller

| Modül | Açıklama |
|---|---|
| **Durum Panosu** | Operasyonel özet ve uyarılar |
| **Dosyalar** | Kompakt, özelleştirilebilir dosya listesi ve hızlı detay paneli |
| **Dosya Detayı** | Özet, Operasyon, Evrak, Değer Kaybı, Raporlar ve Ücretler, E-postalar, Geçmiş sekmeleri |
| **İhbar Föyleri** | Kasko ve trafik için otomatik doldurulan, tamamlanıp kaydedilebilen tek A4 yazdırma önizlemesi |
| **Koşullu Evrak Kontrolü** | Dosya türüne göre otomatik zorunlu/opsiyonel evrak değerlendirmesi |
| **Zorunlu Kasko Kontrolü** | Kasko dosyalarında 7 zorunlu, kanıt tabanlı kontrol; tamamlanmadan kapanış engellenir |
| **Ağır Hasar / PERT** | Kullanıcı kontrollü ekonomik değerlendirme |
| **Değer Kaybı** | Sürümlü, kanıtlı hesap ve rapor üretimi |
| **Mevzuat ve AI Yardımcısı** | Poliçe analizi, kanıt referanslı kural yorumlama |
| **Kapanan Dosyalar / Raporlar ve Ücretler** | Kapanış ücreti onayı ve raporlama |

### 🔒 AI güvenlik sınırı

AI bu uygulamada yalnız **karar desteği** sağlar. Dosya kapatma, klasör taşıma, kapanma ücreti onayı, PERT/Değer Kaybı kesinleştirmesi gibi hiçbir kritik işlem kullanıcı onayı olmadan gerçekleşmez. Her AI sonucu mümkün olduğunda **sonuç + gerekçe + kaynak belge + sayfa + güven seviyesi** ile birlikte sunulur.

---

## 🏗️ Mimari

```
                    ┌─────────────────────┐
                    │   Electron Masaüstü  │   ← ince kabuk (loopback köprü)
                    │   (apps/desktop)      │
                    └──────────┬───────────┘
                               │ http(s)
                    ┌──────────▼───────────┐
                    │   Merkezi API         │   Fastify + PostgreSQL
                    │   (services/api)      │
                    └──────────┬───────────┘
                               │
              ┌────────────────┼────────────────┐
              ▼                                  ▼
    ┌───────────────────┐              ┌───────────────────┐
    │   PostgreSQL        │              │   File Agent        │
    │   (ana iş verisi)   │              │   (services/file-agent) │
    └───────────────────┘              │   kritik dosya/klasör  │
                                        │   işlemleri (Windows   │
                                        │   Service)             │
                                        └──────────┬────────────┘
                                                   ▼
                                        ┌───────────────────┐
                                        │   Yerel depolama    │
                                        │   PDF, Excel, foto  │
                                        └───────────────────┘
```

- **Veritabanı**: PostgreSQL tek doğruluk kaynağı; fiziksel dosyalara yalnız göreli yol tutulur.
- **Depolama**: mevcut ofis dağıtımı pCloud kaynak ağacını kullanır. File Agent yapılandırılmış dosya kökünde çalışır; kritik işlemler pCloud yerel metadata'sı ve ayrı üretilen kaynak SHA-256 kayıtlarıyla doğrulanır. pCloud bu dağıtımda canlı bir bağımlılıktır.
- **Dosya Agent**: kritik klasör taşıma/yeniden adlandırma işlemlerini plan → önizle → onay → uygula → doğrula → kesinleştir → audit modeliyle yürütür.
- **API**: kimlik doğrulama, RBAC (6 rol), audit trail, tüm iş kuralları.
- **Masaüstü**: iş mantığı taşımayan ince Electron kabuğu; tek origin, sıkı CSP, sandbox açık.

Katman ayrıntıları için [API](./services/api/README.md), [masaüstü](./apps/desktop/README.md) ve [Windows servis](./deploy/windows-service/README.md) kılavuzlarına bakın.

---

## 🧰 Teknoloji Yığını

| Katman | Teknoloji |
|---|---|
| Frontend | React, TypeScript (strict), Vite |
| API | Fastify, Zod (sözleşme tabanlı doğrulama) |
| Veritabanı | PostgreSQL, `node-pg-migrate` |
| Masaüstü | Electron (ince kabuk, kod imzasız gelişim sürümü) |
| Dosya İşlemleri | Windows Service (WinSW), fail-closed hash/audit zinciri |
| Test | Vitest, gerçek PostgreSQL entegrasyon testleri |
| Paketleme | `electron-builder` (NSIS installer) |

---

## 📦 Depo Yapısı

```
HasarBotuV2/
├── src/                      # React/Vite frontend (repo kökünde, geçici)
├── apps/
│   └── desktop/               # Electron masaüstü kabuğu + NSIS installer
├── services/
│   ├── api/                   # Merkezi Fastify API
│   └── file-agent/            # Kritik dosya/klasör operasyon servisi
├── packages/
│   ├── domain/                 # Saf domain kuralları (bağımlılıksız)
│   ├── contracts/              # Zod DTO/route sözleşmeleri
│   ├── database/                # Migration'lar + DB yardımcıları
│   ├── desktop-bridge/          # Masaüstü loopback köprüsü
│   └── config/                  # Ortak TypeScript yapılandırması
└── deploy/windows-service/    # WinSW dağıtım/operasyon araçları
```

---

## 🚀 Geliştirme

Node.js **26.14+ / 26.x LTS** gerekir (`>=26.14.0 <27`); doğrulanan sürüm **26.14.0**'dır. Kilit dosyasını korumak için temiz
kurulumda `npm ci` kullanılır. Bu bilgisayarın hazırlığı ve test aşamasına
geçiş için [API geliştirme kılavuzuna](./services/api/README.md) bakın.

```bash
# Bağımlılıkları kur (workspace paketlerini de derler)
npm ci

# Frontend geliştirme sunucusu
npm run dev

# Tam kalite kapısı: typecheck + lint + test + build
npm run typecheck
npm run lint
npm test
npm run build
```

PostgreSQL, gerçek entegrasyon testleri için `TEST_DATABASE_URL` ortam değişkeni bekler (yalnız `_test` ile biten veritabanı adları kabul edilir — güvenlik kapısı).

Windows’ta PostgreSQL 17.11 → 19.0 mantıksal geçiş provasını çalıştırmak için önce `npm ci` ile çalışma alanını hazırlayın. Ardından iki sürümün `bin` dizinini verin. 19.0 dizininde `pg_dump.exe` ve `pg_restore.exe` bulunmalıdır.

```powershell
node scripts/test-postgres-upgrade.mjs 'C:/pg17/bin' 'C:/Program Files/PostgreSQL/19/bin'
```

Prova, dinamik loopback portlarında iki geçici küme açar ve sentetik veri kullanır. Her iki küme çalışma sonunda kapatılır. SQL yedeği ve araç günlükleri komutun yazdırdığı geçici dizinde kalır. GitHub Actions’taki PostgreSQL uyumluluk işi aynı komutu çalıştırır.

`npm run test:field:browsers`, ayrı bir test veritabanıyla Chromium, Firefox ve
WebKit saha akışlarını doğrular. Ekran görüntüsü yalnız açıkça istendiğinde
`HB_CAPTURE_SCREENSHOTS=1` ile alınır.

### 🖥️ Masaüstü Paketi

```bash
npm run build
cd apps/desktop
npm run package:win
```

`apps/desktop/release/HasarBotu-Setup-<sürüm>.exe` çıktısı üretilir (imzasız, NSIS, kullanıcı bazlı kurulum).

---

## 📄 Lisans

Bu yazılım **Ömer Faruk İŞLEYEN**'in özel mülkiyetindedir. Tüm hakları saklıdır. Üçüncü taraf bileşenlerin kendi lisans bildirimleri korunur. Ayrıntılar için [`LICENSE`](./LICENSE) dosyasına bakın.

<div align="center">

**© 2026 Ömer Faruk İŞLEYEN** — Tüm hakları saklıdır.

</div>

İşçilik föyü, AI dağıtımı/öğrenmesi ve işçilik Excel şablonu/yazımı kaldırılmıştır.
Eski veritabanı migration’ları ve kayıtları korunur; eski işçilik işleri artık agent tarafından alınmaz.
Değer kaybındaki onarım bedeli, poliçe kapsam alanları ve genel Excel dışa aktarma korunur.
