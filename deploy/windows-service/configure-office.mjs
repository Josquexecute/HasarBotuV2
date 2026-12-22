import { copyFile, lstat, mkdir, readdir, realpath, writeFile, constants, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, relative, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileKey, localFolderIds, ordinaryPath, sha256 } from './local-storage.mjs'

function check(condition, message) {
  if (!condition) throw Object.assign(new Error(), { userMessage:message })
}
const unsafe = 'Normal bir yerel NTFS klasörü seçin. Bağlantı, sistem dizini ve iç içe yollar kullanılamaz.'
export function validateRoots(paths) {
  for (const path of paths) {
    check(typeof path === 'string' && /^[a-z]:\\[^\\]/i.test(path) && path === win32.resolve(path) &&
      !/[<>:*?"|%\x00-\x1F]|[. ](?:\\|$)/u.test(path.slice(3)) &&
      !/^[a-z]:\\(?:Windows|Program Files(?: \(x86\))?|ProgramData|Users|System Volume Information)(?:\\|$)/i.test(path),unsafe)
  }
  for (const path of paths) {
    for (const other of paths) {
      if (path !== other) check(!other.toLowerCase().startsWith(path.toLowerCase() + '\\'),unsafe)
    }
  }
  check(new Set(paths.map(p => p.toLowerCase())).size === paths.length,unsafe)
}

// The operator prepares a copy. Never mirror, overwrite or remove user documents.
export async function compareTrees(source, dest, verify = false) {
  const mismatch = 'Kopyadaki dosya veya klasörler kaynakla eşleşmedi. Eşitlemeyi ve kopyayı kontrol edin.'
  const counts = { files:0, bytes:0 }
  async function walk(left, right) {
    const [a,b] = await Promise.all([readdir(left),readdir(right)])
    b.sort()
    check(a.length === b.length && a.sort().every((name,i) => name === b[i]),mismatch)
    for (const name of a) {
      const from = join(left,name), to = join(right,name)
      const [s,t] = await Promise.all([lstat(from),lstat(to)])
      if (s.isDirectory() && t.isDirectory()) await walk(from,to)
      else {
        check(s.isFile() && t.isFile() && t.nlink === 1 && s.size === t.size,mismatch)
        if (verify) check(await sha256(from) === await sha256(to),mismatch)
        counts.files++
        counts.bytes += s.size
      }
    }
  }
  await walk(source,dest)
  return counts
}
async function prepare(req, ctx, verify) {
  const { config, state, agentRoot, output, archive, windows, load, sourceIds, key, pool, json, hash } = ctx
  const { main, target } = req
  check(!config.localIdentityFile,'Bu sürümde geçiş pCloud’dan yerel diske yapılabilir.')
  validateRoots([main,target,agentRoot,config.sourceRoot,output.physicalRoot])
  const worker = await json(ctx.workerPath)
  const currentRoots = [state.machine,worker.environment.HASARBOTU_AGENT_ROOTS,state.agent.settings.HASARBOTU_AGENT_ROOTS].map(s=>JSON.parse(s))
  check(currentRoots.every(roots=>Object.keys(roots).length===1 && roots[key]) &&
    currentRoots.slice(0,2).every(roots=>relative(roots[key],config.sourceRoot)===''),'Mevcut servis kökleri birbiriyle uyuşmuyor.')
  const scan = await json(config.statusFile)
  check(scan.status === 'PASS' && scan.visibilityIntegrity?.status === 'PASS' && scan.discovered > 0 &&
    !scan.waitingForCloudIdentity && !scan.relocationDeferred && !scan.deferred && !scan.inventoryDeferred &&
    Date.now() - Date.parse(scan.checkedAt) < Math.max(180000,config.intervalMs*3), 'Son tarama güncel ve sorunsuz olmalı. Önce yeniden tarayın.')
  for (const path of [main,target]) {
    const disk = state.disks.find(item => item.drive.toLowerCase() === path.slice(0,2).toLowerCase())
    check(disk?.fs === 'NTFS' && disk.free > 1,unsafe)
    check(relative(path, await realpath(path)) === '', unsafe)
    await ordinaryPath(path.slice(0,3), path.slice(3).replaceAll('\\','/'))
  }
  let volumes
  try { volumes = windows('volumes',{main,output:target}) }
  catch { check(false,'Yerel dizinlerde dosya servisi hesabına alt klasör ve dosyalarla birlikte Değiştirme yetkisi verin.') }
  const [archiveKey] = Object.keys(archive)
  const binding = archive[archiveKey]
  check(Object.keys(archive).length === 1 && binding.providerTopLevel === config.topLevelFolderName,'Arşiv farklı bir kaynakta. Tek kaynak koşulu sağlanmadı.')
  const previous = output.physicalRoot
  const outputSource = join(config.sourceRoot.slice(0,3),output.providerTopLevel,output.providerPath)
  const archiveRoot = await ordinaryPath(volumes.main,binding.providerPath)
  const archiveKeyLocal = await fileKey(archiveRoot)
  const profile = { root:main, key:await fileKey(main), ids:{},
    archive:{...binding, root:archiveRoot, physicalRoot:archiveRoot, key:archiveKeyLocal},
    output:{...output, root:target, physicalRoot:target, key:await fileKey(target)} }
  const { discoverPlateFolders } = await load('dist/cases/folder-discovery')
  const found = await discoverPlateFolders(config.sourceRoot, {officeOnly:!!config.officeInventoryOnly})
  check(found.length === scan.discovered && found.length > 0,'Klasör sayısı taramayla uyuşmuyor.')
  const ids = await sourceIds(config,found)
  for (const folder of found) {
    const path = folder.relativePath
    const id = ids.get(path)
    check(id != null && /^\d{1,24}$/.test(String(id)),'Bulut klasör kimliği henüz doğrulanmamış.')
    profile.ids[await fileKey(await ordinaryPath(main,path))] = String(id)
  }
  check(new Set(Object.values(profile.ids)).size === found.length,'Yinelenen klasör kimliği bulundu.')
  const { rows } = await pool.query('SELECT l.relative_path,r.source_folder_id FROM case_locations l JOIN cases c ON c.id=l.case_id AND c.organization_id=l.organization_id LEFT JOIN case_folder_registrations r ON r.organization_id=l.organization_id AND r.case_id=l.case_id AND r.storage_root_key=l.storage_root_key WHERE l.organization_id=$1 AND l.storage_root_key=$2 AND NOT c.is_archived',[config.policy.organizationId,key])
  const next = await localFolderIds(profile,main,found)
  check(rows.length && rows.every(row => next.has(row.relative_path) && (!row.source_folder_id || next.get(row.relative_path) === row.source_folder_id)),
    'Aktif dosyalar ile kopyadaki klasör kimlikleri uyuşmuyor.')
  let totals
  try {
    totals = await compareTrees(config.sourceRoot,main,verify)
    await compareTrees(agentRoot,main,verify)
  } catch (error) { check(false,error.userMessage ?? 'Ana kopya veya eşitlenen dizin okunamadı.') }
  try {
    await compareTrees(previous,target,verify)
    await compareTrees(outputSource,target,verify)
  } catch (error) {
    if (!req.emptyOutput || error.code !== 'ENOENT') check(false,'Çıktı klasörü doğrulanamadı. Kaynak mevcut değilse boş çıktı seçeneğini inceleyin.')
    const outputs = await pool.query('SELECT 1 FROM value_loss_application_outputs WHERE organization_id=$1 LIMIT 1',[config.policy.organizationId])
    check(!outputs.rowCount,'Kayıtlı çıktı alanı var. Çıktı kaynağı geri yüklenmeden boş dizine geçilemez.')
    for (const dir of [previous,outputSource,target]) {
      const files = await readdir(dir).catch(err => { if (err.code !== 'ENOENT' || dir === target) throw err; return [] })
      check(!files.length,'Boş çıktı onayıyla mevcut içerik atlanamaz.')
    }
  }
  const summary = { ...totals, folders:found.length, token:hash([profile,totals,req.emptyOutput]) }
  return { profile, summary, archiveKey }
}

async function replace(path, source, windows) {
  const temp = path + '.' + randomUUID()
  try {
    if (typeof source === 'function') await source(temp)
    else await copyFile(source,temp,constants.COPYFILE_EXCL)
    windows('replace',{path,temp})
  } finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error }) }
}
async function snapshot(ctx, paths, scope) {
  const id = String(Date.now())
  const dir = join(ctx.vault,id)
  await mkdir(dir)
  const files = {}
  for (const [key,path] of Object.entries(paths)) {
    const backup = join(dir,key)
    await copyFile(path,backup,constants.COPYFILE_EXCL)
    files[key] = await sha256(path)
    check(files[key] === await sha256(backup),'Ayar yedeğinin doğrulaması başarısız.')
  }
  const { state } = ctx
  const manifest = { scope, paths, files, source:ctx.config.sourceRoot, machine:state.machine, tasks:state.cloudTasks, photo:state.photo }
  await writeFile(join(dir,'manifest.json'),JSON.stringify(manifest),{flag:'wx'})
  return { id, dir, manifest }
}

