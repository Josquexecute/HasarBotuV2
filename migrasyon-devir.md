# HasarBotu sertifika geçişi

## İlk kurulum ve mevcut kurulumu geçirme

1. `HasarBotu-Kurulum.exe` dosyasını BT'nin bildirdiği yetkili HasarBotu yayın kanalından ve belirtilen sürüm etiketinden indir. BT'den o sürümün SHA-256 değerini ayrı, kimliği doğrulanmış bir kanaldan al. Aynı indirme konumundaki `SHA256SUMS.txt` paket bütünlüğünü çapraz kontrol etmek için kullanılabilir. Bağımsız teyit, BT'nin doğruladığı özetten yapılır.
2. Dosyayı açmadan önce aşağıdaki komutun çıktısını BT'nin bildirdiği 64 haneli değerle karşılaştır. Fark varsa veya bağımsız değer alınamıyorsa kurulumu başlatma. Burada karşılaştırılan değer **kurulum EXE'sinin** özetidir.

   ```powershell
   Get-FileHash -Algorithm SHA256 -LiteralPath '.\HasarBotu-Kurulum.exe'
   ```

3. Mevcut HasarBotu açıksa normal biçimde kapat. `HasarBotu-Kurulum.exe` dosyasını normal kullanıcı oturumundan aç. Yükseltmede mevcut kurulum kapsamını ve dizinini kullan. Önceki sürümü kaldırman veya kullanıcı profilini silmen gerekmez.
4. Sertifika makine deposunda yoksa kurulum makine genelinde güven için açık onay ister. Bu işlemi onaylıyorsan **Evet** seç ve Windows UAC istemini onayla. Yönetici onayı reddedilirse veya doğrulama başarısız olursa kurulum hata koduyla durur. Önceden güvenilen aynı sertifika tekrar eklenmez. Sertifika başarıyla eklendikten sonra uygulama sihirbazından vazgeçilirse makine güveni kalır.
5. Kurulumdan sonra HasarBotu'yu aynı oturum ve profil ile aç. Sürümü, mevcut ayarları ve kayıtları kontrol et. Sonraki otomatik güncellemeler yeni parmak izine sahip geçerli ve zaman damgalı bir imza gerektirir. Eski sürüm ilk yeni imzalı paketi kendi eski parmak izi kuralı nedeniyle otomatik çalıştıramaz. Tek seferlik el ile geçişi tamamla.

## Paket ve yayın denetimleri

| Alan | Değer |
| --- | --- |
| Gömülü açık sertifika | `apps/desktop/build-resources/HasarBotu-Office-Code-Signing.cer` |
| SHA-256 (.cer) | `DFDB74D49F485CF4EDF346282E0CC7CA43FEDA7FB37780558B4526F405A42838` |
| Thumbprint | `7DFD74E020F8AAAA36FDF0C7F65115029C837793` |
| Kullanım | Digital Signature ve Code Signing EKU `1.3.6.1.5.5.7.3.3` |
| Geçerlilik | 2026-12-02 20:51:13 UTC – 2031-12-02 21:01:13 UTC |
| Depo | Kendinden imzalı yayımlayıcı için `LocalMachine\Root` |

