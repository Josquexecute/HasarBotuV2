import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'

test('Office Control identifies an old move, restricts the action to a verified selection and refreshes the case',async t=>{
  const file=name=>readFile(new URL(name,import.meta.url),'utf8')
  const {window}=new JSDOM(await file('index.html'),{runScripts:'outside-only'})
  t.after(()=>window.close())
  const item={id:'case',office:'2026/12',plate:'34 TST 123',version:4,location:3,move_id:'move',previous_folder:'old/<unsafe>'}
  const requests=[]
  window.scrollTo=()=>{}
  window.office={run:async input=>{
    requests.push(input)
    if (input.action==='status') return {services:[],db:{},paths:[],backup:{},signature:'session',
      problems:item.move_id?[{office:item.office,verification:'verified',blocked_move:true}]:[]}
    if (input.action==='search') return {items:[item]}
    if (input.action==='resolveMove') {
      Object.assign(item,{move_id:null,canResolveMove:false,move_resolved:true})
      return {message:'Tamamlandı'}
    }
    throw Error('Unexpected request')
  }}
  window.eval(await file('ui.js'))
  const tick=()=>new Promise(resolve=>setImmediate(resolve))
  const get=s=>window.document.querySelector(s)
  await tick()
  get('[data-id=review]').click()
  get('[data-id=find-0]').click()
  await tick()
  assert.match(get('#content').textContent,/Önceki taşıma kilitli/)
  assert.equal(get('unsafe'),null)
  assert.equal(get('[data-id=resolveMove-0]'),null)
  item.canResolveMove=true
  get('#query').form.requestSubmit()
  await tick()
  get('[data-id=resolveMove-0]').click()
  await tick()
  const command=requests.find(req=>req.action==='resolveMove')
  assert.deepEqual([command.moveId,command.id,command.version,command.location,command.office,command.signature],
    ['move','case',4,3,item.office,'session'])
  assert.match(get('#content').textContent,/Eski kilit kaldırıldı/)
  assert.equal(get('[data-id=resolveMove-0]'),null)
})

test('folder alerts on home lead to the exact case or disk search, distinguish missing checks and escape values',async t=>{
  const file=name=>readFile(new URL(name,import.meta.url),'utf8')
  const {window}=new JSDOM(await file('index.html'),{runScripts:'outside-only'})
  t.after(()=>window.close())
  const reasons=[{code:'case_not_fresh',level:'blocked',title:'İşlem durdu',step:'Belgeleri karşılaştırın.'}]
  const item={id:'case',office:'2026/1',plate:'34 ABC 123',canInspect:true,lifecycleStatus:'open'}
  const alerts={notices:['Son tarama başarısız.'],items:[{...item,caseId:item.id,reasons},{office:null,plate:'<test>',reasons:[{...reasons[0],title:'Farklı <tür>'}]}]}
  const requests=[]
  window.scrollTo=()=>{}
  window.office={run:async input=>{
    requests.push(input)
    if (input.action==='status') return {services:[],db:{},paths:[],alerts,signature:'session',backup:{}}
    if (input.action==='search') return {items:[item]}
    if (input.action==='folders') return {folders:[]}
    return {cancelled:true}
  }}
  window.eval(await file('ui.js'))
  const tick=()=>new Promise(resolve=>setImmediate(resolve))
  const get=s=>window.document.querySelector(s)
  await tick()
  assert.match(get('.hero').textContent,/2 kayıtta klasör uyarısı/)
  get('[data-id=review]').click()
  assert.equal(get('[role=alert]').textContent,alerts.notices[0])
  assert.equal(get('test'),null)
  assert.match(get('#content').textContent,/<test>/)
  const filter=(id,value)=>{
    get(id).value=value
    get(id).dispatchEvent(new window.Event('input',{bubbles:true}))
  }
  filter('#alert-state','open')
  assert.match(get('#alert-results').textContent,/1 kayıt/)
  filter('#alert-text','34abc123')
  assert.equal(get('[data-id=find-0]').closest('article').hidden,false)
  filter('#alert-reason','Farklı <tür>')
  assert.match(get('#alert-results').textContent,/eşleşen uyarı yok/)
  get('[data-id=resetAlerts]').click()
  assert.match(get('#alert-results').textContent,/2 kayıt/)
  get('[data-id=sourceCheck]').click()
  await tick()
  assert.equal(requests.at(-1).signature,'session')
  assert.equal(requests.at(-1).action,'sourceCheck')
  get('[data-id=find-0]').click()
  await tick()
  assert.equal(requests.at(-1).search,item.office)
  assert.ok(get('[data-id=proof-0]'))
  assert.match(get('#content').textContent,/İşlem durdu/)
  get('[data-id=review]').click()
  filter('#alert-reason','Farklı <tür>')
  assert.equal(get('[data-id=find-0]').closest('article').hidden,true)
  get('[data-id=find-1]').click()
  await tick()
  assert.equal(requests.at(-1).action,'folders')
  assert.equal(requests.at(-1).search,'<test>')
  alerts.items=[]
  get('[data-view=alerts]').click()
  assert.doesNotMatch(get('#content').textContent,/Bekleyen klasör uyarısı yok/)
  alerts.notices=[]
  get('[data-view=alerts]').click()
  assert.match(get('#content').textContent,/Bekleyen klasör uyarısı yok/)
})

