# HasarBotuV2 kod imzalama geçişi

## Güncel durum — GitHub CI ve ofis pilotu

- `migrate/node-26-lts` dalı Node.js 26, PostgreSQL 19 yükseltme provası, yeni kod imzalama sertifikası, onaylı NSIS makine güveni kurulumu ve Kedi hareket regresyonu düzeltmesini içeriyor. Daha önce geçen 3.876 yerel test tekrarlanmadı.
- Dal push'u Windows masaüstü test zincirini ve PostgreSQL 17.11 → 19 provasını tetikleyecek şekilde yapılandırıldı. Paketleme `--publish never` kullanır, dal sentetik `.test` profili kullanır ve yayın notu artefaktı yalnızca `main` için üretilir. Yerel YAML ve tetikleyici doğrulaması geçti. GitHub, CLI oturumunun `workflow` yetkisi olmadığı için push'u reddetti. Migrasyon dalında GitHub CI henüz çalışmadı.
- Eski paketin standart salt okunur kontrolünde SignTool güvenilmeyen kök hatası verdi. İlk geçiş için `HASARBOTU_APPROVE_SIGNER_TRANSITION` işlemin masaüstü manifestindeki tam sürüm etiketine eşit olmalı. Bu onay, yalnızca sabitlenen `v0.1.113` yayın kimliği, commit, iki varlık kimliği, boyut ve SHA-256 eşleştiğinde eski paketi zincir güveni gerektirmeden doğrulatır. GitHub CI kanıtı, anonim kanal, indirilen checksum ve dosya bütünlüğü kontrolleri uygulanır. Yeni imzalı sürümler ve yeni aday için Windows imza, yayıncı ve zaman damgası denetimleri zorunludur.
- `--check-previous` komutunda `v0.1.114` deneme onayı ile gerçek `v0.1.113` indirildi ve `46834700867` koşusu doğrulandı. Farklı etiketle deneme, standart SignTool zincir kontrolünde durdu. Bu salt okunur prova, yayın onayı veya gerçek yayın değildir. Hedefli imzalama, yayın bütünlüğü ve NSIS fixture testleri 13/13, CI profil testleri 9/9 geçti.
- Sanal makine ve kapsamlı temiz Windows kabulü kullanıcı kararıyla iptal edildi. Gerçek kurulum doğrulaması tek ofis pilotunda yapılacak. Pilot, gerçek kurulum, eski profille yükseltme ve yeni imzalı uygulama içi güncelleme henüz yapılmadı. Aşağıdaki önceki koşu kayıtları, kabul kapsamının değişmesinden önceki durumu gösterir.

Çalışma ağacı `.local/node26`, dal `migrate/node-26-lts`. Başlangıçtaki migrasyon değişiklikleri korundu. Bu ağaçtaki masaüstü sürümü `0.1.114`. Yayın öncesinde ayrılmış veya yayımlanmış sürümler karşısında tekrar kontrol edilmeli.

## İmza politikası