- İmzalı NSIS yapılandırması yalnızca açık DER sertifikasını ve doğrulama betiğini gömer. Devam etmeden önce sertifika ve betik SHA-256 denetiminden geçer. Kurulum verileri yazılmadan önce sertifikanın parmak izi, amacı ve geçerliliği denetlenir. `Disallowed` kaydı kurulumu engeller. Makine deposuna yazma yalnızca etkileşimli onay ve yönetici yetkisiyle gerçekleşir.
- Kurulumun mevcut kullanıcı ve makine kapsamı, uygulama kimliği, kaldırma davranışı ve veri dizinleri korunur. Sessiz güncelleme eksik makine güvenini kendi başına kurmaz.
- İmzalı paketleme yeni parmak izini zorunlu tutar. Güncelleyici indirilen paketin SHA-256, sürüm, Authenticode yayımlayıcı ve zaman damgası denetimlerini uygular. Kurulum yardımcısı yürütmeden hemen önce hash ve imzayı yeniden doğrular. İmzalama zincirindeki SHA-256, HTTPS RFC3161, SignTool ve başarılı CI koşulları korunur.
- İlk kararlı sürüm, ayrı yayın yetkisi alındığında `HASARBOTU_APPROVE_SIGNER_TRANSITION` değişkeni tam etikete (örneğin `vX.Y.Z`) eşit olacak şekilde onaylanır. İmzalı yayın aracı yeni yayımlayıcı işaretine sahip kararlı bir sürüm gördükten sonra bu geçiş onayını tekrar istemez. İlk yayına geçişte eski istemciler için yukarıdaki el ile kurulum adımları ve bağımsız EXE özeti duyurulur.
- Bu çalışma yayın sürümü ayırmadı. Yerel Node.js 26.14.0 ve PostgreSQL 19 ortamı kullanıldığı biçimde bırakıldı. Depoda mevcut olan Node.js 24 imzalama ve CI koşulları değiştirilmedi.

## Bu çalışmada doğrulananlar

- Kaynak ve gömülü sertifikanın SHA-256 değeri, parmak izi, Code Signing EKU'su, Digital Signature kullanımı ve geçerlilik aralığı Windows üzerinde doğrulandı.
- Windows PowerShell regresyonu geçerli sertifikayı kabul etti. Tek baytı değiştirilmiş sertifikayı ve geçerlilik aralığının dışındaki iki tarihi reddetti.
- Yerel MakeNSIS 3.04 ile asıl kurulum kancası derlendi. Geçerli sertifika ve eksik makine güveniyle sessiz çalışma kurulum bölümüne ulaşmadan kod 1 ile durdu. Tanılama derlemesinde eksik güven kod 10, değiştirilmiş gömülü sertifika kod 1 üretti. Bu denemeler güven deposuna yazmadı.
- MakeNSIS yolu verilerek çalıştırılan sertifika, imzalama, yayın, ofis eşitleme ve metin kodlama testleri 17/17 geçti. Masaüstü güncelleme testleri, Türkçe karakter ve boşluk içeren bir dizine gerçek NSIS kurulumunu da kapsayarak 32/32 geçti. Masaüstü tip denetimi, `npm run check:text` ve `git diff --check` geçti.

## İlk yayın öncesi Windows kabulü

Bu makinede yalıtılmış Windows Sandbox veya Hyper-V misafiri ve yeni sertifikayla üretilmiş imzalı aday yoktu. Aşağıdaki kabul adımları, yayın yetkisi verilmeden önce anlık görüntülü Windows 11 test misafirinde gerçek imzalı aday ile tamamlanmalı. Her senaryoda kurulum sonucu, Root kaydı, Authenticode durumu ve uygulanabildiğinde kurulu uygulama ve profil özetleri kaydedilmeli.

