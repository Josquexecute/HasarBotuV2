# HasarBotu Ofis Kontrol

Masaüstündeki **HasarBotu Ofis Kontrol** kısayolunu açın. Bu araç yönetici bilgisayarındaki mevcut NetBird ve OpenSSH bağlantısını kullanır. Ofis uygulaması kapalıyken de çalışır. Durumu yenilemek için **Yenile** düğmesini kullanın. Bilgisayarı kilitlemeden başka birine bırakmayın.

Bağlantı kesilirse uyarı sayısı çizgiyle gösterilir. İki bilgisayarda NetBird bağlantısını ve ofis bilgisayarında **OpenSSH SSH Server** hizmetini kontrol edin. Bağlantı geri geldiğinde **Yenile** düğmesine basın. Yarım kalmış görünen bir işlemi tekrarlamadan önce **Yedek ve geçmiş** ile dosyanın güncel durumunu inceleyin.

## Plaka listede yoksa

1. **Plaka ve klasör** bölümünde plaka veya ofis numarası ile arayın. Arşivdeki kayıtlar da görünür. Arşivdeyse kaydı kontrol edip gerekçe ile geri alma talebi verin.
2. **Diskte plaka ara** ile ofis kapsamındaki tanınan plaka klasörlerini bulun. Dosya numarası aramak için **Dosyayı ara** düğmesini kullanın. Disk taraması büyük arşivlerde zaman alabilir.
3. **Yeniden tara** ile ofis tarayıcısına kontrol talebi iletin. Bu işlem doğrulanmış eşleşmelerin kaydını güncelleyebilir. Yeni klasörlerin iki kararlı taramada görülmesi gerekebilir. Son tarama zamanını ve ertelenen kayıt sayısını **Genel bakış** ekranından kontrol edin.
4. Plaka yanlışsa ofis numarasını ve klasörü kontrol edin. **Plakayı düzelt** bölümüne yeni plakayı ve gerekçeyi girin. Klasör bağlıysa tarayıcı ad değişikliğini doğrular. Sonucu ofis numarası ile tekrar arayın.

Yeni plaka için klasör oluşturmayın. Çalışma klasörü yeniden oluşmuşsa tarayıcı benzersiz klasör işaretini ve kayıtlı belgelerin içeriklerini denetler. Eşleşmede klasörü ve kayıt bilgilerini yedekler, adı değiştirir ve pCloud yeni adı doğruladığında kaydı günceller. Eşleşme yoksa nedenini dosya kartında görebilirsiniz. Eşitlemeden sonra **Yeniden tara** seçeneğini kullanın. Yanlış bir istek için **Plaka talebini iptal et** ile eski konumu yeniden doğrulatın.

## Önceki taşıma kapanışı engelliyorsa

Klasör tarayıcısı, kaynağı bulunamadığı için başarısız olmuş bir taşımanın hedefini kontrol eder. Eski konum taramada yoksa, kayıtlı klasör kimliği hedefle eşleşiyorsa ve dosya servisi yeni konumu doğrulamışsa eski kilidi kaldırır. Devam eden işlemlere, içerik çakışmalarına ve elle kurtarma gerektiren kayıtlara dokunmaz.

1. **Klasör uyarıları → İncele** yoluyla kilitli dosyayı açın. **Plaka ve klasör** bölümünde dosya numarasıyla da arayabilirsiniz.
2. Plakayı ve iki konumu kontrol edin. **Taşımayı doğrula ve kilidi kaldır** düğmesi göründüğünde seçin. Ofis Kontrol eski yolun iki depoda da bulunmadığını ve hedefin kimliğini tekrar kontrol eder. Kayıt değiştiyse dosyayı yeniden arayın. İki klasör de varsa içeriği karşılaştırın ve her iki kopyayı koruyun.
3. **Eski kilit kaldırıldı** bilgisini gördüğünüzde HasarBotu’nda kapanış penceresini yeniden açın. Kapanış onayı size aittir. Kilit kaldırma işlemi klasör taşımaz, belgeleri değiştirmez ve işlem geçmişini silmez.