export async function configure(req, ctx) {
  const { state, windows, key, configPath, config, workerPath, json, vault, here, service, pool, demand } = ctx
  const { scanner, agent } = state
  const scanScript = join(scanner.dir,'automatic-folder-discovery.mjs')
  const paths = { scanner:configPath, agent:agent.file, worker:workerPath, scanScript }
  if (req.action === 'preview') return (await prepare(req,ctx,false)).summary
  let changes = {}
  let restoring
  let scope
  if (req.action === 'restore') {
    demand(/^\d{13}$/.test(req.id))
    const dir = join(vault,req.id)
    const manifest = await json(join(dir,'manifest.json'))
    for (const [name,path] of Object.entries(manifest.paths)) {
      demand(path === paths[name] && await sha256(join(dir,name)) === manifest.files[name])
    }
    scope = manifest.scope
    demand(scope !== 'migration','Canlı yazımlardan sonra eski diske otomatik dönüş güvenli değil.')
    const source = manifest.source ?? (await json(join(dir,'scanner'))).sourceRoot
    demand(source === config.sourceRoot,'Bu yedek başka bir depolama alanına ait.')
    restoring = { manifest,dir }
    changes = manifest.paths
  } else if (req.action === 'settings') {
    demand(Number.isInteger(req.interval) && req.interval >= 15 && req.interval <= 900 && typeof req.tracking === 'boolean')
    if (config.intervalMs !== req.interval*1000) changes.scanner = configPath
    if (req.tracking !== (agent.settings.HASARBOTU_TRACKING_ENABLED !== 'false')) changes.agent = agent.file
    demand(Object.keys(changes).length,'Ayarlar zaten bu şekilde.')
    scope = 'settings'
  } else {
    demand(req.action === 'migrate' && req.token && req.confirm === 'YEREL DİSKE GEÇ')
    demand(['Running','Ready'].includes(state.photo) && service('api').State === 'Running' && service('file-agent').State === 'Running' && service('folder-discovery').State === 'Running')
    const { summary } = await prepare(req,ctx,false)
    demand(summary.token === req.token)
    scope = 'migration'
    changes = paths
  }
  const migrating = scope === 'migration'
  const services = [changes.scanner && 'folder-discovery', changes.agent && 'file-agent', migrating && 'api']
    .filter(name => name && service(name).State === 'Running')
  const manage = (name,action) => windows('service',{name:'hasarbotu-'+name,action})
  const snapshotInfo = await snapshot(ctx,changes,scope)
  async function putBack({manifest,dir}) {
    for (const [name,path] of Object.entries(manifest.paths)) {
      await replace(path,join(dir,name),windows)
      demand(await sha256(path) === manifest.files[name])
    }
    if (migrating) {
      windows('roots',{value:manifest.machine})
      windows('cloud',{tasks:manifest.tasks,enable:true})
    }
  }
  async function start() {
    for (const name of services.toReversed()) manage(name,'start')
    if (migrating) windows('photo',{enable:true, start:state.photo==='Running'})
    await delay(2500)
    const current = windows('status')
    demand(services.every(name => current.services.some(s => s.Name === 'hasarbotu-'+name && s.State === 'Running')))
    if (migrating) demand((await fetch('http://127.0.0.1:'+state.api.settings.PORT+'/health',{signal:AbortSignal.timeout(5000),redirect:'error'})).ok)
  }
  let modified = false, live = false
  try {
    if (migrating) {
      const active = await pool.query("SELECT 1 FROM case_file_operations WHERE organization_id=$1 AND status NOT IN ('ready','failed','stale','cancelled') LIMIT 1",[config.policy.organizationId])
      demand(!active.rowCount,'Devam eden dosya işlemleri var.')
      windows('photo',{enable:false})
    }
    for (const name of services) manage(name,'stop')
    for (const [name,file] of Object.entries(changes)) demand(await sha256(file) === snapshotInfo.manifest.files[name])
    let updates = {}
    let next = { ...config,intervalMs:req.interval*1000 }
    if (restoring) {
      modified = true
      await putBack(restoring)
    } else {
      if (migrating) {
        const { profile,summary,archiveKey } = await prepare(req,ctx,true)
        demand(summary.token === req.token)
        const idPath = join(here,'profile-'+snapshotInfo.id+'.json')
        const gate = join(here,'local-storage.mjs')
        await writeFile(idPath,JSON.stringify(profile),{flag:'wx'})
        const roots = JSON.stringify({ ...JSON.parse(agent.settings.HASARBOTU_AGENT_ROOTS),[key]:req.main })
        const shared = { HASARBOTU_AGENT_ROOTS:roots, HASARBOTU_AGENT_FRESHNESS_GATE_TOOL_PATH:gate,HASARBOTU_AGENT_PCLOUD_DB_PATH:idPath }
        const archive = { ...ctx.archive[archiveKey], physicalRoot:profile.archive.root }
        const output = { ...ctx.output, physicalRoot:profile.output.root }
        updates = { ...shared, HASARBOTU_VALUE_LOSS_ARCHIVE_BINDINGS:JSON.stringify({[archiveKey]:archive}),HASARBOTU_VALUE_LOSS_OUTPUT_BINDING:JSON.stringify(output) }
        const worker = await json(workerPath)
        Object.assign(worker.environment,shared)
        next = { ...config,sourceRoot:req.main,localIdentityFile:idPath }
        modified = true
        windows('cloud',{tasks:state.cloudTasks,enable:false})
        await replace(workerPath,temp=>writeFile(temp,JSON.stringify(worker),{flag:'wx'}),windows)
        const localModule = join(dirname(scanScript),'local-storage.mjs')
        await copyFile(gate,localModule,constants.COPYFILE_EXCL).catch(error => { if (error.code !== 'EEXIST') throw error })
        demand(await sha256(gate) === await sha256(localModule))
        await replace(scanScript,join(here,'automatic-folder-discovery.mjs'),windows)
        windows('roots',{value:roots})
      } else updates.HASARBOTU_TRACKING_ENABLED = String(req.tracking)
      modified = true
      if (changes.agent) await replace(agent.file,async temp => {
        await copyFile(agent.file,temp,constants.COPYFILE_EXCL)
        windows('xml',{path:temp,values:updates})
      },windows)
      if (changes.scanner) await replace(configPath,temp => writeFile(temp,JSON.stringify(next),{flag:'wx'}),windows)
    }
    live = migrating
    await start()
    return { message:'Uygulandı. Önceki ayarlar yedeklendi. Yeni taramanın sonucunu kontrol edin.' }
  } catch (error) {
    if (live) check(false,'Yeni depolamada yazma başlamış olabilir. Otomatik dönüş durduruldu. Servis durumlarını kontrol edin.')
    try {
      if (modified) {
        for (const name of services) manage(name,'stop')
        await putBack(snapshotInfo)
      }
      await start()
    } catch { check(false,'Otomatik geri yükleme doğrulanamadı. Yedek numarası ' + snapshotInfo.id) }
    const reason = /^[A-Z0-9_]{1,32}$/.test(error.code) ? ' (' + error.code + ')' : ''
    check(false,(error.userMessage ?? 'Değişiklik doğrulanamadı.')+reason+' Önceki ayarlar etkin.')
  }
}