| Senaryo | Uygulama ve beklenen sonuç | Buradaki durum |
| --- | --- | --- |
| Temiz Windows | Standart kullanıcıyla doğrulanmış EXE'yi aç. Makine güveni ve UAC onayını ver. Root'ta tam bir kayıt, çalışan uygulama ve EXE'lerde geçerli, yeni parmak izli, zaman damgalı Authenticode beklenir. | Gerçek imzalı aday ve yalıtılmış misafir gerekli. Eksik güven ile sessiz durma doğrulandı. |
| Mevcut kurulum | Eski sürümü yükle, sentetik ayar ve veri ekle, dosya özetlerini kaydet. Aynı kapsam ve dizine yeni imzalı EXE'yi çalıştır. Sürüm yükselmeli, profil özetleri ve kullanıcı ayarları korunmalı. | Gerçek imzalı yükseltme çalıştırılmadı. Güncelleme regresyonları geçti. |
| Sertifika önceden güvenilir | İlk testin ardından aynı imzalı paketi yeniden çalıştır. Ek sertifika onayı veya sertifika kaynaklı UAC çıkmamalı. Root kaydı tek kalmalı. | Gerçek depo üzerinde çalıştırılmadı. |
| Yönetici onayı reddi | Temiz anlık görüntüden açık güven onayına **Evet**, UAC'ye **Hayır** de. Root ve uygulama değişmemeli, kurulum hata koduyla durmalı. Açık güven ekranında **Hayır** için de aynı sonucu doğrula. | Etkileşimli UAC reddi çalıştırılmadı. |
| Değiştirilmiş sertifika | Ayrı test derlemesinde yalnız gömülü .cer'in bir baytını değiştir. Üretim paketleme özeti bunu reddetmeli. NSIS doğrulamasını yalıtılmış test derlemesinden çalıştırınca onay ekranı açılmadan hata beklenir. | Windows PowerShell ve NSIS tanılama derlemesinde çalıştırıldı. |
| Sonraki otomatik güncelleme | Yeni sürümlü imzalı test adayını gerçek güncelleyici ile doğrula. Aynı sürüm ve hash denetimleriyle eski imzalı adayı ayrı testte reddetmesini doğrula. | Gerçek iki imzalı aday gerekli. |

Yerel kod ve devir dokümanı değişiklikleri çalışma ağacındadır. Commit, push, merge, yayın ve ofis dağıtımı yapılmadı.

## Koşullu üretim geçişi

Güncel geçiş kapıları, ofis envanteri ve ACL commit kaydı [migrasyon çalışma ağacının devir dosyasında](.local/node26/migrasyon-devir.md). Üretim kesimi başlatılmadı.

3 Aralık kullanım limiti kontrol noktası, CI koşuları ve devam sırası [migrasyon devir dosyasında](.local/node26/migrasyon-devir.md#3-aralık-2026--kullanım-limiti-kontrol-noktası).

3 Aralık nihai bakım yetkisi ve güncel teknik kabul sonuçları için [migrasyon çalışma ağacındaki kontrol noktasına](.local/node26/migrasyon-devir.md#3-aralık-2026--nihai-bakım-yetkisi-ve-teknik-kabul-kontrol-noktası) bak.


## 3 Aralık 2026 — Kabul edilen PostgreSQL yedeği

`postgres17-20261203T154332Z-889e9a20.cms` nesli 15:43:32 UTC etiketli. Manifest 15:43:37.5125354 UTC. Test tekrarlanmadı. Güncel kapılar [migrasyon devir dosyasında](.local/node26/migrasyon-devir.md).

## 3 Aralık 2026 — Uygulama kanıtı

Bağımsız G: diskte üç CMS nesli doğrulandı. Yapılandırma ve runtime PFX ile açıldı. File Agent hizmet kimliği canlı süreçte doğrulandı. Ayrıntılı tazelik probu hizmet hesabının yürütme ilkesi tarafından durduruldu. Yazımlı API geçişi ve PostgreSQL yazma kapısı izole ortamda geçti. Kesim ve yayın durumunun ayrıntısı [devir kaydında](.local/node26/migrasyon-devir.md).

## 3 Aralık 2026 — Üretim kesimi tamamlandı

Ofis PostgreSQL 19.0 ve Node 26.14.0 çalışıyor. Son donmuş PostgreSQL arşivi `postgres17-20261203T163355Z-fc077bfa.cms` bağımsız PFX ile geri yüklendi. Uzak main `7ae6771` ve v0.1.114 adayı imzalı. Nihai CI ve gerçek istemci pilotu tamamlanınca yayın ve dağıtım yapılır. [Ayrıntılı devir kaydı](.local/node26/migrasyon-devir.md).