- Yeni masaüstü güncelleyicisi indirilen paketin ürün sürümünü, geçerli Authenticode imzasını, zaman damgasını ve yalnızca `7DFD74E020F8AAAA36FDF0C7F65115029C837793` yayıncı parmak izini doğrular. Kurulum yardımcısı imzayı, parmak izini, zaman damgasını ve beklenen SHA-256'yı çalıştırmadan önce tekrar denetler.
- Geçmiş kararlı paketler için son eski sertifikalı etiket `v0.1.113`. Geçmiş doğrulamada bu sınıra kadar `3A7E1AD05603F5870DB74ED835A05D38D3112B31`, sonraki etiketlerde yeni parmak izi zorunlu. `publish-github-bridge.ps1` yalnızca sabit `v0.1.106` paketi için tarihsel aktarım betiğidir. Sabit SHA-256, boyut, imza ve zaman damgası denetimleri korunur.
- Yeni yayın adayı ve devam ettirilen taslaktaki yükleyici yalnızca yeni sertifikayla kabul edilir. Finalizer, önceki kararlı sürümün tam etiket ve commit'i için son `verify-release.yml` koşusunun başarılı tamamlanmasını ister. Anonim GitHub `releases/latest` kaydını, onaylı varlık kimliklerini, yükleyici boyutunu, SHA-256'yı ve indirilen `SHA256SUMS.txt` içeriğini doğrular. Yükleyici ayrıca Authenticode, parmak izi, zaman damgası ve SignTool `verify /pa /all /tw` kontrollerinden geçer. Kararlı yayına geçmeden hemen önce önceki sürüm yeniden doğrulanır. Başarısız, eksik veya bekleyen doğrulama geçişi durdurur.
- Yeni sertifikanın `CurrentUser/My` kaydında özel anahtar bulunduğu, Subject'in `CN=HasarBotu Office Code Signing, O=HasarBotu Internal` olduğu ve süresinin 3 Aralık 2031'de dolduğu görüldü. RSA 4096/SHA-256 ve PFX geri yükleme, imzalama ve gerçek RFC3161 HTTPS testi için operatörün sağladığı sonuçlar esas alındı. Yeni sertifikanın açık DER SHA-256 değeri `DFDB74D49F485CF4EDF346282E0CC7CA43FEDA7FB37780558B4526F405A42838`.

## Merkezi yayın otomasyonu

Yedekteki `office-release-automation.ps1`, `settings.json` şeması, iki görev XML'i ve eski açık sertifika okundu. İki görevde de beş dakikalık tekrar ile `IgnoreNew` vardı. Bu ayar yalnızca aynı görevin ikinci örneğini engeller. Görevlerden biri `office-release-automation.ps1`, diğeri `publish-verified.ps1` çağırıyor. İkinci betik bu yedek klasöründe bulunmadığı için iç davranışı doğrulanamadı. Yedekteki önceki sürüm denetimi, bekleme veya hata durumundan sonra çağıran yayın akışına dönebiliyordu ve mevcut kanıt dosyasına dayanabiliyordu.

Yeni denetleyici `scripts/office-release-automation.ps1`. Varsayılan çağrı yalnızca kontrolleri yapar ve durum dizinine `status.json` yazar. Açıkça yetkilendirilmiş bir yayın için `-Publish` gerekir. Denetleyici Node.js 26.14+ ile çalışır. Temiz ve ayrı bir `source` checkout kullanır. Ana dalın tam commit'ini, CI sonucunu ve dağıtımdaki yayın politikasının test edilen checkout'la aynı olduğunu denetler. GitHub depo değişkenlerinden ofis bağlantı profilini üretir. İmzalama ayarlarını görev hesabının ortamından alır.

1. Yetkili bakım sırasında, iki eski görev ile çalışmakta olan örneklerini kontrol edip devreden çıkar. Tek imzalama makinesi ve tek görev hesabı kullan. Korunan ve yalnızca bu iş için ayrılmış bir durum dizini oluştur. Denetleyiciyi ve içe aktardığı `scripts` dosyalarını aynı onaylı sürümden yerleştir.
2. Görev hesabında Node.js 26.14+, Git, GitHub CLI ve `C:\Program Files (x86)\Windows Kits\10\bin\10.0.28000.0\x64\signtool.exe` yolunu doğrula. Hesabın GitHub CI sonuçlarını, yayınları ve dağıtım değişkenlerini okuma yetkisine sahip olduğunu doğrula. Yetkili yayın sırasında yayın yazma izni olan hesap kimliğini kullan. Yeni imza ayarları için `HASARBOTU_SIGNING_CERT_SHA1`, `HASARBOTU_SIGNING_PUBLISHER`, `HASARBOTU_SIGNTOOL_PATH` ve `HASARBOTU_SIGNING_TIMESTAMP_URL` değerlerini doğrula. RFC3161 adresi `https://timestamp.sectigo.com`.
3. Aşağıdaki çağrıyı önce görev hesabıyla salt okunur kipte çalıştır. Doğrulama başarısızsa görev etkinleştirilmeden nedeni çöz.

   ```powershell
   powershell.exe -NoProfile -NonInteractive -File <betik-yolu> -StateDirectory <durum-dizini> -NodeDirectory <node26-dizini>
   ```