test('Control clears invalid previews and explains how to recover from a lost connection',async t=>{
  const file=name=>readFile(new URL(name,import.meta.url),'utf8')
  const {window}=new JSDOM(await file('index.html'),{runScripts:'outside-only'})
  t.after(()=>window.close())
  const get=s=>window.document.querySelector(s)
  const tick=()=>new Promise(resolve=>setImmediate(resolve))
  const item={id:'case',office:'2026/1',plate:'34 ABC 123',canInspect:true}
  let offline=true, first=true
  window.scrollTo=()=>{}
  window.office={run:async input=>{
    if (offline) return {error:'Yanıt alınamadı.',disconnected:true}
    if (input.action==='status') return {services:[],db:{},paths:[],backup:{},signature:'ok',
      refresh:{status:'RUNNING',stage:'READING_SOURCE_BYTES',previous:'2026-12-01T10:00:00Z'},
      alerts:{notices:['Kaynak kontrolü sürüyor.'],items:[{...item,reasons:[]}]}}
    if (input.action==='search') return {items:[item]}
    if (input.action==='proof'&&first) {
      first=false
      return {counts:{conflicts:1},token:'old',issues:[]}
    }
    return {error:'pCloud eşitleme sırasında değişti.'}
  }}
  window.eval(await file('ui.js'))
  await tick()
  assert.match(get('#content').textContent,/WireGuard Tunnel/)
  assert.equal(get('#alert-count').textContent,'—')
  offline=false
  get('#refresh').click()
  await tick()
  get('[data-view=alerts]').click()
  assert.match(get('#content').textContent,/Önceki uyarılar/)
  assert.equal(get('[data-id=sourceCheck]'),null)
  get('[data-id=find-0]').click()
  await tick()
  get('[data-id=proof-0]').click()
  await tick()
  assert.ok(get('[data-id=preserve-0]'))
  get('[data-id=proof-0]').click()
  await tick()
  assert.equal(get('[data-id=preserve-0]'),null)
  assert.match(get('#notice').textContent,/eşitleme/)
  offline=true
  get('[data-id=proof-0]').click()
  await tick()
  assert.match(get('#content').textContent,/NetBird/)
  assert.equal(get('[data-id=proof-0]'),null)
  assert.equal(get('#time').textContent,'')
})

test('the panel sends the selected case, current preview and configuration when keeping both versions',async t=>{
  const file=name=>readFile(new URL(name,import.meta.url),'utf8')
  const {window}=new JSDOM(await file('index.html'),{runScripts:'outside-only'})
  t.after(()=>window.close())
  const item={id:'case',office:'2026/1',plate:'34 ABC 123',version:5,location:2,canInspect:true,retry:true}
  let align=false,empty=false
  const requests=[]
  window.scrollTo=()=>{}
  window.office={run:async input=>{
    requests.push(input)
    if (input.action==='status') return {services:[],db:{},paths:[],problems:[],signature:'session',backup:{}}
    if (input.action==='search') return {items:[item]}
    if (input.action==='proof' && empty) return {emptyToken:'empty',emptyCopies:1,counts:{conflicts:1},issues:[{path:'test.jpg',reason:'EMPTY_SERVER_COPY'}]}
    if (input.action==='proof' && align) return {alignmentToken:'align',alignments:[{from:'old.jpg',to:'new/<photo>.jpg'}],counts:{localOnly:1},issues:[]}
    if (input.action==='proof') return {token:'preview',counts:{conflicts:1},issues:[{path:'<sample>.jpg',reason:'ATTESTATION_SHA256_MISMATCH'}]}
    return {cancelled:true}
  }}
  window.eval(await file('ui.js'))
  const tick=()=>new Promise(resolve=>setImmediate(resolve))
  await tick()
  const get=s=>window.document.querySelector(s)
  get('[data-view=cases]').click()
  get('#query').value=item.office
  get('#query').form.requestSubmit()
  await tick()
  assert.equal(get('[data-id=preserve-0]'),null)
  get('[data-id=proof-0]').click()
  await tick()
  assert.match(get('#report-0').textContent,/<sample>\.jpg/)
  get('[data-id=preserve-0]').click()
  const request=requests.at(-1)
  assert.equal(request.action,'preserve')
  assert.equal(request.id,item.id)
  assert.equal(request.token,'preview')
  assert.equal(request.signature,'session')
  await tick()
  align=true
  get('[data-id=proof-0]').click()
  await tick()
  assert.match(get('#report-0').textContent,/new\/<photo>\.jpg/)
  assert.equal(get('photo'),null)
  assert.equal(get('[data-id=completeMissing-0]'),null)
  assert.equal(get('[data-id=preserve-0]'),null)
  get('[data-id=alignCopies-0]').click()
  await tick()
  assert.equal(requests.at(-1).action,'alignCopies')
  assert.equal(requests.at(-1).token,'align')
  empty=true
  get('[data-id=proof-0]').click()
  await tick()
  assert.match(get('#report-0').textContent,/Sunucu kopyası boş/)
  assert.equal(get('[data-id=preserve-0]'),null)
  assert.equal(get('[data-id=alignCopies-0]'),null)
  get('[data-id=restoreEmpty-0]').click()
  await tick()
  assert.equal(requests.at(-1).action,'restoreEmpty')
  assert.equal(requests.at(-1).token,'empty')
  item.pending=true
  get('#query').form.requestSubmit()
  await tick()
  assert.ok(get('[data-id=dispute-0]'))
  assert.ok(get('[data-id=scan]'))
})
