const $ = selector => document.querySelector(selector)
const content = $('#content')
let data, view = 'home', busy = false, search = '', result, preview
const alertFilter = {text:'',state:'',reason:''}
const services = { api:'HasarBotu API', 'file-agent':'Dosya servisi', 'folder-discovery':'Klasör tarama', 'field-portal':'Saha portalı',
  'lan-https':'Yerel ağ HTTPS', 'network-discovery':'Ağ keşfi','office-gateway':'Ofis ağ geçidi','office-remote':'Uzaktan erişim' }
const names = {source:'Ana kaynak',agent:'Dosya servisi',photo:'Saha fotoğrafları',archive:'Değer kaybı arşivi',output:'Değer kaybı çıktıları'}
const statuses = {ready:'Kimlik eşleşti',missing:'Kimlik dosyası yok',mismatch:'Kimlik uyuşmuyor',absent:'Klasör bulunamadı',
  blocked:'Okunamadı',unproven:'Kayıt kimliği eksik',unlinked:'Konum bağlı değil'}
const differences = {ATTESTATION_SHA256_MISMATCH:'Yerel içerik kaynak kanıtından farklı',PCLOUD_DB_ROW_NOT_FOUND:'pCloud dizininde kayıt yok',
  EMPTY_SERVER_COPY:'Sunucu kopyası boş (0 bayt)',EMPTY_CLOUD_COPY:'pCloud kopyası boş (0 bayt). Sunucudaki kopyayı koruyun.',
  TRACKED_CONTENT_CHANGED:'Belge kayıtlı sürümden farklı',NOT_TRACKED:'Kayıtta olmayan ek belge',TRACKED_FILE_MISSING:'Kayıtlı belge klasörde yok',
  FILE_MISSING_FROM_TARGET:'Yerel kopyası yok',NO_ATTESTATION_FOR_CURRENT_REVISION:'Güncel içerik kanıtı eksik',
  PCLOUD_CONFLICT_NAME_PATTERN:'Eşitleme çakışması',LOCAL_FILE_READ_BLOCKED:'Dosya kilitli veya okunamadı'}
const actions = {verify:'Konum doğrulama',service:'Servis yönetimi',scan:'Klasör tarama',backup:'Yedekleme',settings:'Ayar değişikliği',correct:'Plaka düzeltme',
  preserve:'İki sürümü koruma',refreshContent:'İçerik doğrulama',dispute:'Plaka talebi iptali',resolveMove:'Taşıma kilidini doğrulama',
  releasePlan:'Yarım kalan işlemi doğrulama',sourceCheck:'Kaynak kontrolü',completeMissing:'Eksik kopyaları tamamlama',
  alignCopies:'Sunucu kopyalarını eşleştirme',restoreEmpty:'Boş fotoğrafları tamamlama',
  marker:'Kimlik dosyası',recover:'Arşivden geri alma',migrate:'Disk geçişi',restore:'Ayarları geri yükleme'}
const reasons = {folder_relocation_plate_in_use:'Plaka başka bir dosyada kullanılıyor.',folder_relocation_rename_conflict:'Hedef klasör zaten var.',
  folder_relocation_content_changed:'Klasördeki belgeler kayıtla uyuşmuyor. Asıl klasörü kontrol edip tekrar tarayın.',
  folder_relocation_backup_failed:'Yedek doğrulanamadı. Boş alanı kontrol edip yeniden tarayın.',
  folder_workspace_identity_ambiguous:'Aynı kimliği taşıyan birden fazla klasör var.',
  folder_relocation_content_identity_required:'Klasörü tanımak için yeterli belge yok.',
  source_previous_path_exists:'Önceki klasör hâlâ mevcut. İki klasörü kontrol edin.',
  folder_relocation_cloud_identity_missing:'Kaynak klasörün kimliği doğrulanamadı.',folder_relocation_plate_target_missing:'Klasör adı plaka ile eşleşmedi.',
  folder_relocation_operation_active:'Dosyada başka bir işlem sürüyor.',folder_relocation_rename_failed:'Klasör adı değiştirilemedi. Açık belgeleri ve izinleri kontrol edin.'}