4. Yetkili yayın için yalnızca tek görev kullan. Task Scheduler'da `IgnoreNew` ayarla. Denetleyicinin makine çapındaki `Global\HasarBotu.StableReleaseAutomation` kilidi farklı görev adları arasındaki çakışmayı da engeller. Sonlandırıcı aynı hesapta doğrudan başlatılan ikinci yayını `%LOCALAPPDATA%\HasarBotu\stable-publication.lock` ile durdurur. Bir çökmeden sonra kilit klasörü kalırsa kaldırmadan önce çalışan imzalama/yayın süreci olmadığını ve GitHub taslağının durumunu doğrula.
5. `published_verification_pending` durumundan sonra takip çalıştırması tam doğrulama yapar. Bekleyen veya başarısız GitHub koşusu, erişim hatası ya da paket uyuşmazlığı çözülene kadar sonraki yayını başlatma. İlk yeni sertifikalı sürüm için pilot doğrulamasını ve istemci geçiş takvimini aşağıdaki adımlarla yürüt.

## Ofis istemcilerinde tek seferlik manuel geçiş

1. Bilinen son çalışan eski imzalı yükleyiciyi ve istemciye ait uygulama profili ile ayarların yedeğini koru. Pilot bilgisayarda kurulum dizinini, mevcut sürümü, kullanıcı profilini ve ofis bağlantısını kaydet. İlk yeni imzalı paket başarıyla doğrulanana kadar mevcut kurulum kullanılabilir.
2. Yeni sertifikanın yalnız açık `.cer` kopyasını güvenilir yönetim kanalıyla ulaştır. DER dosyasının SHA-256'sını ve parmak izini yukarıdaki değerlerle bağımsız olarak karşılaştır. Onaylı pilotta yönetici olarak `scripts/set-office-signing-trust.ps1 -Action Trust -ExpectedComputerName <pilot> -PublicCertificate <yeni-cer> -Thumbprint <yeni-parmak-izi> -CertificateSha256 <açık-der-sha256>` çalıştır. Betik, kod imzalama amaçlı sertifikayı LocalMachine Root ve TrustedPublisher depolarına ekler.
3. İlk yeni sertifikalı kararlı sürüm için tam commit ve etikete ait `verify-release.yml` sonucu başarılı olmalı. Yetkili kaynaktan yükleyiciyi ve checksum'u indir. Yayın üstverisindeki SHA-256, `SHA256SUMS.txt` ve yerel `Get-FileHash -Algorithm SHA256` sonucu birebir eşleşmeli. Boyut, ürün sürümü, Authenticode `Valid`, yeni yayıncı parmak izi ve zaman damgasını kontrol et. Uygun doğrulama makinesinde SignTool `verify /pa /all /tw` sıfırla çıkmalı. Herhangi bir uyuşmazlıkta dur.
4. Eski istemci eski parmak izine sabitlenmiş olduğundan geçiş paketini uygulama içinden kuramaz. Uygulamayı kapat, doğrulanmış yükleyiciyi mevcut kurulumun üzerine elle çalıştır ve aynı Windows kullanıcısıyla aç. Sürümü, kurulu `HasarBotu.exe` imzasını, profil/ayarların korunduğunu ve ofis bağlantısını doğrula. Sonraki yeni imzalı güncellemenin uygulama içinden normal akışla kabul edildiğini pilotta doğrula. Sonra diğer istemcilere aynı adımları uygula.
5. Pilot başarısızsa yaygın istemci geçişini durdur. Bakım onayıyla önceki doğrulanmış eski imzalı yükleyiciyi kur ve gerekirse kaydedilen profili geri al. Eski sertifika güvenini kaldırmadan önce geri dönüş gereksinimini ve geçmiş doğrulama yapan imzalama makinesini değerlendir. Windows güvenlik denetimlerini devre dışı bırakma.