## Klasör uyarılarını izleme

HasarBotu’nda yönetici hesabıyla sol menüde **Klasör uyarıları** bölümünü açın. Aynı liste **Yönetim → Klasör Bağlantıları** ekranının başında bulunur. **İncele** kayıtlı ofis numarasıyla arar. **Dosyayı aç** dosya kartına gider. Liste etkin ekranda iki dakikada bir güncellenir.

Ofis Kontrol’de **Genel bakış → Klasör uyarılarını aç** veya sol menüden **Klasör uyarıları** yolunu izleyin. Sayı, kontrol bekleyen kayıtları gösterir. Aynı dosyanın birden çok nedeni tek satırdadır. Dosya eşleşmediyse **Diskte ara** seçeneğiyle konumları inceleyin. Aynı plaka tek başına klasör sahipliğini kanıtlamaz.

İki uygulamada da **Uyarılarda ara** alanına plaka veya ofis numarası yazabilirsiniz. **Dosya durumu** ve **Uyarı türü** birlikte kullanılabilir. Önce açık dosyalara bakmak için **Açık** seçin. Türlerin yanındaki sayılar o nedenle uyarı alan dosyaları gösterir. Bir dosya birden fazla türe girebilir. Tüm listeye dönmek için **Filtreleri temizle** düğmesine basın.

1. Bir satırda **İncele → İçerikleri karşılaştır** ile belge farklarını açın. **Aynı içerik başka adla bulundu** başlığının altındaki eski ve yeni yolları kontrol edin. **Yedekle ve sunucu adlarını eşleştir** pCloud’a yazmadan sunucu kopyasını doğru yere alır. Eski kopya yedekte kalır. Ardından tekrar karşılaştırın. **Yedekle ve eksik kopyaları tamamla** yalnızca listelenen tek taraflı belgeler için kullanılabilir. Önce kopya yönlerini kontrol edin. Bilerek kaldırılan dosyalar varsa bu işlemi uygulamayın. İçeriği aynı belgelerde yalnızca harf büyüklüğü farklıysa sunucudaki ad düzeltilir.
2. **Sunucu kopyası boş** uyarısında önce **İçerikleri karşılaştır** seçeneğini açın. Eksik kopyalar da varsa önce onları inceleyin. **Yedekle ve boş fotoğrafları tamamla** yalnızca doğrulanmış bir JPEG veya PNG ile eski boş sürümü eşleştiğinde ve fotoğraf başka bir kayda bağlı olmadığında çıkar. İşlem sunucudaki boş kopyayı yedekler. pCloud’a yazmaz. Dolu kopyaları **İki sürümü de koru** ile ayrıca inceleyin.
3. Eşitleme tamamlanınca karşılaştırın. Gerekirse **Eksik kanıtları tamamla** düğmesine basın. **İşlemi doğrula ve kilidi kaldır** yalnızca iki kopya ve kayıtlı konum doğrulanmış, diğer konum boş ve işlem sonlanmışsa eski planı yedekleyip kullanımdan kaldırır. Kapanış veya yeniden açma için HasarBotu’ndan yeni işlem başlatın.
4. **Klasör uyarıları → Kaynak kontrolünü yenile** pCloud belgelerini denetler. **Yeniden tara** klasör kimliklerini ve konumlarını denetler. İşlem bittikten sonra **Yenile** ile kontrol saatlerini izleyin. Sonuç güncel değilse veya tarama yapılamadıysa uyarı listesinin eksik olabileceği belirtilir.

Kaynak denetimi sürerken son tamamlanan kontroldeki uyarılar listede kalır. Aynı adlı belgelerin içerikleri farklıysa **Belge sürümleri çakışıyor** uyarısını inceleyin. Eksik bir kopya, klasördeki diğer belgelerin kaynak kanıtlarının yenilenmesine engel olmaz. pCloud eşitlemesi sürerken karşılaştırma yapılamazsa eşitleme bitince **İçerikleri karşılaştır** düğmesine tekrar basın.