const date = value => value ? new Date(value).toLocaleString('tr-TR',{dateStyle:'short',timeStyle:'short'}) : 'Bilinmiyor'
const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const button = (id,title,style='') => `<button class="${style}" data-id="${id}">${title}</button>`
const pill = (ok,txt) => `<span class="pill ${ok?'ok':'warn'}">${esc(txt)}</span>`
const line = (title,desc,action) => `<div class="line"><div><strong>${esc(title)}</strong><small>${esc(desc)}</small></div>${action}</div>`
const metric = (name,value,desc) => `<section><span>${name}</span><strong>${esc(value)}</strong><small>${esc(desc)}</small></section>`
const go = (id,title) => button('go-'+id,title)
function notice(msg,type='') {
  const el = $('#notice')
  el.hidden = !msg
  el.className = type
  el.textContent = msg
}
function home() {
  const {scan,health,db,paths,backup,photo} = data
  const running = data.services.filter(item => item.State === 'Running').length
  const down = data.services.length-running
  const fresh = scan && Date.now()-Date.parse(scan.checkedAt) < Math.max(180000,data.interval*3000)
  const valid = fresh && scan.integrity === 'PASS'
  const issues = []
  if (!health || !db || down || photo !== 'Running') issues.push(line('Bağlantıları kontrol edin', 'Duran servisleri ve saha görevini inceleyin.',go('services','Servisleri aç')))
  if (!valid) issues.push(line(fresh?'Tarama tamamlanamadı veya inceleme gerekiyor':'Güncel tarama sonucu yok',scan?.code ?? 'Tarayıcı çalışıyorsa yeni sonuç bekleyin.',button('scan','Yeniden tara')))
  const count=data.alerts?.items.length ?? data.problems?.length
  if (count || !data.alerts || data.alerts.notices.length) issues.unshift(line(
    count ? count+' kayıtta klasör uyarısı var' : 'Klasör kontrolü eksik',
    data.alerts?.notices[0] ?? 'Plaka, dosya numarası ve önerilen işlemleri inceleyin.',button('review','Klasör uyarılarını aç','primary')))
  for (const path of paths) if (!path.available) issues.push(line(names[path.name]+' okunamadı',path.path,go('storage','Yolları incele')))
  if (backup.result || Date.now()-Date.parse(backup.last)>36*3600000) issues.push(line('Yedeklemeyi kontrol edin',date(backup.last),go('history','Yedekler')))
  return `<section class="hero ${issues.length?'attention':''}"><div class="row"><div><h3>${count?count+' kayıtta klasör uyarısı var':issues.length?'Kontrol gerekiyor':'Temel kontroller geçti'}</h3>
    <p>${health?'API yanıt veriyor':'API yanıt vermiyor'} · ${db?'Veritabanı bağlı':'Veritabanına erişilemiyor'} · ${data.local?'Yerel disk':'pCloud'}</p></div>
    ${button('go-cases','Plaka kontrol et','primary')}</div></section>
    <div class="grid">${metric('Aktif dosya',db?.active ?? '—',db?db.total+' kayıt içinde':'Sayı alınamadı')}
    ${metric('Taranan klasör',scan?.discovered ?? '—',date(scan?.checkedAt))}
    ${metric('Çalışan servis',running+' / '+data.services.length,down?down+' servis duruyor':'PostgreSQL dahil')}</div>
    ${issues.length?'<section><h2>İncelenecekler</h2>'+issues.join('')+'</section>':''}
    <section><h2>Klasör ve kayıt kontrolü</h2>
    ${line('Liste görünürlüğü', (scan?.checked??'—')+' dosya kontrol edildi · '+(scan?.missing??'—')+' eksik',pill(valid,valid?'Doğrulandı':fresh?'İncelenmeli':'Güncel değil'))}
    ${line('Klasör taraması',(scan?.deferred??'—')+' ertelendi · '+(scan?.waiting??'—')+' kimlik bekliyor',button('scan','Yeniden tara'))}
    ${line('Son yedekleme görevi',date(backup.last),pill(!backup.result,backup.result?'Kod '+backup.result:'Tamamlandı'))}</section>`
}
function servicePage() {
  return `<section><h2>Windows servisleri</h2><p>Bu panel NetBird ve SSH üzerinden bağlanır. Servisin durdurulması açık dosya işlemlerini kesebilir.</p>`+
    data.services.map((item,i)=>{
      const name = item.Name.replace(/^hasarbotu-/,'')
      const on = item.State === 'Running'
      const buttons = name in services && (on || item.State==='Stopped')
        ? on ? button('restart-'+i,'Yeniden başlat')+button('stop-'+i,'Durdur','danger') : button('start-'+i,'Başlat','primary')
        : ''
      return line(services[name] ?? 'PostgreSQL 19',item.Name,pill(on,on?'Çalışıyor':item.State==='Stopped'?'Durdu':item.State)+buttons)
    }).join('')+line('Saha fotoğraf görevi','Windows Görev Zamanlayıcı',pill(data.photo==='Running',data.photo==='Running'?'Çalışıyor':data.photo))+'</section>'
}
function storage() {
  return `<section><div class="row"><h2>Sunucudaki klasörler</h2>${pill(true,data.local?'Yerel disk':'pCloud')}</div>
    ${data.paths.map(p=>line(names[p.name],p.path,pill(p.available,p.available?'Erişildi':'Okunamadı'))).join('')}
    <p>Yollar sunucudaki yönetici oturumundan denetlenir. Bir kullanıcının klasör izni farklı olabilir.</p>
    ${data.disks.map(d=>`<h3>${esc(d.drive)} · ${esc(d.fs)} · ${d.free} GB boş / ${d.size} GB</h3><progress aria-label="Disk kullanımı" value="${d.size-d.free}" max="${d.size}"></progress>`).join('')}</section>
    ${data.local?'':`<section><h2>Yerel diske geçiş</h2>
    <p>Önce bağımsız yedek alın. Ana kaynağı arşivle birlikte ve çıktıları iki ayrı boş NTFS dizinine kopyalayın. Dosya servisi hesabına her iki dizinde alt klasörleri kapsayan Değiştirme izni verin.</p>
    <p>Kaynakları bağlı tutun. Geçiş dosya kopyalamaz. Ön kontrol adları, boyutları ve kimlikleri karşılaştırır. Uygulama sırasında servisler durur ve içerikler SHA-256 ile karşılaştırılır.</p>
    <label>Ana klasör<input id="main" placeholder="D:\\Ofis\\Dosyalar"></label>
    <label>Değer kaybı çıktı klasörü<input id="target" placeholder="D:\\Ofis\\Ciktilar"></label>
    <label><input type="checkbox" id="empty"> Çıktı alanının hiç kullanılmadığını doğruladım ve boş bir dizinle başlayacağım.</label>
    ${button('preview','Kopyayı kontrol et','primary')}<div id="approval"></div></section>`}`
}
function settings() {
  return `<section><h2>Tarama ve belge takibi</h2>
    <label>Tarama aralığı (saniye)<input type="number" min="15" max="900" step="1" id="seconds" value="${data.interval}"></label>
    <p>15 ile 900 saniye arasında bir süre seçin. Kısa aralıklar sunucu yükünü artırır.</p>
    <label><input type="checkbox" id="track" ${data.tracking?'checked':''}> Yeni belgeleri otomatik takip et</label>
    <p>Önceki ayarlar kaydedilir. Sadece değişen ayarın bağlı olduğu çalışan servis yeniden başlatılır.</p>
    ${button('settings','Ayarları uygula','primary')}</section>`
}
function history() {
  return `<section><h2>Günlük yedekleme</h2>
    ${line('Son görev • '+date(data.backup.last),'Sonraki görev • '+date(data.backup.next),button('backup','Şimdi yedekle','primary'))}
    <p>Windows görev sonucu ${esc(data.backup.result)}. Sıfır, görevin hatasız sonlandığını gösterir. Yedeğin geri yüklenebilirliği ayrıca sınanmalıdır.</p></section>
    <section><h2>Ayar yedekleri</h2>${data.backups.map(b=>line(date(Number(b.id)),b.migration?'Depolama geçişi • elle incelenmeli':b.description,b.migration?'':button('restore-'+b.id,'Geri yükle'))).join('')||'Henüz ayar değişikliği yapılmadı.'}</section>
    <section><h2>Panel işlem geçmişi</h2>${data.journal.map(j=>line(actions[j.action]??j.action,date(j.time),pill(j.status==='ok',({started:'Başladı',ok:'Tamamlandı',failed:'Başarısız'})[j.status]))).join('')||'Henüz işlem yok.'}</section>`
}
function alerts() {
  const report=data.alerts
  if (!report) return '<section><h2>Güncel uyarı listesi alınamadı</h2><p>Bağlantıyı ve sunucu sürümünü kontrol edin.</p>'+
    (data.problems??[]).map((p,i)=>line(p.office,'Önceki sunucu sürümünden alınan kayıt',button('find-'+i,'İncele'))).join('')+'</section>'
  const refresh=data.refresh
  const running=refresh?.status==='RUNNING'
  const when=refresh?.previous??report.sourceCheckedAt
  const progress=running ? (refresh.stage==='READING_SOURCE_BYTES'?'Belge içerikleri doğrulanıyor.':'Dosya adları ve sürümler denetleniyor.')+
    (refresh.previous?' Önceki uyarılar kontrol bitene kadar listede kalır.':'')+' Sonuç için Yenile’ye basın.'
    : Number.isInteger(refresh?.files)?refresh.cases+' klasörde '+refresh.files.toLocaleString('tr-TR')+' belge kaydı kontrol edildi.':''
  const types=new Map()
  for(const item of report.items) for(const {title} of item.reasons) types.set(title,(types.get(title)??0)+1)
  const open=report.items.filter(item=>item.lifecycleStatus==='open').length
  const closed=report.items.filter(item=>item.lifecycleStatus==='closed').length
  if(!types.has(alertFilter.reason)) alertFilter.reason=''
  if(!open&&!closed) alertFilter.state=''
  const option=(value,label,selected)=>`<option value="${esc(value)}"${selected===value?' selected':''}>${esc(label)}</option>`
  return `<section><h2>${report.items.length} kayıt</h2>
    <p>Son tam tarama ${date(report.scannedAt)}${data.local?'':' · Kaynak kontrolü '+date(when)}</p>
    ${progress?'<p>'+esc(progress)+'</p>':''}
    ${report.notices.map(text=>'<p role="alert">'+esc(text)+'</p>').join('')}
    <div class="actions">${button('scan','Yeniden tara')}${data.local||running?'':button('sourceCheck','Kaynak kontrolünü yenile')}</div></section>`+
    (report.items.length?`<section><div class="alert-filters">
      <label>Uyarılarda ara<input id="alert-text" type="search" maxlength="40" placeholder="Plaka veya dosya no" value="${esc(alertFilter.text)}"></label>
      ${open||closed?`<label>Dosya durumu<select id="alert-state"><option value="">Tümü</option>
        ${option('open','Açık ('+open+')',alertFilter.state)}${option('closed','Kapalı ('+closed+')',alertFilter.state)}</select></label>`:''}
      <label>Uyarı türü<select id="alert-reason"><option value="">Tüm uyarılar</option>
      ${[...types].map(([title,n])=>option(title,title+' ('+n+')',alertFilter.reason)).join('')}</select></label>
      ${button('resetAlerts','Filtreleri temizle')}</div><p role="status" id="alert-results"></p>`+report.items.map((item,i)=>
      `<article class="folder-alert"><div class="row"><h3>${esc(item.plate)} · ${esc(item.office??'Kayıt eşleşmedi')}${item.archived?' · Arşiv':item.lifecycleStatus==='open'?' · Açık':item.lifecycleStatus==='closed'?' · Kapalı':''}</h3>
        ${button('find-'+i,item.office?'İncele':'Diskte ara','primary')}</div>${reasonsFor(item)}</article>`).join('')+'</section>':
      report.notices.length?'':'<section>Bekleyen klasör uyarısı yok.</section>')
}
function filterAlerts() {
  const output=$('#alert-results')
  if(!output) return
  const normalize=value=>value.toLocaleUpperCase('tr-TR').replace(/[\s./-]+/g,'')
  const query=normalize(alertFilter.text)
  let matches=0
  document.querySelectorAll('.folder-alert').forEach((el,i)=>{
    const item=data.alerts.items[i]
    el.hidden=!!((query&&!normalize(item.plate).includes(query)&&!normalize(item.office??'').includes(query))||
      (alertFilter.state&&alertFilter.state!==item.lifecycleStatus)||
      (alertFilter.reason&&!item.reasons.some(r=>r.title===alertFilter.reason)))
    if(!el.hidden) matches++
  })
  output.textContent=matches?matches+' kayıt gösteriliyor.':'Bu filtrelerle eşleşen uyarı yok.'
}
function reasonsFor(item) {
  return item?.reasons.map(r=>`<p class="folder-reason"><strong class="${r.level==='blocked'?'blocked':''}">${esc(r.title)}</strong> ${esc(r.step)}</p>`).join('')??''
}
function cases() {
  return `<section><h2>Dosya bul</h2><p>Plakanın en az üç karakterini veya ofis numarasını girin. Arşivdeki kayıtlar da aranır.</p>
    <form class="row" id="lookup"><input class="grow" aria-label="Plaka veya ofis numarası" id="query" maxlength="32" required minlength="3" placeholder="Örnek 34 ABC 123 veya 2026/123" value="${esc(search)}">
    <button class="primary">Dosyayı ara</button></form>
    <div class="actions">${button('folders','Diskte plaka ara')}<small>Kayda bağlanmamış ofis klasörlerini de gösterir.</small></div></section>`+
    (data.alerts?.items.length?'<div class="actions">'+button('review','Klasör uyarıları ('+data.alerts.items.length+')')+'</div>':'')+
    (result?.folders?`<section><h2>Diskteki ofis klasörleri</h2>
    ${result.folders.map(f=>line(f.folder,f.office||'Bu konuma bağlı kayıt bulunamadı.',pill(f.office&&!f.archived,f.archived?'Arşiv':f.office?'Bağlı':'Bağsız'))).join('')||'Tanınan bir plaka klasörü bulunamadı.'}
    ${result.more?'<p>İlk 20 sonuç gösteriliyor.</p>':''}<div class="actions">${button('scan','Yeniden tara')}</div></section>`:
    (!result?'':result.items.length? result.items.map((item,i)=>`<section>
    <div class="row"><h2>${esc(item.plate)} · ${esc(item.office)}</h2>${pill(!item.archived&&!item.pending,item.pending?'Düzeltme bekliyor':item.archived?'Arşiv':'Aktif')}</div>
    <p><code>${esc(item.folder??'Klasör bağlantısı yok')}</code></p>
    ${reasonsFor(data.alerts?.items.find(p=>p.caseId===item.id))}
    ${item.move_id?`<h3>Önceki taşıma kilitli</h3><p>Önceki konum <code>${esc(item.previous_folder)}</code></p>
      ${item.canResolveMove?button('resolveMove-'+i,'Taşımayı doğrula ve kilidi kaldır','primary'):
        '<p>Hedef ve klasör kimlikleri doğrulanmadan veya başka bir işlem sürerken kilit kaldırılamaz. Konumları kontrol edip yeniden tarayın.</p>'}`:
      item.move_resolved?'<p>Önceki taşıma doğrulandı. Eski kilit kaldırıldı.</p>':''}
    ${item.pending&&item.issue?'<p>'+esc(reasons[item.issue]??item.issue)+'</p>':''}
    ${item.retry?'<p>Taşıma öncesi içerik doğrulanamadı. İçerikleri karşılaştırın. Doğrulama tamamlanınca HasarBotu’nda yeniden planlayın.</p>':''}
    ${line('Kaynak klasör',data.local?'Yerel disk':'pCloud',pill(item.source==='ready',statuses[item.source]))}
    ${line('Dosya servisi','Sunucudaki çalışma klasörü',pill(item.agent==='ready',statuses[item.agent]))}
    ${line('Kayıt durumu','Dosya servisinin son konum doğrulaması',pill(item.verification==='verified',({missing:'Doğrulanamadı',pending:'Bekliyor',verified:'Doğrulandı'})[item.verification]??'Konum yok'))}
    ${item.canInspect?'<div class="actions">'+button('proof-'+i,'İçerikleri karşılaştır')+
      (item.canVerify?button('verify-'+i,'Yeniden doğrula','primary'):'')+'</div>':''}
    ${item.repairable?button('marker-'+i,'Eksik kimliği tamamla'):''}
    ${item.source==='ready'&&item.agent==='ready'?'<p>İki klasörde de kayıtlı işaret dosyası bulundu. Belge ve pCloud kimliği ayrıca kontrol edilir.</p>':'<p>Yeniden taradıktan sonra sonucu kontrol edin. Çakışan bir kimliğin üzerine yazılmaz.</p>'}
    <div id="report-${i}"></div>
    ${item.pending?`<div class="actions">${button('scan','Yeniden tara')}</div>
    <details><summary>Plaka talebini iptal et</summary>
    <label>İptal gerekçesi<input id="reason-${i}" maxlength="250"></label>
    ${button('dispute-'+i,'İptal et ve mevcut klasörü doğrula')}</details>`:`<details><summary>${item.archived?'Arşivden geri al':'Plakayı düzelt'}</summary>
    ${item.archived?'':`<label>Doğru plaka<input id="plate-${i}" maxlength="32"></label><p>Bağlı klasörün adının da düzeltilmesi istenir.</p>`}
    <label>İşlem gerekçesi<input id="reason-${i}" maxlength="250"></label>
    ${button((item.archived?'recover-':'correct-')+i,'Talep oluştur')}</details>`}</section>`).join('')+
    (result.more?'İlk 20 sonuç gösteriliyor. Aramayı daraltın.':''):'<section>Bu aramayla kayıt bulunamadı. Klasör yeni açıldıysa taramayı çalıştırın.<div class="actions">'+button('scan','Yeniden tara')+'</div></section>'))
}
function render() {
  $('#alert-count').textContent=data?.alerts ? String(data.alerts.items.length)+(data.alerts.notices.length?' !':'') : '—'
  document.querySelectorAll('nav button').forEach(b=>{
    if (b.dataset.view===view) { b.setAttribute('aria-current','page'); $('h1').textContent=view==='alerts'?'Klasör uyarıları':b.textContent }
    else b.removeAttribute('aria-current')
  })
  content.innerHTML = data ? ({ home,alerts,cases,services:servicePage,history,storage,settings })[view]() : ''
  if(view==='alerts') filterAlerts()
}
function select(next) {
  view=next
  preview=null
  notice('')
  render()
  window.scrollTo(0,0)
  if(view==='cases') $('#query')?.focus()
}
function inputs() {
  return {main:$('#main').value.trim(), target:$('#target').value.trim(),emptyOutput:$('#empty').checked}
}
function setBusy(value) {
  busy=value
  document.querySelectorAll('button,input,select').forEach(el=>{el.disabled=value})
}
async function request(input) {
  const res=await window.office.run(input)
  if(res.error) throw Object.assign(Error(res.error),{disconnected:res.disconnected})
  return res
}
async function run(req) {
  if (busy) return
  if (req.action==='proof') {
    const i=result.items.findIndex(item=>item.id===req.id)
    delete result.items[i].token
    $('#report-'+i).replaceChildren()
  }
  setBusy(true)
  notice(req.action==='migrate'?'Doğrulama ve geçiş sürüyor. Pencereyi açık tutun.':req.action==='preview'?'Klasörler karşılaştırılıyor…':'Ofis sunucusuna bağlanıyor…','busy')
  try {
    const res=await request({...req,signature:data?.signature})
    if(res.cancelled) return notice('')
    if(req.action==='proof') {
      const n=res.counts
      const i=result.items.findIndex(item=>item.id===req.id)
      result.items[i].token=res.alignmentToken??res.missingToken??res.emptyToken??res.token
      const report=$('#report-'+i)
      report.innerHTML=res.issues.map(entry=>line(entry.path,differences[entry.reason]??'Doğrulama bekliyor','')).join('')+
        (res.more?'<p>İlk 60 fark gösteriliyor.</p>':'')+
        (res.alignmentToken?'<h3>Aynı içerik başka adla bulundu</h3>'+
          res.alignments.map(pair=>line(pair.from,'pCloud’daki konum → '+pair.to,'')).join('')+
          '<p>Eski sunucu kopyaları yedekte saklanır. pCloud’a yazılmaz. Diğer farklar için işlemden sonra tekrar karşılaştırın.</p>'+
          (res.renames?'<p>'+esc(res.renames)+' dosyanın adındaki harf farkı da sunucuda düzeltilir.</p>':'')+
          button('alignCopies-'+i,'Yedekle ve sunucu adlarını eşleştir','primary'):'')+
        (res.missingToken?`<p>pCloud’a ${res.uploads} dosya, sunucuya ${res.downloads} dosya kopyalanacak. ${res.renames} dosyanın adındaki harf farkı düzeltilecek. Bilerek kaldırılan belge varsa devam etmeyin.</p>`+
          button('completeMissing-'+i,'Yedekle ve eksik kopyaları tamamla','primary'):'')+
        (res.emptyToken?'<p>'+esc(res.emptyCopies)+' boş fotoğraf sunucuda yedeklenip pCloud’daki doğrulanmış kopyasıyla tamamlanacak. Dolu belgeler ve pCloud değişmez.</p>'+
          button('restoreEmpty-'+i,'Yedekle ve boş fotoğrafları tamamla','primary'):'')+
        (res.issues.some(entry=>entry.reason==='EMPTY_SERVER_COPY')&&!res.emptyToken&&!res.missingToken&&!res.alignmentToken?
          '<p>'+esc(res.emptyBlocked??'Boş kopya güvenle tamamlanamadı. pCloud sürüm geçmişini ve kayıtlı belgeyi kontrol edip kaynak kontrolünü yenileyin.')+'</p>':'')+
        (res.token?'<p>pCloud sürümü aynı adla kalır. Sunucu sürümü “Sunucu” ekiyle kaydedilir. İkisi de önce yedeklenir.</p>'+
          button('preserve-'+i,'İki sürümü de koru','primary'):'')+
        (res.canRepair && n.missingProof && !(n.localOnly+n.cloudOnly+n.conflicts+n.waiting)?button('refreshContent-'+i,'Eksik kanıtları tamamla'):'')+
        (res.ready && n.ok && !res.issues.length && result.items[i].plan_move?
          button('releasePlan-'+i,'İşlemi doğrula ve kilidi kaldır','primary'):
          res.canRepair && n.ok && !res.issues.length && result.items[i].retry?'<p>Belgeler doğrulandı. HasarBotu’nda yeniden planlayabilirsiniz.</p>':'')
      if (res.workspace) return notice(req.office+' • '+n.ok+' belge kayıtla eşleşti, '+n.conflicts+' fark var. '+
        (n.conflicts?'Kayıt geçmişiyle farkları aşağıda inceleyin. Güncel kopyaları ve yedeği kontrol edip yeniden tarayın.':'Klasör kimliğini ve hedef adı doğrulamak için yeniden tarayın.'),n.conflicts?'warn':'')
      notice(req.office+' • '+n.ok+' doğrulandı, '+n.missingProof+' içerik kanıtı eksik, '+n.localOnly+' pCloud kaydı yok, '+n.cloudOnly+' yerel kopya eksik, '+n.conflicts+' çakışma, '+n.waiting+' bekliyor.'+
        (n.localOnly+n.cloudOnly+n.conflicts?' Aşağıdaki farkları ve önerilen işlemi inceleyin.':'')+(!n.ok&&!res.issues.length?' Klasör içeriği doğrulanamadı.':''),res.issues.length||!n.ok?'warn':'')
    } else if(req.action==='search'||req.action==='folders') {
      result=res
      notice('')
      render()
    } else if(req.action==='preview') {
      preview=res
      notice('Ön kontrol geçti.')
      $('#approval').innerHTML=`<h3>${res.folders} klasör · ${res.files} dosya</h3>
        <p>Dış yazımları durdurun. Tüm istemcileri kapatın. Servisler başladıktan sonra eski diske otomatik dönüş yapılmaz. Masaüstü klasör erişimi için yeni paylaşımı her bilgisayarda eşleyin.</p>
        <label>Onay için YEREL DİSKE GEÇ yazın<input id="confirm"></label>${button('migrate','Geçişi başlat','danger')}`
    } else {
      const next=req.action==='status'?res:await request({action:'status'})
      data=next
      $('#connection').textContent='SSH ile bağlı'
      $('footer').classList.add('on')
      $('#time').textContent='Son kontrol '+new Date().toLocaleTimeString('tr-TR')
      if(view==='cases' && search) {
        const action=result?.folders?'folders':'search'
        result=null
        render()
        result=await request({action,search})
      }
      render()
      notice(res.message??'')
    }
  } catch(err) {
    if(req.action==='status'||err.disconnected) {
      data=result=preview=null
      render()
      $('#connection').textContent='Bağlantı kurulamadı'
      $('footer').classList.remove('on')
      $('#time').textContent=''
      if(err.disconnected) content.innerHTML=`<section><h2>Ofis bağlantısını kontrol edin</h2>
        <p>Bağlantı kurulana kadar klasör uyarıları ve işlem sonuçları alınamaz.</p>
        <ol><li>Her iki bilgisayarda NetBird’ü açın. Bağlantı durumunda Connected yazdığını ve karşı bilgisayarın bağlı olduğunu kontrol edin.</li>
        <li>Connecting yazısı kalırsa ofis bilgisayarının internet bağlantısını ve NetBird bağlantısını kontrol edin. Windows Aygıt Yöneticisi’nde Ağ bağdaştırıcıları altında WireGuard Tunnel uyarısı olup olmadığına bakın.</li>
        <li>Bağlantı varsa ofis bilgisayarında Windows Hizmetleri’ni açıp OpenSSH SSH Server hizmetinin çalıştığını kontrol edin.</li></ol>
        <p>Sağ üstteki Yenile’ye basın. Önceki işlemin sonucunu Yedek ve geçmiş bölümünden kontrol edin.</p></section>`
    }
    else if(req.action==='search'||req.action==='folders') { result=null; render() }
    notice(err.message,'fail')
  } finally {
    setBusy(false)
    if (req.action==='proof' && !$('#notice').classList.contains('fail')) {
      const index=result?.items?.findIndex(item=>item.id===req.id)
      const proof=$('#report-'+index)
      if (proof?.textContent) { proof.tabIndex=-1;proof.focus();proof.scrollIntoView?.({block:'nearest'}) }
      else window.scrollTo(0,0)
    } else window.scrollTo(0,0)
  }
}
document.addEventListener('submit',event=>{
  event.preventDefault()
  search=$('#query').value.trim()
  run({action:'search',search})
})
document.addEventListener('input',event=>{
  if(event.target.closest('.alert-filters')) {
    alertFilter.text=$('#alert-text').value
    alertFilter.state=$('#alert-state')?.value??''
    alertFilter.reason=$('#alert-reason').value
    filterAlerts()
  }
  if (preview && event.target.id!=='confirm') {preview=null;$('#approval').replaceChildren()}
})
document.addEventListener('click',event=>{
  const b=event.target.closest('button')
  if(!b||busy) return
  if(b.id==='refresh') return run({action:'status'})
  if(!data) return
  if(b.dataset.view) return select(b.dataset.view)
  if(!b.dataset.id) return
  const [action,i]=b.dataset.id.split('-')
  if(action==='resetAlerts'){
    Object.assign(alertFilter,{text:'',state:'',reason:''})
    render()
    return $('#alert-text').focus()
  }
  if(action==='review') return select('alerts')
  if(action==='find') {
    const item=(data.alerts?.items??data.problems)[i]
    result=null
    search=item.office??item.plate
    select('cases')
    return run({action:item.office?'search':'folders',search})
  }
  if(action==='go') return select(i)
  if(action==='folders') {
    search=$('#query').value.trim()
    return run({action,search})
  }
  if(action==='settings') return run({action,interval:$('#seconds').valueAsNumber,tracking:$('#track').checked})
  if(action==='preview') return run({action,...inputs()})
  if(action==='migrate' && preview) return run({action,...inputs(),confirm:$('#confirm').value,token:preview.token})
  if(action==='restore') return run({action,id:i})
  if(['restart','start','stop'].includes(action)) {
    const service=data.services[i]
    return run({action:'service',command:action,name:service.Name.replace(/^hasarbotu-/,''),before:service.State})
  }
  if(['correct','recover','marker','verify','proof','dispute','refreshContent','preserve','resolveMove','releasePlan','completeMissing','alignCopies','restoreEmpty'].includes(action)) {
    const item=result.items[i]
    return run({action,search,id:item.id,current:item.plate,office:item.office,location:item.location,version:item.version,
      reason:$('#reason-'+i)?.value,plate:$('#plate-'+i)?.value,token:item.token,moveId:action==='releasePlan'?item.plan_move:item.move_id})
  }
  run({action})
})
render()
run({action:'status'})