## Doğrulama ve açık işler

- Node.js 26.14.0 ile hedefli imzalama, imza politikası, yayın varlığı, yayın üstverisi ve ofis senkronizasyonu testleri 15/15 geçti. Masaüstü güncelleyici testleri 12/12 geçti. İki PowerShell betiği ayrıştırıldı. Ayrı bir PowerShell süreci global mutex doluyken çalıştırıldı ve çıkış kodu 2 ile durdu.
- Son kararlı yayın `v0.1.113`, commit `b5bf449caf2d889ef915bf03e23fbd90df6ce9a0`. Salt okunur kontrolde GitHub doğrulaması `46834700867`, anonim kanal bilgileri, checksum ve 113.086.808 baytlık yükleyicinin SHA-256'sı geçti. SignTool Windows'un zincir köküne güvenmediğini bildirdi. **Yerel önceki sürüm doğrulaması ve yayın hazır oluşu engelli.** İmzalama makinesinde yetkili güven kurulumundan sonra `node scripts/finalize-signed-release.mjs --check-previous` çalıştırılmalı. Yedekteki eski açık sertifikanın parmak izi doğrulandı ve özel anahtar içermediği görüldü. Açık DER SHA-256 değeri `9102780AC2CF1BB125F057AD1F12877C523C0151454B7B8BDAA478750AEA5BE0`. Yalnızca bu dosyayı ve doğru imzalama makinesini onayladıktan sonra eski sertifika için aynı güven betiğini kullan. [v0.1.113 doğrulama koşusu](https://github.com/Josquexecute/HasarBotuV2/actions/runs/46834700867)
- GitHub koşusu `46899500819`, `a905d53bd3cd872aac6e4a39ec0b9a4efe36f0c6` üzerinde “Kedi resumes motion when the account setting is cleared” adımında başarısız. Bu senaryo, yeniden açılan hesap ayarındaki hareket kısıtlaması kaldırılınca Kedi penceresindeki `reducedMotion` değerinin `false` olmasını bekliyor. Migrasyondaki `assistant-main.mjs` ve `native-pointer.mjs` değişiklikleri fiziksel imleç ve göz takibini kapsıyor. Hata noktası ve ilgili uygulama davranışı için migrasyonda bir düzeltme bulunmadı. İstenen test kapsamı nedeniyle Electron Kedi senaryosu yeniden çalıştırılmadı. [Başarısız CI koşusu](https://github.com/Josquexecute/HasarBotuV2/actions/runs/46899500819/job/143524881421)
- PFX dosyası ve parolası kullanılmadı. Yedekler ve sertifika güven depoları değiştirilmedi. Yayın modu çalıştırılmadı. Görev etkinleştirme, ofis sunucusu veya istemci işlemi, commit, push, merge, yayın ve dağıtım yapılmadı.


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

- İlk kararlı sürüm, ayrı yayın yetkisi alındığında `HASARBOTU_APPROVE_SIGNER_TRANSITION` değişkeni tam etikete (örneğin `vX.Y.Z`) eşit olacak şekilde onaylanır. İmzalı yayın aracı yeni yayımlayıcıyla imzalanmış ilk kararlı sürümü doğruladıktan sonra bu geçiş onayını tekrar istemez. İlk yayına geçişte eski istemciler için yukarıdaki el ile kurulum adımları ve bağımsız EXE özeti duyurulur.

## 3 Aralık 2026 — Node 26, PostgreSQL 19 ve sertifika geçişi

Testler `migrate/node-26-lts` çalışma ağacında Node 26.14.0 ile yürütüldü. Veritabanı testleri yeni, loopback'e bağlı ve sentetik verili kümeler kullandı. Tarihsel derlemeler kendi kaynakları ve kilit dosyalarıyla `.local/baseline-af43a9c` ve `.local/baseline-48cd6d5` altında oluşturuldu.

- **Kedi / 46899500819.** Karakterin `reducedMotion` değeri, Chromium'un `prefers-reduced-motion` medya sorgusu ile hesap tercihinin birleşimidir. Özgün test sistem tercihinin açık olduğu gerçek Electron koşusunda CI ile aynı adımda başarısız oldu. CI günlükleri çalıştırıcının efektif medya sorgusu değerini kaydetmiyor. Harness artık bu girdiyi iki yeniden yaratılan pencerede CDP üzerinden denetliyor. Hesap tercihi tek başına bakışı sabit tutuyor, hesap seçimi kaldırıldığında sistem tercihi hareketi engellemeye devam ediyor ve sistem izin verdiğinde piksel değişimiyle bakış hareketi doğrulanıyor. Üretim animasyon kodu ve test süreleri değişmedi. İlk düzenlemenin iki denemesi kapsam dışına taşan fixture referansı nedeniyle başarısız oldu. Bu referanslar geri alındı ve son kod art arda üç tam Electron koşusunda 125'er kontrolü geçti (`.local/kedi-green-dec03.log`, koşular 3–5). [CI koşusu](https://github.com/Josquexecute/HasarBotuV2/actions/runs/46899500819)
- **PostgreSQL 17.11 → 19.0.** 80 migration, 138 tablo, 443 indeks, sıralama, her sürümde 8 eşzamanlı bağlantı, zorlanan restore hatasının transaction geri alması ve başarılı restore eşitliği doğrulandı. Identity CLI 1/1, database 87/87 ve API klasör kimliği/tescil/kurtarma 62/62 geçti (`.local/pg-upgrade-dec03.log`).
- **0001–0077 ve 0078 geri dönüşü.** Ayrı PostgreSQL 19 veritabanına tam 77 migration uygulandı. Pre-0078 `af43a9ca5abf358f58d9ea0556293c14ffab9b0c` API'sinin varsayılan yanıtı breakdown alanını gizliyor, ayrıntı uç noktasından güncel breakdown okunabiliyor. Test artık eski API'nin ayrıntılı yazma sonucunu ileriye geçişte gelen güncel değerle ve önceden arşivlenmiş breakdown ile ayrı ayrı kıyaslıyor. İlk eski beklenti bu farktan dolayı başarısız oldu, düzeltilmiş koşu 1/1 geçti (`.local/rollback-exact-fixed-dec03.log`).
- **V2 kalıcılık.** V2'yi ve 0079'u ekleyen `b97a89f` öncesindeki `48cd6d51af0bc9a7a593ff6bcd6d8733fb92ee00` API'si kullanıldığında 8/8 geçti. Pre-0078 API'si 0078 sonrası ayrı breakdown sütununu okuyamadığı için yanlış referansla ilk koşu 7 geçti, 1 başarısız oldu. Bu iki geri dönüş testi ayrı tarihsel sürümler gerektiriyor (`.local/rollback-v2-correct-dec03.log`).
- **Yükseltilmiş Windows fixture'ları.** Keşif 144/144, OAuth/XML/ACL 28/28, File Agent kontrollü aktivasyon 16/16 geçti. File Agent kanıtı korumalı ve tek Administrators ACE'liydi. Rapor SHA-256'sı ve makine ayarları/servis durumunun korunması doğrulandı. Node/WinSW sürüm ve XML geri dönüş testi geçti. Yükseltme normal UAC ile gerçekleşti.
- **Sertifika.** Ana çalışma ağacındaki açık DER, PowerShell ve NSIS kancası migrasyon ağacına taşındı. İmzalı yapılandırma gömülü dosyaları hash ile doğruluyor. İlk geçiş onayı doğrulanmış önceki imzalı varlığın eski sertifika döneminde olup olmadığına bağlı. Önceki kararlı sürümün CI, Authenticode, SHA-256 ve zaman damgası kontrolleri korunuyor. Sertifika/paket/yayın/temizleme paketi 26/26 geçti. Gerçek electron-builder 26.15.3 ve Electron 44.12.0 ile aynı NSIS kancası kullanılarak izole imzasız derleme üretildi. Windows sonucu `NotSigned`. Bu aday kurulum veya dağıtım için kullanılmadı.
- **Tarayıcı.** Router smoke ilk koşuda başlangıç sayfasının giriş ekranını yeni belge yüklenmeden okudu. Test artık boş sekmeden doğrudan korumalı rotaya CDP navigasyonu yapıyor. Yeniden koşu iki çözünürlükte geçti. Alan portalı Chromium, Firefox ve WebKit 108/108, gerçek tarayıcı/HTTP/PostgreSQL/File Agent ile 5 ve 10 kullanıcı eşzamanlı yükleme, canlı API 6/6, ek Node entegrasyon paketi 51/51 geçti.
- **API geçiş yöneticisi.** Yükseltilmiş yönetici suite'i 57/57 geçti. İlk koşu çalışma ağacında olmayan sabit Node 24 yolunda durdu. Bu yol yerine seçilebilir yerel Node yürütücüsü kullanıldı. Sahte ön kontrol planlarına Node hedef alanları eklendi ve servis durdurma noktasına gelmeden oluşan hatalar artık asıl istisnayı gösteriyor. PostgreSQL 17.11 ile yükseltilmiş bağımsız restore kanıtı 18/18 geçti. Yerel çalışma ağaçlarında bulunmayan, sabit manifestli 0.1.91 runtime paketi nedeniyle gerçek operatör backup/migration ve yerel PostgreSQL discovery/streaming restore alt testleri atlandı. Bunlar için güncel API veya sentetik manifest ikame edilmedi.

### İmzalı kabulde kalanlar

- Yetkili imzalama makinesindeki eski imza zinciri güveni önceki devrin açık engeli. Bu koşuda güven deposuna yazılmadı ve önceki imzalı sürüm yeniden indirilmedi.
- Gerçek imzalı, zaman damgalı aday ile anlık görüntülü Windows misafiri gerekli. Temiz kurulum, eski sürümden aynı profille yükseltme, kök zaten güvenilirken yeniden kurulum, açık onayın/UAC'nin reddi ve sonraki imzalı otomatik güncelleme bu ortamda çalıştırılamadı. Bozuk DER ve güven yokken sessiz durma izole NSIS fixture'ında doğrulandı.
- Git üzerinden veya yerel paket aracıyla yayın/deploy işlemi yapılmadı. Ofis sunucusu, üretim veritabanı, otomatik yayın görevleri ve PFX kullanılmadı.

### Kapsamlı koşu

- `npm run lint`, `npm run typecheck`, `npm run build`, `npm run check:deploy` ve `git diff --check` geçti.
- `npm test` çalışma alanlarında 3.876 geçti, 0 başarısız, 8 atlandı. Masaüstü 302 geçti ve 1 atlandı. Bu koşudaki Kedi kanıtı 125/125, önceki üç bağımsız koşu ile birlikte dört başarılı koşu. Canlı API'nin altı testi ve opt-in tarihsel API geri dönüş testi ayrı koşularda geçti. Windows WebKit SameSite testi kendi platform koşuluyla atlandı.
- Yayın doğrulama komutunun standart yetkili tek koşusu, `office-network-state.tests.ps1` sentetik ACL sahibini ayarlayamadığı için kod 1 ile durdu. Bu fixture normal UAC ile 15/15, ardından zincirde sırada olan release Node testleri ayrı komutta 49/49 geçti. Diğer tamamlanan adımlar klasör keşfi 2/2, canlı API 6/6, public HTTPS 34/34, kimlik bakımı 1/1, ofis başlangıç 24/24 ve ağ sertifikası 17/17. Zincir tek komut olarak yeniden koşturulmadı.
- Ham çıktı `.local/dec03-release-checks/hasarbotu-release-checks` ve `.local/*-dec03.log` altında. Geniş Electron koşusu için önceki varsayılan Kedi kanıtı yedeklendi ve hash eşitliğiyle geri kondu. Yeni 125/125 kanıt ayrı dosyada. Alan portalının üretilen kabul ve çoklu kullanıcı raporları kendi varsayılan kanıt dizinlerinde yenilendi.
- İlk standart koşuda araç yolları verilmediği için atlanan beş Caddy/WinSW testi, mevcut yerel fixture ikilileriyle yükseltilmiş Windows oturumunda tamamlandı. Ofis ağ paketi 13/13 geçti, 0 atlandı. Gerçek Windows SCM senaryoları benzersiz yerel fixture servislerini kullandı ve sonunda fixture servislerinin kalmadığı doğrulandı. Kurucu fixture'ı güvenlik duvarı ve zamanlayıcı işlemlerini taklit etti.
- Son düzenlemelerden sonra lint, typecheck ve build yeniden sıfır koduyla tamamlandı. Yeni PostgreSQL prova kümelerinde çalışan `postmaster.pid` kalmadı.

## 3 Aralık 2026 — Gerçek imzalı yerel NSIS kabul adayı

`migrate/node-26-lts` çalışma ağacında, Node.js 26.14.0, electron-builder 26.15.3, Electron 44.12.0, NSIS 3.0.4.1 ve Windows SDK SignTool 10.0.28000.0 ile 0.1.114 adayı üretildi. `package-desktop-signed.mjs` gerçek NSIS derlemesini zorunlu `--publish never` ile tamamladı. Kalıcı Windows imzalama ayarları süreç ortamına alındı. SignTool, `CurrentUser\My` deposundaki sabit kimliği kullandı. SHA-256 imzalar `https://timestamp.sectigo.com` üzerinden RFC3161 damgası aldı. Adaya ofis erişimi gerektirmeyen şema 3 `.test` profili gömüldü. Bu dosya yerel kabul adayıdır.

| Dosya | Boyut (bayt) | Dosyanın SHA-256 özeti | Sectigo zaman damgası (UTC+03:00) |
| --- | ---: | --- | --- |
| `apps/desktop/release/signed/HasarBotu-Setup-0.1.114.exe` | 113.253.608 | `f15c1c617f3fcadf7a970e4b8cf65edab2eb1ec5ba988accadcbc6d63a837e12` | 08:04:15 |
| `apps/desktop/release/signed/win-unpacked/HasarBotu.exe` | 247.284.992 | `7d96dcff92c41356bf701e3e38d82a8de275c780260b7ce8bdbacf7ff8a31b0f` | 08:03:53 |

- Her iki dosya için Authenticode `Valid`, imzalayan parmak izi `7DFD74E020F8AAAA36FDF0C7F65115029C837793`, RFC3161 imzalayanı `Sectigo Public Time Stamping Signer R37`. SignTool `verify /pa /all /tw /v` her dosyada bir SHA-256 imzasını doğruladı ve kod 0 döndürdü. Yükleyiciden çıkarılan uygulama EXE'sinin SHA-256 değeri tablodaki uygulama EXE'siyle eşleşti.
- Yükleyicinin 13 NSIS veri bloğu statik olarak okundu. Çıkarılan 1.374 baytlık DER, kaynak açık sertifikasıyla birebir eşleşti. DER SHA-256 `DFDB74D49F485CF4EDF346282E0CC7CA43FEDA7FB37780558B4526F405A42838`, parmak izi beklenen değer, `HasPrivateKey=False`. İlgili PowerShell doğrulama betiği de kaynakla satır sonları normalize edilerek eşleşti. Paket yükünün 172 envanter girdisi ile 1.267 ASAR girdisinde anahtar/sertifika dosyası adı bulunmadı. NSIS bloklarında ve ASAR'da PEM özel anahtar işareti bulunmadı.
- Altı ilgili JavaScript betiği Node 26.14.0 ile sözdizimi kontrolünden geçti. İmzalama, yayın politikası ve açık sertifika/NSIS fixture testleri 8/8 geçti. Fixture, değiştirilmiş DER ve makine güveni yokken sessiz kurulumun reddini kapsadı. Önceki 3.876 test yeniden çalıştırılmadı.
- İlk manuel geçiş için aday etiketine tam eşleşen `HASARBOTU_APPROVE_SIGNER_TRANSITION` onayı gerekiyor. Yayın betiğinin yürütülen gövdesiyle, Git ve GitHub çağrıları taklit edilerek altı senaryo geçti. Doğrulanmış eski yayın varken onaysız ve farklı etiketli denemeler durdu. Tam etiketli onaydan sonra masaüstü CI kapısı uygulandı. Önceki doğrulanmış yayın yeni imzalayana aitken ek onay gerekmedi ve CI kapısı yine uygulandı. Önceki doğrulama başarısız olduğunda, eski ve yeni imzalayan için akış durdu. Aday imzası, SHA-256, zaman damgası ve kararlı yayından hemen önce önceki yayını yeniden doğrulama kontrolleri kod incelemesiyle teyit edildi. Önceki kararlı paketin eski zincir güveniyle ilgili daha önce kaydedilen engel bu aşamada yeniden sınanmadı.
- Windows 26H2, derleme 26300 üzerinde Windows Sandbox (`Containers-DisposableClientVM`) ve Hyper-V (`Microsoft-Hyper-V-All`) salt okunur sorguda devre dışı (`InstallState=2`). Hypervisor çalışmıyor. İşlemci firmware sanallaştırması ve SLAT açık. Kullanıma hazır başka bir yerel Windows sanallaştırma ortamı bulunamadı. Temiz kurulum ve ilk güven için Windows Sandbox yeterli. Eski sürüm profili, anlık görüntüler ve güncelleme senaryoları için Hyper-V veya eşdeğer yalıtılmış bir Windows VM gerekli.
- Gerçek imzalı paketle Windows misafirinde dokuz kabul senaryosu bekliyor. Temiz kurulum, otomatik makine güveni, eski sürüm yükseltmesi, veri ve ayarların korunması, önceden güvenilen sertifika, yönetici onayının reddi, değiştirilmiş sertifikanın reddi, yeni imzalı otomatik güncelleme ve geçersiz/yanlış imzalı güncellemenin reddi çalıştırılamadı.
- Ham paketleme, SignTool, NSIS envanteri ve geçiş kanıtı `.local/signed-acceptance-20261203-050343` altında. PFX/parola erişimi, ana makine güven deposu değişikliği, bileşen etkinleştirme, yeniden başlatma, üretim/ofis işlemi, Git değişikliği yayımlama, dağıtım veya otomatik görev etkinleştirme yapılmadı.

## 4 Aralık 2026 — v0.1.115 iç ofis dağıtımı

- v0.1.115 kararlı yayın doğrulaması `47271120315` başarılı. Kimlikli ortak API kanalının etkin manifesti v0.1.104. v0.1.115 aday manifesti pilot dizininde hazır. Erişilebilen ofis sunucusunun makine kapsamındaki kayıtlı kurulum sürümü v0.1.115. Pilot v0.1.104 dizini paketten çıkarılmış istemci içeriyor. Gerçek kurulu ve oturumlu v0.1.104 ile kontrollü iç kanal indirmesi, NSIS yükseltmesi ve yeniden açılışta oturumun korunması doğrulanınca kademeli dağıtıma geçilecek. Paylaşılan manifest değiştirilmedi.
- Dokümantasyon gönderimi `47272676266`, yayımlanmış masaüstü sürümü için yeniden yayın hazırlığı istediği için durdu. `3b1b2cf` ile `main` üzerindeki yalnız dokümantasyon gönderimleri sürüm ön kontrolünü, yayın notu üretimini ve yayın notu artefaktını atlıyor. Normal CI adımları çalışıyor. Kod değişiklikleri, yayın notu kaynakları ve elle çalıştırılan yayın akışı mevcut sürüm kapısını kullanıyor.
