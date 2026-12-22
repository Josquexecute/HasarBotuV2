# HasarBotu Ofis Kontrol

Masaüstündeki **HasarBotu Ofis Kontrol** kısayolunu açın. Bu araç yönetici bilgisayarındaki mevcut NetBird ve OpenSSH bağlantısını kullanır. Ofis uygulaması kapalıyken de çalışır. Durumu yenilemek için **Yenile** düğmesini kullanın. Bilgisayarı kilitlemeden başka birine bırakmayın.

## Plaka listede yoksa

1. **Plaka ve klasör** bölümünde plaka veya ofis numarası ile arayın. Arşivdeki kayıtlar da görünür. Arşivdeyse kaydı kontrol edip gerekçe ile geri alma talebi verin.
2. **Diskte plaka ara** ile ofis kapsamındaki tanınan plaka klasörlerini bulun. Dosya numarası aramak için **Dosyayı ara** düğmesini kullanın. Disk taraması büyük arşivlerde zaman alabilir.
3. **Yeniden tara** ile ofis tarayıcısına kontrol talebi iletin. Bu işlem doğrulanmış eşleşmelerin kaydını güncelleyebilir. Yeni klasörlerin iki kararlı taramada görülmesi gerekebilir. Son tarama zamanını ve ertelenen kayıt sayısını **Genel bakış** ekranından kontrol edin.
4. Plaka yanlışsa ofis numarasını ve klasörü kontrol edin. **Plakayı düzelt** bölümüne yeni plakayı ve gerekçeyi girin. Klasör bağlıysa tarayıcı ad değişikliğini doğrular. Sonucu ofis numarası ile tekrar arayın.

Yeni plaka için klasör oluşturmayın. Çalışma klasörü yeniden oluşmuşsa tarayıcı benzersiz klasör işaretini ve kayıtlı belgelerin içeriklerini denetler. Eşleşmede klasörü ve kayıt bilgilerini yedekler, adı değiştirir ve pCloud yeni adı doğruladığında kaydı günceller. Eşleşme yoksa nedenini dosya kartında görebilirsiniz. Eşitlemeden sonra **Yeniden tara** seçeneğini kullanın. Yanlış bir istek için **Plaka talebini iptal et** ile eski konumu yeniden doğrulatın.

## Kapanışta belgeler çakışıyorsa

1. **Plaka ve klasör** bölümünde dosyayı arayın ve **İçerikleri karşılaştır** seçeneğini kullanın.
2. Klasör kimliği ve pCloud sürümü doğrulanmışsa **İki sürümü de koru** iki kopyayı önce yedekler. pCloud sürümü aynı adla kalır. Sunucu kopyasına “Sunucu” ve içeriğini tanımlayan kısa bir kod eklenir. Eşitleme bekleniyorsa tekrar karşılaştırıp işlemi tamamlayın.
3. Yalnızca kanıt eksikse **Eksik kanıtları tamamla** seçeneğini kullanın. Doğrulama bitince HasarBotu kapanış ekranında **Güncel Veriyi Yükle** ile yeni önizlemeyi kontrol edip onaylayın.

## Klasör açılmıyorsa

- **Kaynak klasör** ve **Dosya servisi** satırları, sunucudaki dizinde masaüstü uygulamasının kullandığı kimliğin bulunup bulunmadığını gösterir. Eşleşme, klasördeki her belgenin okunabildiğini kanıtlamaz.
- **Genel bakış → Kayıtları göster** üzerinden son kaynak kontrolünde bekleyen veya konumu doğrulanamayan dosyalara ulaşın. **İncele → İçerikleri karşılaştır** ile o andaki yerel dosyalar ve pCloud revizyon kanıtları arasındaki farkları görün. İlk 60 sorun dosya adıyla listelenir. Gece kontrolünün özetindeki kayıtlar bir sonraki taramaya kadar kalabilir.
- Konum doğrulanamadıysa ve iki kimlik eşleşiyorsa **Yeniden doğrula** seçeneğini kullanın. Araç eksik içerik kanıtlarını bağımsız kaynaktan tamamlar. Yalnızca iki tarafta da eşleşen içeriklerle yeni doğrulama işi açar. Son kararı dosya servisi verir. Eksik veya çakışan belgeleri silmez, değiştirmez.
- **Eksik kimliği tamamla** yalnız doğrulanmış, çakışmasız kayıtta kullanılabilir. Yeni işaret dosyasını kaynağa yazar. Mevcut bir kimliği değiştirmez. pCloud kullanırken kopyaya ulaşması için eşitlemeyi bekleyin.
- İki satır da yeşilse ilgili bilgisayarda HasarBotu içinden ana klasörü yeniden seçin. Yıl klasörlerini içeren dizini seçin. Ağ paylaşımı kullanılıyorsa önce Gezginde aynı hesapla erişimi kontrol edin.
- Klasör uyuşmazsa içeriği başka bir aracın kaydına bağlamayın. Aynı plakaya ait birden çok kayıt olabilir.

## Sunucu ve ayarlar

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
