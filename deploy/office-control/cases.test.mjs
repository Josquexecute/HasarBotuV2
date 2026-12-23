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
  const item={id:'case',office:'2026/1',plate:'34 ABC 123',canInspect:true}
  const alerts={notices:['Son tarama başarısız.'],items:[{...item,caseId:item.id,reasons},{office:null,plate:'<test>',reasons}]}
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

test('the panel sends the selected case, current preview and configuration when keeping both versions',async t=>{
  const file=name=>readFile(new URL(name,import.meta.url),'utf8')
  const {window}=new JSDOM(await file('index.html'),{runScripts:'outside-only'})
  t.after(()=>window.close())
  const item={id:'case',office:'2026/1',plate:'34 ABC 123',version:5,location:2,canInspect:true,retry:true}
  const requests=[]
  window.scrollTo=()=>{}
  window.office={run:async input=>{
    requests.push(input)
    if (input.action==='status') return {services:[],db:{},paths:[],problems:[],signature:'session',backup:{}}
    if (input.action==='search') return {items:[item]}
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
  item.pending=true
  get('#query').form.requestSubmit()
  await tick()
  assert.ok(get('[data-id=dispute-0]'))
  assert.ok(get('[data-id=scan]'))
})
