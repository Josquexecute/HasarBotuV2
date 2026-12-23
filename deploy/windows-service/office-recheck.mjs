import { basename, extname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { copyFile, lstat, mkdir, writeFile, readFile, readdir, rename } from 'node:fs/promises'
import { constants } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { ordinaryPath, sha256 } from './local-storage.mjs'

export function describeProof(report) {
  const counts = { ok:0, missingProof:0, localOnly:0, cloudOnly:0, conflicts:0, waiting:0 }
  for (const entry of report.Entries) {
    if (entry.FileStatus === 'ready') counts.ok++
    else if (entry.Reason === 'NO_ATTESTATION_FOR_CURRENT_REVISION') counts.missingProof++
    else if (entry.Reason === 'PCLOUD_DB_ROW_NOT_FOUND') counts.localOnly++
    else if (entry.Reason === 'FILE_MISSING_FROM_TARGET') counts.cloudOnly++
    else if (entry.FileStatus === 'conflict') counts.conflicts++
    else counts.waiting++
  }
  counts.conflicts += report.ConflictNamesFound?.length ?? 0
  return counts
}

export function listDifferences(report) {
  const issues = report.Entries.filter(entry=>entry.FileStatus!=='ready')
    .map(entry=>({path:entry.RelativePath,reason:entry.Reason}))
  for (const path of report.ConflictNamesFound ?? []) issues.push({path,reason:'PCLOUD_CONFLICT_NAME_PATTERN'})
  return {counts:describeProof(report),issues:issues.slice(0,60),more:issues.length>60}
}

const absent = path => lstat(path).then(()=>false,e=>{ if(e.code==='ENOENT') return true; throw e })

// Compare a replacement workspace against tracking, even when the old cloud id no longer resolves.
export async function inspectWorkspace(source, files) {
  const expected = new Map(files.map(file=>[file.relativePath,file.sha256]))
  const entries = []
  async function visit(folder) {
    const root = await ordinaryPath(source,folder)
    for (const file of await readdir(root,{withFileTypes:true})) {
      const path = folder ? folder+'/'+file.name : file.name
      if (path==='.hasarbotu-workspace.json') continue
      if (file.isDirectory()) { await visit(path); continue }
      const known = expected.get(path)
      const equal = known && file.isFile() && await sha256(join(root,file.name))===known
      entries.push({RelativePath:path,FileStatus:equal?'ready':'conflict',Reason:known?'TRACKED_CONTENT_CHANGED':'NOT_TRACKED'})
      expected.delete(path)
    }
  }
  await visit('')
  for (const path of expected.keys()) entries.push({RelativePath:path,FileStatus:'conflict',Reason:'TRACKED_FILE_MISSING'})
  return {...listDifferences({Entries:entries}),workspace:true}
}

// Use only paths from the current, independently inspected case. A client
// approves the digest of this list, never an arbitrary path or direction.
export async function compareMissing(report, source, target, demand) {
  const counts = describeProof(report)
  if (!(counts.cloudOnly+counts.localOnly) || counts.waiting || report.ConflictNamesFound?.length || listDifferences(report).more) return
  const entries = report.Entries.filter(e=>['PCLOUD_DB_ROW_NOT_FOUND','FILE_MISSING_FROM_TARGET'].includes(e.Reason))
  const files = []
  for (const entry of entries) {
    const parts = entry.RelativePath.split(/[\\/]/)
    demand(parts.every(p=>p && !/[\\:<>|"?*\x00-\x1f]|[ .]$/u.test(p)))
    const name = parts.pop()
    if (name.startsWith('.') || !/\.(jpe?g|jfif|png|heic|webp|pdf|docx?|xlsx?|odt|txt|mp4|mov|zip)$/iu.test(name)) return
    const folder = parts.join('/')
    const toCloud = entry.Reason==='PCLOUD_DB_ROW_NOT_FOUND'
    const from = await ordinaryPath(toCloud?target:source,folder)
    const to = await ordinaryPath(toCloud?source:target,folder).catch(e=>{if(e.code!=='ENOENT') throw e})
    if (!to) return
    const sha = await sha256(join(from,name))
    const matches = (await readdir(to)).filter(f=>f.normalize('NFC').toUpperCase()===name.normalize('NFC').toUpperCase())
    if (!matches.length && await absent(join(to,name))) files.push({folder,name,sha,toCloud})
    else {
      if (matches.length!==1 || matches[0]===name || await sha256(join(to,matches[0]))!==sha) return
      const other = [...parts,matches[0]].join('/')
      if (!entries.some(e=>e.Reason!==entry.Reason && e.RelativePath.replaceAll('\\','/')===other)) return
      if (!toCloud) files.push({folder,name,sha,previous:matches[0],toCloud:false})
    }
  }
  if (!files.length) return
  const token = createHash('sha256').update(JSON.stringify([report.CaseFolderId,files])).digest('hex')
  return { files, token }
}

export async function completeMissing(comparison, source, target, {token,vault,demand},row) {
  demand(comparison && token && token===comparison.token,'Farklar değişti. Yeniden karşılaştırın.')
  const dir=join(vault,'missing-'+randomUUID())
  await mkdir(dir)
  const copies=[]
  for (const [i,v] of comparison.files.entries()) {
    const from=await ordinaryPath(v.toCloud?target:source,v.folder)
    const to=await ordinaryPath(v.toCloud?source:target,v.folder)
    const saved=join(dir,String(i))
    await copyFile(join(from,v.name),saved,constants.COPYFILE_EXCL)
    demand(await sha256(saved)===v.sha && await sha256(join(from,v.name))===v.sha,'Dosya değişti. Yeniden karşılaştırın.')
    copies.push({from,to,saved,v})
  }
  const evidence=JSON.stringify({caseId:row.id,version:row.version,location:row.location,...comparison})
  await writeFile(join(dir,'missing.json'),evidence,{flag:'wx',flush:true})
  demand(await readFile(join(dir,'missing.json'),'utf8')===evidence)
  for (const {from,to,saved,v} of copies) {
    demand(await sha256(join(from,v.name))===v.sha)
    const destination=join(to,v.name)
    if (v.previous) {
      const previous=join(to,v.previous)
      demand(await sha256(previous)===v.sha)
      // A case-only rename on NTFS must refer to the same file, never a second entry.
      const a=await lstat(previous,{bigint:true}), b=await lstat(destination,{bigint:true})
      demand(a.ino!==0n && a.ino===b.ino && a.dev===b.dev && a.nlink===1n)
      await rename(previous,destination)
      demand((await readdir(to)).includes(v.name))
    } else {
      demand(await absent(destination),'Hedefte bir dosya oluştu. Yeniden karşılaştırın.')
      await copyFile(saved,destination,constants.COPYFILE_EXCL)
    }
    demand(await sha256(destination)===v.sha,'Yeni kopya doğrulanamadı. Yedek korundu.')
  }
  return {copied:copies.length}
}

export async function compareVersions(report, source, target, readProof, demand) {
  const counts = describeProof(report)
  if (!counts.conflicts || counts.conflicts > 60 || counts.cloudOnly || counts.localOnly || counts.waiting ||
      report.ConflictNamesFound?.length || report.Entries.some(e=>e.FileStatus==='conflict' && e.Reason!=='ATTESTATION_SHA256_MISMATCH')) return
  const versions = []
  for (const entry of report.Entries.filter(e=>e.FileStatus==='conflict')) {
    const parts = entry.RelativePath.split(/[\\/]/)
    demand(parts.every(p=>p && !/[\\:<>|"?*\x00-\x1f]|[ .]$/u.test(p)))
    const name = parts.pop()
    if (name.startsWith('.') || !/\.(jpe?g|jfif|png|heic|webp|pdf|docx?|xlsx?|odt|txt|zip)$/iu.test(name)) return
    const folder = parts.join('/')
    const a = await ordinaryPath(source,folder), b = await ordinaryPath(target,folder)
    const proof = await readProof(entry)
    const cloud = await sha256(join(a,name)), server = await sha256(join(b,name))
    if (proof?.Sha256 !== cloud || cloud === server) return
    const ext = extname(name)
    const extra = basename(name,ext)+' - Sunucu '+server.slice(0,10)+ext
    if (extra.length > 240) return
    for (const path of [join(a,extra),join(b,extra)]) {
      if (!await absent(path) && await sha256(path)!==server) return
    }
    versions.push({folder,name,extra,server,cloud,fileId:entry.FileId,revision:entry.PCloudHash})
  }
  if (versions.length !== counts.conflicts) return
  return {versions,token:createHash('sha256').update(JSON.stringify([report.CaseFolderId,versions])).digest('hex')}
}

export async function preserveVersions({versions,token},source,target,{vault,windows,demand},row) {
  const backup = join(vault,'versions-'+randomUUID())
  await mkdir(backup)
  const copies = []
  for (const [i,v] of versions.entries()) {
    const a = await ordinaryPath(source,v.folder), b = await ordinaryPath(target,v.folder)
    const cloud = join(a,v.name), server = join(b,v.name)
    const staged = join(backup,i+'.tmp'), previous = join(backup,i+'.original')
    for (const [kind,file] of [['cloud',cloud],['server',server]]) {
      const saved = join(backup,i+'.'+kind)
      await copyFile(file,saved,constants.COPYFILE_EXCL)
      demand(await sha256(saved)===v[kind] && await sha256(file)===v[kind],'Dosya değişti. Yeniden karşılaştırın.')
    }
    await copyFile(join(backup,i+'.cloud'),staged,constants.COPYFILE_EXCL)
    copies.push({cloud,server,staged,previous,extra:join(a,v.extra),mirror:join(b,v.extra),expected:v.server,desired:v.cloud})
  }
  const manifest = JSON.stringify({caseId:row.id,version:row.version,location:row.location,versions,token})
  await writeFile(join(backup,'versions.json'),manifest,{flag:'wx',flush:true})
  demand(await readFile(join(backup,'versions.json'),'utf8')===manifest)
  for (const [i,c] of copies.entries()) {
    if (await absent(c.extra)) await copyFile(join(backup,i+'.server'),c.extra,constants.COPYFILE_EXCL)
    demand(await sha256(c.extra)===c.expected,'Ayrı adla kaydedilen sürüm uyuşmuyor. İşlem durduruldu.')
  }
  // Wait for the existing two-way sync. Never create two competing uploads.
  for (const c of copies) {
    if (await absent(c.mirror)) return false
    demand(await sha256(c.mirror)===c.expected && await sha256(c.cloud)===c.desired &&
      await sha256(c.server)===c.expected && await sha256(c.staged)===c.desired,'İçerik değişti. Yeniden karşılaştırın.')
  }
  windows('resolveVersions',{copies})
  for (const c of copies) demand(await sha256(c.previous)===c.expected && await sha256(c.server)===c.desired &&
    await sha256(c.mirror)===c.expected && await sha256(c.extra)===c.expected,'Sürümler yedeklendi. Yeniden karşılaştırın.')
  return true
}

export async function refreshProof(config, agentRoot, row, repair, demand, resolution) {
  const folder = row.folder
  const id = row.identity.sourceFolderId ?? row.source_id
  demand(!repair || (row.source_id===id && /^\d{1,24}$/.test(id)))
  const tools = name => import(pathToFileURL(join(config.runtimeDirectory,'tools',name+'.mjs')))
  const { determineSessionSafeCaseStatus } = await tools('pcloud-session0-freshness-gate')
  const { readAttestationRecord, writeAttestationRecord, buildAttestationRecordsBatch } = await tools('pcloud-source-attestation')
  const { pcloudDatabasePath:databasePath, topLevelFolderName, attestationStoreDirectory } = config
  const targetCaseRoot = join(agentRoot,folder), sourceCaseRoot = join(config.sourceRoot,folder)
  demand(relative(targetCaseRoot,sourceCaseRoot) && attestationStoreDirectory)
  const check = () => determineSessionSafeCaseStatus({ databasePath, topLevelFolderName, attestationStoreDirectory,
    targetCaseRoot, caseRelativePath:folder, expectedSourceFolderId:id })
  let report = await check()
  let counts = describeProof(report)
  if (report.CaseFolderId===id && id && (!repair || resolution?.missing) && (counts.localOnly || counts.cloudOnly)) {
    const missing = await compareMissing(report,sourceCaseRoot,targetCaseRoot,demand)
    if (repair) return completeMissing(missing,sourceCaseRoot,targetCaseRoot,resolution,row)
    return {...listDifferences(report), missingToken:missing?.token, uploads:missing?.files.filter(f=>f.toCloud).length,
      downloads:missing?.files.filter(f=>!f.toCloud && !f.previous).length, renames:missing?.files.filter(f=>f.previous).length}
  }
  demand(!resolution?.missing,'Farklar değişti. Yeniden karşılaştırın.')
  if (!repair || resolution) {
    const comparison = report.CaseFolderId===id && id && await compareVersions(report,sourceCaseRoot,targetCaseRoot,
      e=>readAttestationRecord(attestationStoreDirectory,e.FileId,e.PCloudHash),demand)
    if (!repair) return {...listDifferences(report),token:comparison?.token,ready:report.CaseStatus==='ready' && !!id && report.CaseFolderId===id}
    demand(comparison && comparison.token===resolution.token,'İçerik değişti. Yeniden karşılaştırın.')
    if (!await preserveVersions(comparison,sourceCaseRoot,targetCaseRoot,resolution,row)) return {syncing:true}
    report = await check()
    counts = describeProof(report)
  }
  demand(report.CaseFolderId === id && !counts.localOnly && !counts.cloudOnly && !counts.conflicts && !counts.waiting,
    'Dosyalar eşleşmiyor veya eşitleme sürüyor. İçerik kontrolünü inceleyin.')
  if (counts.missingProof) {
    const records = await buildAttestationRecordsBatch({ databasePath, topLevelFolderName, attestedBy:'office-independent-source-refresh',
      cases:[{ sourceCaseRoot, caseRelativePath:folder }] })
    const needed = report.Entries.filter(e=>e.Reason === 'NO_ATTESTATION_FOR_CURRENT_REVISION')
    const missing = []
    for (const entry of needed) {
      const record = records.find(r => r.FileId === entry.FileId && r.PCloudHash === entry.PCloudHash)
      demand(record && relative(join(config.sourceRoot,record.RelativePath),join(sourceCaseRoot,entry.RelativePath)) === '')
      demand(await sha256(join(targetCaseRoot,entry.RelativePath)) === record.Sha256,'Kaynak ve yerel kopya içerikleri farklı.')
      missing.push(record)
    }
    for (const record of missing) {
      const current = await readAttestationRecord(attestationStoreDirectory,record.FileId,record.PCloudHash)
      if (current) demand(current.Sha256 === record.Sha256)
      else await writeAttestationRecord(attestationStoreDirectory,record)
    }
    report = await check()
    counts = describeProof(report)
  }
  demand(report.CaseStatus === 'ready' && report.CaseFolderId === id && counts.ok > 0,'Tüm içerik doğrulanamadı. İşlem durduruldu.')
  return counts
}

export async function requeueLocation(ctx, row) {
  const {pool, load, demand, actor, vault} = ctx
  const {createStorageStore} = await load('dist/storage/store')
  const {folderManagementJoin,pendingPlateCorrection,activeFolderOperations} = await load('dist/cases/folder-management-store')
  const {caseFolderIdentitySql} = await load('dist/storage/folder-identity')
  const eligible = await pool.query("SELECT l.*, " + caseFolderIdentitySql + " AS identity FROM cases c JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id " + folderManagementJoin +
    " WHERE c.organization_id=$1 AND c.id=$2 AND c.version=$3 AND l.version=$4 AND NOT c.is_archived AND l.verification_status='missing' " +
    " AND NOT coalesce(" + pendingPlateCorrection + ",false) AND NOT " + activeFolderOperations +
    " AND EXISTS(SELECT 1 FROM jobs j WHERE j.organization_id=l.organization_id AND j.target_id=l.id AND j.target_version=l.version AND j.type='verify_case_location' AND j.status='failed' AND j.last_error_code='folder_identity_unverified')",
    [actor.organizationId,row.id,row.version,row.location])
  const location = eligible.rows[0]
  demand(location && location.relative_path === row.folder && location.storage_root_key === row.root && isDeepStrictEqual(location.identity,row.identity),
    'Kayıt değişti veya dosyada başka bir işlem var. Yeniden kontrol edin.')
  const file = join(vault,'location-'+randomUUID()+'.json')
  const before = JSON.stringify(location)
  await writeFile(file,before,{flag:'wx',flush:true})
  demand(await readFile(file,'utf8') === before,'Konum yedeği doğrulanamadı.')
  // The regular storage transaction creates history and a new version. Only the agent can verify it.
  const result = await createStorageStore(pool).assignLocation(actor,row.id,{expectedVersion:row.location,
    storageRootKey:row.root,relativePath:row.folder,source:location.source})
  demand(result.kind === 'ok','Konum değişti veya işlem sürüyor.')
  return { message:'İçerikler eşleşti. Dosya servisine yeni doğrulama talebi gönderildi. Sonucu Yenile ile kontrol edin.' }
}
