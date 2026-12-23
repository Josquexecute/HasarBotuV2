const { app, BrowserWindow, ipcMain, dialog, session } = require('electron')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const request = require('./connection.cjs')

app.setPath('userData', join(app.getPath('appData'), 'HasarBotu Ofis Kontrol'))
const url = pathToFileURL(join(__dirname,'index.html')).href
let win
let busy = false
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { win?.restore(); win?.focus() })
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc,_permission,done) => done(false))
    win = new BrowserWindow({ width:1190, height:820, minWidth:960, minHeight:680,
      backgroundColor:'#f3f6fa', autoHideMenuBar:true,
      webPreferences:{ preload:join(__dirname,'preload.cjs'), nodeIntegration:false, sandbox:true, contextIsolation:true, devTools:false } })
    win.removeMenu()
    win.webContents.setWindowOpenHandler(() => ({action:'deny'}))
    win.webContents.on('will-navigate',event => event.preventDefault())
    win.on('close', event => { if (busy) event.preventDefault() })
    ipcMain.handle('office',async (event, input) => {
      if (event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== url || busy) return {error:'İşlem sürüyor.'}
      busy = true
      try {
        const { action } = input
        if (!['search','status','preview','folders','proof'].includes(action)) {
          const messages = {
            service:'Servis işlemi • ' + input.name + ' / ' + ({start:'Başlat',stop:'Durdur',restart:'Yeniden başlat'})[input.command],
            settings:'Tarama ve belge takibi ayarlarını kaydet',
            migrate:'Yazımları durdur ve yerel diske geç',
            restore:'Önceki ayarları geri yükle',
            backup:'Günlük yedekleme görevini çalıştır',
            scan:'Klasörleri yeniden tara ve doğrulanan kayıtları uzlaştır',
            sourceCheck:'pCloud kaynak kontrolünü başlat. Belgeler değiştirilmez, eşleşen içeriklerin kanıtları güncellenir.',
            resolveMove:'Eski ve yeni konumu doğrula. Taşıma tamamlanmışsa yalnızca eski kilidi kaldır. Dosyanın durumu ve belgelerin yeri değişmez.',
            releasePlan:'İşlemi doğrula ve kilidi kaldır. İki kopya ve diğer konum kontrol edilerek eski plan yedeklenir. Dosyanın durumu değişmez.',
            marker:'Eksik kimlik dosyasını oluştur',
            verify:'Kaynağı kontrol et ve dosya servisine yeniden doğrulama gönder',
            preserve:'İki sürümü yedekle ve koru. Sunucu kopyası ayrı adla kaydedilecek, pCloud kopyası eski adıyla kalacak.',
            restoreEmpty:'Boş sunucu fotoğraflarını yedekle ve doğrulanmış pCloud kopyalarıyla tamamla. Dolu dosyalar ve pCloud değişmez.',
            refreshContent:'Eşleşen dosyaların eksik içerik kanıtlarını tamamla',
            completeMissing:'Listelenen tek kopyaları yedekleyip eksik oldukları tarafa kopyala. İçeriği aynı olan büyük/küçük harf farklarını sunucuda düzelt. Çakışan dosyalar değiştirilmez.',
            alignCopies:'Aynı içeriklerin sunucudaki adlarını ve konumlarını pCloud ile eşleştir. Eski kopyaları yedekte sakla. pCloud’a yazılmaz.',
            dispute:'Plaka düzeltme talebini iptal et ve mevcut klasörü yeniden doğrulamaya gönder',
            correct:'Plakayı ve klasör adını değiştir • ' + input.plate,
            recover:'Arşivdeki kayıt için geri alma talebi oluştur'
          }
          if (!messages[action]) return {error:'Geçersiz işlem.'}
          const result = await dialog.showMessageBox(win,{type:'warning',buttons:['Vazgeç','Uygula'],defaultId:0,cancelId:0,
            title:'Ofis sunucusu',message:messages[action],
            detail:input.id && input.office ? 'Dosya ' + input.office + ' • ' + input.current :
              action === 'migrate' ? 'Yeni diske yazıldıktan sonra pCloud’a otomatik dönüş yapılmaz. Tüm istemcileri kapatın ve pCloud’a dışarıdan yazmayı durdurun.' :
              'Canlı ofis sunucusunu etkiler. Servis ve ayar değişiklikleri bağlantıları kesebilir.'})
          if (!result.response) return {cancelled:true}
        }
        return await request(input)
      } catch {
        return { disconnected:true,error:'Sunucudan yanıt alınamadı. NetBird ve SSH bağlantısını kontrol edin. İşlem yaptıysanız tekrar denemeden önce durumu yenileyin.' }
      } finally { busy = false }
    })
    win.loadURL(url)
  })
}