## Kapanışta belgeler çakışıyorsa

1. **Plaka ve klasör** bölümünde dosyayı arayın ve **İçerikleri karşılaştır** seçeneğini kullanın.
2. Klasör kimliği ve pCloud sürümü doğrulanmışsa **İki sürümü de koru** iki kopyayı önce yedekler. pCloud sürümü aynı adla kalır. Sunucu kopyasına “Sunucu” ve içeriğini tanımlayan kısa bir kod eklenir. Eşitleme bekleniyorsa tekrar karşılaştırıp işlemi tamamlayın.
3. Yalnızca kanıt eksikse **Eksik kanıtları tamamla** seçeneğini kullanın. Doğrulama bitince HasarBotu kapanış ekranında **Güncel Veriyi Yükle** ile yeni önizlemeyi kontrol edip onaylayın.

## Klasör açılmıyorsa

- **Kaynak klasör** ve **Dosya servisi** satırları, sunucudaki dizinde masaüstü uygulamasının kullandığı kimliğin bulunup bulunmadığını gösterir. Eşleşme, klasördeki her belgenin okunabildiğini kanıtlamaz.
- **Klasör uyarıları → İncele → İçerikleri karşılaştır** ile o andaki yerel dosyalar ve pCloud revizyon kanıtları arasındaki farkları görün. İlk 60 sorun dosya adıyla listelenir. Kaynak kontrolü kayıtları bir sonraki tam kaynak kontrolüne kadar kalabilir.
- Konum doğrulanamadıysa ve iki kimlik eşleşiyorsa **Yeniden doğrula** seçeneğini kullanın. Araç eksik içerik kanıtlarını bağımsız kaynaktan tamamlar. Yalnızca iki tarafta da eşleşen içeriklerle yeni doğrulama işi açar. Son kararı dosya servisi verir. Eksik veya çakışan belgeleri silmez, değiştirmez.
- **Eksik kimliği tamamla** yalnız doğrulanmış, çakışmasız kayıtta kullanılabilir. Yeni işaret dosyasını kaynağa yazar. Mevcut bir kimliği değiştirmez. pCloud kullanırken kopyaya ulaşması için eşitlemeyi bekleyin.
- İki satır da yeşilse ilgili bilgisayarda HasarBotu içinden ana klasörü yeniden seçin. Yıl klasörlerini içeren dizini seçin. Ağ paylaşımı kullanılıyorsa önce Gezginde aynı hesapla erişimi kontrol edin.
- Klasör uyuşmazsa içeriği başka bir aracın kaydına bağlamayın. Aynı plakaya ait birden çok kayıt olabilir.

## Sunucu ve ayarlar

API hizmetindeki `HASARBOTU_FOLDER_DISCOVERY_CONFIG` değişkeni çalışan tarayıcının yönetici erişimli `config.json` dosyasının mutlak yolunu göstermelidir. API ve tarayıcı çalışma dizinlerinde güncel `dist/cases/folder-alerts.js` ve ilgili klasör modüllerini birlikte kurun. API yapılandırma veya rapor bulunamadığında erişebildiği işlem kayıtlarını gösterir ve eksik taramayı belirtir. Kaynak kontrolü mevcut `HasarBotu-Office-Source-Attestations` görevini kullanır.

**Servisler** ekranında sekiz HasarBotu servisini ayrı ayrı yönetebilirsiniz. PostgreSQL ve saha fotoğraf görevinin durumları da gösterilir. API durduğunda tüm kullanıcıların bağlantısı kesilir. Klasör taramasını durdurmak yeni kayıtların keşfini durdurur. Dosya servisini durdurmak belge işlemlerini etkiler.

