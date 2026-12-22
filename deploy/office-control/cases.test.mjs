import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'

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
