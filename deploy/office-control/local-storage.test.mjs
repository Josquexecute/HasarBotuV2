import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, link, writeFile, cp, rename, rm, realpath, readFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileKey, localFolderIds } from '../windows-service/local-storage.mjs'
import { checkCaseFreshness } from '../../services/file-agent/dist/freshness-gate-client.js'
import { compareTrees, configure, validateRoots } from '../windows-service/configure-office.mjs'
import { compareMissing, completeMissing, compareVersions, describeProof, inspectWorkspace, listDifferences, preserveVersions, refreshProof, requeueLocation } from '../windows-service/office-recheck.mjs'

test('copies only previewed one-sided documents, preserving both roots and refusing stale or unsafe entries',async t=>{
  const root=await mkdtemp(join(tmpdir(),'office-missing-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const [cloud,server,vault]=['source','server','backup'].map(p=>join(root,p))
  await Promise.all([cloud,server,vault].map(p=>mkdir(p)))
  await writeFile(join(cloud,'cloud.pdf'),'cloud')
  await writeFile(join(server,'server.jpg'),'server')
  const report={CaseFolderId:'100',Entries:[
    {RelativePath:'cloud.pdf',FileStatus:'different',Reason:'FILE_MISSING_FROM_TARGET'},
    {RelativePath:'server.jpg',FileStatus:'different',Reason:'PCLOUD_DB_ROW_NOT_FOUND'},
  ]}
  const compare=()=>compareMissing(report,cloud,server,assert.ok)
  const commit=(plan,token)=>completeMissing(plan,cloud,server,{vault,token,demand:assert.ok},{id:'case',version:1,location:1})
  const plan=await compare()
  assert.equal(plan.files.length,2)
  await assert.rejects(commit(plan,'stale'),assert.AssertionError)
  await writeFile(join(server,'server.jpg'),'updated')
  await assert.rejects(commit(plan,plan.token),assert.AssertionError)
  await assert.rejects(readFile(join(server,'cloud.pdf')),{code:'ENOENT'})
  const fresh=await compare()
  await writeFile(join(server,'cloud.pdf'),'concurrent')
  await assert.rejects(commit(fresh,fresh.token),assert.AssertionError)
  assert.equal(await readFile(join(server,'cloud.pdf'),'utf8'),'concurrent')
  assert.equal(await compare(),undefined)
  await rename(join(server,'cloud.pdf'),join(server,'other.pdf'))
  assert.equal((await commit(fresh,fresh.token)).copied,2)
  assert.equal(await readFile(join(server,'cloud.pdf'),'utf8'),'cloud')
  assert.equal(await readFile(join(cloud,'server.jpg'),'utf8'),'updated')
  report.Entries[0].RelativePath='../bad.pdf'
  await assert.rejects(compare(),assert.AssertionError)
  report.Entries[0].RelativePath='malware.exe'
  assert.equal(await compare(),undefined)
})

test('an NTFS spelling correction requires identical bytes and the same local file', {skip:process.platform!=='win32'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'office-casing-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const [cloud,server,vault]=['source','server','backup'].map(p=>join(root,p))
  await Promise.all([cloud,server,vault].map(p=>mkdir(p)))
  await writeFile(join(cloud,'Photo.jpg'),'photo')
  await writeFile(join(server,'photo.jpg'),'different')
  const report={CaseFolderId:'101',Entries:[
    {RelativePath:'Photo.jpg',Reason:'FILE_MISSING_FROM_TARGET'},
    {RelativePath:'photo.jpg',Reason:'PCLOUD_DB_ROW_NOT_FOUND'},
  ]}
  assert.equal(await compareMissing(report,cloud,server,assert.ok),undefined)
  await writeFile(join(server,'photo.jpg'),'photo')
  const plan=await compareMissing(report,cloud,server,assert.ok)
  assert.equal(plan.files.length,1)
  await completeMissing(plan,cloud,server,{vault,token:plan.token,demand:assert.ok},{id:'case',version:1,location:1})
  assert.equal(await readFile(join(server,'Photo.jpg'),'utf8'),'photo')
})

test('only preserve attested conflicts, keep both versions through a sync delay and never overwrite a collision',async t=>{
  const root=await mkdtemp(join(tmpdir(),'office-proof-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const [source,target,vault]=['source','server','backup'].map(p=>join(root,p))
  await Promise.all([source,target,vault].map(p=>mkdir(p)))
  const file='örnek.jpg', cloud=join(source,file), server=join(target,file)
  const row={id:'test',version:1,location:2}
  const report={CaseFolderId:'876', Entries:[{RelativePath:file,Reason:'ATTESTATION_SHA256_MISMATCH',FileStatus:'conflict',FileId:'1',PCloudHash:'2'}]}
  const digest=s=>createHash('sha256').update(s).digest('hex')
  const tracked=[{relativePath:file,sha256:digest('cloud')}]
  assert.equal((await inspectWorkspace(source,tracked)).issues[0].reason,'TRACKED_FILE_MISSING')
  const compare=()=>compareVersions(report,source,target,()=>({Sha256:digest('cloud')}),assert.ok)
  await writeFile(server,'server')
  await writeFile(cloud,'stale')
  assert.equal((await inspectWorkspace(source,tracked)).issues[0].reason,'TRACKED_CONTENT_CHANGED')
  assert.equal(await compare(),undefined)
  await writeFile(cloud,'cloud')
  assert.equal((await inspectWorkspace(source,tracked)).counts.ok,1)
  const plan=await compare(),extra=plan.versions[0].extra
  await writeFile(server,'changed')
  assert.notEqual((await compare()).token,plan.token)
  await assert.rejects(preserveVersions(plan,source,target,{vault,demand:assert.ok},row))
  await writeFile(server,'server')
  await writeFile(join(target,extra),'other')
  assert.equal(await compare(),undefined)
  await rename(join(target,extra),join(root,'untouched'))
  let applied=0
  function windows(op,{copies:[c]}) {
    assert.equal(op,'resolveVersions')
    renameSync(c.server,c.previous)
    renameSync(c.staged,c.server)
    applied++
  }
  const apply=async()=>preserveVersions(await compare(),source,target,{vault,demand:assert.ok,windows},row)
  assert.equal(await apply(),false)
  assert.equal((await inspectWorkspace(source,tracked)).issues[0].reason,'NOT_TRACKED')
  assert.equal(applied,0)
  assert.equal(await readFile(server,'utf8'),'server')
  await cp(join(source,extra),join(target,extra))
  assert.equal(await apply(),true)
  assert.equal(applied,1)
  assert.equal(await readFile(server,'utf8'),'cloud')
  assert.equal(await readFile(join(target,extra),'utf8'),'server')
  assert.equal(await compare(),undefined)
  await link(server,join(root,'alias'))
  await assert.rejects(compare())
  report.Entries[0].RelativePath='../outside.jpg'
  await assert.rejects(compare())
})

test('unknown proof, sync conflicts and different copies stay separate', () => {
  assert.deepEqual(describeProof({Entries:[{FileStatus:'ready'},{Reason:'NO_ATTESTATION_FOR_CURRENT_REVISION'},
    {Reason:'PCLOUD_DB_ROW_NOT_FOUND'},{Reason:'FILE_MISSING_FROM_TARGET'},
    {FileStatus:'conflict'},{Reason:'FILE_LIVE_TASK'}],ConflictNamesFound:['other']}),
  {ok:1,missingProof:1,localOnly:1,cloudOnly:1,conflicts:2,waiting:1})
  const page=listDifferences({Entries:[{FileStatus:'ready'},...Array(61).fill({RelativePath:'A',Reason:'FILE_MISSING_FROM_TARGET',FileId:'private'})]})
  assert.equal(page.more,true)
  assert.equal(page.issues.length,60)
  assert.deepEqual(page.issues[0],{path:'A',reason:'FILE_MISSING_FROM_TARGET'})
})

test('an outdated location cannot be reassigned when its identity changed',async()=>{
  await assert.rejects(refreshProof({},'',{identity:{kind:'workspace'}},true,assert.ok),assert.AssertionError)
  let writes=0
  const ctx={pool:{query:async()=>({rows:[{relative_path:'a',storage_root_key:'root',identity:{sourceFolderId:'2'}}]})},
    actor:{organizationId:'org'},demand:assert.ok,load:async()=>({createStorageStore:()=>{writes++}})}
  await assert.rejects(requeueLocation(ctx,{folder:'a',root:'root',identity:{sourceFolderId:'1'}}),assert.AssertionError)
  assert.equal(writes,0)
})

test('reject aliases, nested locations, drive roots, UNC and system folders', () => {
  const main = 'C:\\Office'
  for (const bad of ['C:\\','\\\\host\\data','C:\\Windows','C:\\Office\\copy','c:\\OFFICE','C:\\new\\..\\open','C:\\one.','C:\\a:ads'])
    assert.throws(() => validateRoots([main,bad]))
  validateRoots([main,'D:\\Çıktı'])
})

test('full comparison catches silent corruption, links and omissions', async t => {
  const dir = await mkdtemp(join(tmpdir(),'office-copy-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const source = join(dir,'A'), dest = join(dir,'B')
  await mkdir(source)
  await writeFile(join(source,'x'),'abc')
  await cp(source,dest,{recursive:true})
  assert.equal((await compareTrees(source,dest,true)).files,1)
  await writeFile(join(dest,'x'),'xyz')
  await assert.rejects(compareTrees(source,dest,true))
  await rm(join(dest,'x'))
  await assert.rejects(compareTrees(source,dest,true))
  await link(join(source,'x'),join(dest,'x'))
  await assert.rejects(compareTrees(source,dest,true))
})

test('File Agent keeps an imported id across renames, rejects a replacement and checks archive bytes', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(),'office-gate-')))
  t.after(() => rm(root,{recursive:true,force:true}))
  const profileFile = join(root,'profile.json')
  const gate = {toolPath:join(import.meta.dirname,'../windows-service/local-storage.mjs'), topLevelFolderName:'Ofis',
    pcloudLocalDatabasePath:profileFile, attestationStoreDirectory:root}
  const original = join(root,'Örnek')
  await mkdir(original)
  const key = await fileKey(original)
  const binding = { providerPath:'Arşiv', providerTopLevel:'Ofis', providerAccountId:'42',providerFolderId:'22', physicalRoot:root }
  const profile = { root, key:await fileKey(root), ids:{[key]:'344'},archive:{ ...binding,root,key:await fileKey(root) } }
  await writeFile(profileFile,JSON.stringify(profile))
  const proof = path => checkCaseFreshness(gate,root,path,{expectedSourceFolderId:'344'})
  assert.equal((await proof('Örnek')).ready,true)
  await rename(original,join(root,'Yeni'))
  await mkdir(original)
  assert.equal((await proof('Yeni')).sourceFolderId,'344')
  assert.equal((await proof('Örnek')).reason,'pcloud_folder_identity_mismatch')
  assert.equal((await proof('../Yeni')).ready,false)
  await writeFile(join(root,'Yeni','a.pdf'),'abc')
  const archive = await checkCaseFreshness(gate,root,'Yeni',{valueLossBinding:binding,archiveFile:'a.pdf'})
  assert.equal(archive.archiveSha256,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal((await checkCaseFreshness(gate,root,'Yeni',{operation:'workspace'})).ready,false)
  assert.equal((await checkCaseFreshness(gate,root,'Yeni/yeni.pdf',{operation:'file_destination'})).ready,true)
  await assert.rejects(localFolderIds({...profile,key:'changed'},root,[]))
})

test('a service failure restores the exact original settings and restarts the scanner', async t => {
  const vault = await mkdtemp(join(tmpdir(),'office-config-'))
  t.after(() => rm(vault,{recursive:true,force:true}))
  const configPath = join(vault,'config.json')
  const config = {intervalMs:30000,sourceRoot:'P:\\Documents'}
  const original = JSON.stringify(config,null,2)
  await writeFile(configPath,original)
  const service = {Name:'hasarbotu-folder-discovery',State:'Running'}
  let attempted = false
  const ctx = {vault,config,configPath,service:()=>service,demand:assert.ok,
    state:{scanner:{dir:vault},agent:{settings:{}},services:[service]},
    windows(op,input) {
      if (op==='replace') renameSync(input.temp,input.path)
      if (op==='status') return ctx.state
      if (op==='service') {
        if (input.action==='start' && !attempted) {
          attempted=true
          throw Error('failure')
        }
        service.State=input.action==='start'?'Running':'Stopped'
      }
    } }
  await assert.rejects(configure({action:'settings',interval:60,tracking:true},ctx),e=>e.userMessage.includes('Önceki ayarlar etkin'))
  assert.ok(attempted)
  assert.equal(service.State,'Running')
  assert.equal(await readFile(configPath,'utf8'),original)
})

test('a local cutover validates the prepared copy and preserves the registered id', {skip:process.platform!=='win32'}, async t => {
  const base=await mkdtemp(join(process.cwd(),'office-fixture-'))
  t.after(()=>rm(base,{recursive:true,force:true}))
  const path=name=>join(base,name)
  const [sourceRoot,agentRoot,main,target,vault,here]=['source','agent','main','out','vault','panel'].map(path)
  for (const directory of [target,vault,here]) await mkdir(directory)
  const relativePath='2026 OFİS/06TST333'
  await mkdir(join(sourceRoot,relativePath),{recursive:true})
  await mkdir(join(sourceRoot,'archive'))
  await writeFile(join(sourceRoot,relativePath,'abc.txt'),'data')
  await cp(sourceRoot,agentRoot,{recursive:true})
  await cp(sourceRoot,main,{recursive:true})
  const config={policy:{organizationId:'org'},sourceRoot,topLevelFolderName:'Company',intervalMs:30000,statusFile:path('status.json')}
  const configPath=path('config.json'), workerPath=path('worker.json')
  const machine=JSON.stringify({root:sourceRoot})
  await writeFile(configPath,JSON.stringify(config))
  await writeFile(workerPath,JSON.stringify({environment:{HASARBOTU_AGENT_ROOTS:machine}}))
  await writeFile(config.statusFile,JSON.stringify({status:'PASS',visibilityIntegrity:{status:'PASS'},checkedAt:new Date(),discovered:1}))
  await writeFile(path('agent.xml'),'agent')
  await writeFile(path('automatic-folder-discovery.mjs'),'scanner-v1')
  await writeFile(join(here,'automatic-folder-discovery.mjs'),'scanner-v2')
  await writeFile(join(here,'local-storage.mjs'),'gate')
  const state={api:{settings:{PORT:0}},photo:'Running',scanner:{dir:base},machine,cloudTasks:[],
    disks:[{drive:base.slice(0,2),fs:'NTFS',free:5}],agent:{file:path('agent.xml'),settings:{HASARBOTU_AGENT_ROOTS:JSON.stringify({root:agentRoot})}},
    services:['api','file-agent','folder-discovery'].map(name=>({Name:'hasarbotu-'+name,State:'Running'}))}
  const json=async file=>JSON.parse(await readFile(file,'utf8'))
  const actions=[]
  const ctx={state,config,configPath,workerPath,vault,agentRoot,here,key:'root',json,demand:assert.ok,
    archive:{docs:{providerTopLevel:'Company',providerPath:'archive'}},
    output:{physicalRoot:path('oldoutput'),providerTopLevel:'NonexistentSyntheticOutput',providerPath:'unused'},
    sourceIds:async()=>new Map([[relativePath,'566']]),service:name=>state.services.find(s=>s.Name==='hasarbotu-'+name),
    load:async()=>({discoverPlateFolders:async()=>[{relativePath}]}),
    hash:value=>createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    pool:{query:async()=>({rows:[{relative_path:relativePath,source_folder_id:'566'}],rowCount:0})},
    windows(op,input) {
      actions.push(op)
      if(op==='replace') renameSync(input.temp,input.path)
      if(op==='volumes') return {main,output:target}
      if(op==='status') return state
    }}
  t.mock.method(globalThis,'fetch',async()=>({ok:true}))
  const options={main,target,emptyOutput:true}
  const query=ctx.pool.query
  ctx.pool.query=async sql=>sql.includes('value_loss_application_outputs')?{rowCount:1}:query(sql)
  await assert.rejects(configure({...options,action:'preview'},ctx),e=>e.userMessage.includes('Kayıtlı çıktı'))
  ctx.pool.query=query
  actions.length=0
  const {token}=await configure({...options,action:'preview'},ctx)
  assert.deepEqual(actions,['volumes'])
  await configure({...options,action:'migrate',token,confirm:'YEREL DİSKE GEÇ'},ctx)
  const live=await json(configPath)
  assert.equal(live.sourceRoot,main)
  const profile=await json(live.localIdentityFile)
  assert.equal((await localFolderIds(profile,main,[{relativePath}])).get(relativePath),'566')
  assert.equal(JSON.parse((await json(workerPath)).environment.HASARBOTU_AGENT_ROOTS).root,main)
  assert.equal(await readFile(path('automatic-folder-discovery.mjs'),'utf8'),'scanner-v2')
})