**Çalışma ayarları** ekranından tarama aralığını ve belge takibini değiştirebilirsiniz. Uygulama etkilenen ayar dosyalarının doğrulanmış bir kopyasını alır. **Yedek ve geçmiş** ekranından önceki ayarlara dönebilirsiniz. Bu yedeklerde belge veya veritabanı yoktur. **Şimdi yedekle** mevcut Windows günlük yedek görevini başlatır. Görevin kapsamı ayrıca kontrol edilmelidir.

## pCloud’dan yerel diske geçiş

1. pCloud’u bağlı tutun. Bağımsız, geri yüklenebilir belge ve veritabanı yedeği alın. **Depolama** ekranında sunucunun boş kapasitesini, kaynakları ve çıktı klasörünü kontrol edin.
2. Sunucuda iki ayrı, yeni NTFS dizini hazırlayın. Ana kaynağı değer kaybı arşivi ve gizli kimlik dosyalarıyla birlikte birincisine, çıktı dizinini ikincisine kopyalayın. Örneğin `D:\Ofis\Dosyalar` ve `D:\Ofis\Ciktilar`. Kaynakları silmeyin. Dosya hizmeti hesabına iki dizinde de alt klasör ve dosyaları kapsayan **Değiştirme** izni verin. Üretim sunucusunda bugün yalnız C sürücüsü mevcut. Örnekteki D yolunu kullanmadan önce uygun diski bağlayın.
3. Tüm kullanıcıları ve dışarıdan yazan uygulamaları durdurun. Eşitlemenin bittiğini doğrulayın. Boş çıktı seçeneği yalnızca hiç kullanılmamış alanlar içindir. Veritabanında kayıtlı çıktı alanı varsa eski alanın erişimi düzeltilmeden geçiş yapılamaz.
4. **Kopyayı kontrol et** ad, boyut ve kayıt kimliklerini karşılaştırır. Başarılı ön kontrolün ardından onay sözünü girin. Bağlantıyı açık tutun. Uygulama servisleri durdurur ve içerikleri SHA-256 ile karşılaştırır. Büyük arşivlerde bu işlem uzun sürebilir. Tarayıcı, dosya servisi, fotoğraf görevi ve makine kökleri birlikte değiştirilir. Eski kaynak ve yedekler korunur.
5. Servislerin çalıştığını, sonraki iki taramanın sorunsuz olduğunu ve dosya sayısını kontrol edin. Bir kayıt açın ve belge okuma, belge yazma, saha fotoğrafı ve çıktı alma işlemlerini sınayın. Yeni ana dizini Windows üzerinde yetkili kişilere paylaşın. Gezginde açma için her istemcide yeni ana dizini seçin. Windows paylaşımı, istemci eşlemesi ve yedekleme hedefleri otomatik değişmez.
6. Yazımlar başladıktan sonra eski diske otomatik dönülmez. Yeni yazımları korumadan eski yedekleri devreye almayın. Doğrulama tamamlanana kadar pCloud’u kapatmayın.

## Yönetici kurulumu

Bu ofisin mevcut Windows servis düzeni, görevleri, makine ayarları ve yönetici SSH takma adı kullanılır. Komutları Node.js 26 ve proje bağımlılıkları bulunan yönetici bilgisayarından, depo kökünde çalıştırın.

```powershell
.\deploy\office-control\install-server.ps1
.\deploy\office-control\install-client.ps1
```

İstemci kurulumunda paneli kapatın. Sunucu dosyaları `%ProgramFiles%\HasarBotuControl\v1`, erişimi sınırlandırılmış yedekler ve işlem geçmişi `%ProgramFiles%\HasarBotuControl\vault` altındadır. Sunucu kurulumu etkin yerel disk profilinin üzerine yazmaz. İşlemler SSH yöneticisi yetkisiyle çalışır. Dosya kararları ofis tarayıcısının mevcut aktörü ve panel işlem kimliğiyle denetim kaydına girer. Yönetici anahtarını diğer bilgisayarlara kopyalamayın.
