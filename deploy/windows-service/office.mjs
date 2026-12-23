import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, lstat, writeFile, appendFile, open, rm, stat, readdir } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { localFolderIds, ordinaryPath } from './local-storage.mjs'
import { inspectWorkspace, officeFailure, refreshProof, requeueLocation } from './office-recheck.mjs'

const here = import.meta.dirname
const vault = resolve(here, '../vault')
const log = join(vault, 'journal.jsonl')
const json = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/u, ''))
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
function windows(op, input = {}) {
  const response = execFileSync(process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',join(here,'office-control.ps1')],
    { windowsHide: true, input: JSON.stringify({ ...input, op }), encoding: 'utf8', timeout: 155000, stdio: ['pipe','pipe','pipe'] }).trim()
  return ['status','volumes'].includes(op) ? JSON.parse(response) : null
}
const exists = async path => Boolean(path && await stat(path).then(info => info.isDirectory(), () => false))
const actions = ['status','service','scan','sourceCheck','backup','search','folders','marker','correct','recover','settings','preview','migrate','restore','verify','proof','refreshContent','preserve','dispute','resolveMove','releasePlan','completeMissing','alignCopies','restoreEmpty']
const failedMoveJoin = ` LEFT JOIN case_file_operations move ON move.organization_id=c.organization_id AND move.case_id=c.id
  AND move.status='failed' AND move.failure_reason_code='source_missing' AND move.operation_type='move_case_workspace'
  AND NOT EXISTS(SELECT 1 FROM case_lifecycle_operations linked WHERE linked.linked_file_operation_id=move.id) `
function demand(condition, message = 'İşlem koşulları değişti. Yenileyip tekrar kontrol edin.') {
  if (!condition) throw Object.assign(new Error(), { userMessage: message })
}
async function sourceIds(config, folders) {
  if (config.localIdentityFile) return localFolderIds(await json(config.localIdentityFile), config.sourceRoot, folders)
  const load = name => import(pathToFileURL(join(config.runtimeDirectory, 'tools', name + '.mjs')))
  const { withConsistentPcloudDatabase } = await load('pcloud-maintenance-window-gate')
  const { resolveTopLevelFolderId } = await load('pcloud-source-attestation')
  const { resolveFolderIdByRelativeDirParts } = await load('pcloud-post-sync-diff-forensics')
  return withConsistentPcloudDatabase(config.pcloudDatabasePath, db => {
    const id = resolveTopLevelFolderId(db, config.topLevelFolderName)
    return new Map(folders.map(f => [f.relativePath, resolveFolderIdByRelativeDirParts(db, id, f.relativePath.split('/'))]))
  })
}
async function markerStatus(root, folder, identity, create = false) {
  if (!folder || !root) return 'unlinked'
  try {
    const path = await ordinaryPath(root, folder)
    if (!identity) return 'unproven'
    const workspace = identity.kind === 'workspace'
    const target = join(path, workspace ? '.hasarbotu-workspace.json' : '.hasarbotu-pcloud-folder.json')
    const info = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (!info) {
      if (!create) return 'missing'
      demand(!workspace && identity.registrationId)
      await writeFile(target, JSON.stringify({ schemaVersion:'hasarbotu-pcloud-folder/1',
        registrationId:identity.registrationId, sourceFolderId:identity.sourceFolderId }), { flag:'wx' })
      return markerStatus(root, folder, identity)
    }
    if (!info.isFile() || info.nlink !== 1 || info.size > 512) return 'mismatch'
    const marker = await json(target)
    const match = workspace
      ? marker.schemaVersion === 'hasarbotu-workspace/1' && marker.workspaceId === identity.workspaceId
      : marker.schemaVersion === 'hasarbotu-pcloud-folder/1' && marker.registrationId === identity.registrationId && marker.sourceFolderId === identity.sourceFolderId
    return match && Object.keys(marker).length === (workspace ? 2 : 3) ? 'ready' : 'mismatch'
  } catch (error) {
    if (create) throw error
    return error.code === 'ENOENT' ? 'absent' : 'blocked'
  }
}
async function handle(req, state) {
  const { action } = req
  const service = name => state.services.find(item => item.Name === 'hasarbotu-' + name)
  if (action === 'service') {
    const entry = service(req.name)
    demand(entry && ['stop','restart','start'].includes(req.command) && entry.State === req.before)
    windows('service', { name:entry.Name, action:req.command })
    return { message: 'Windows servis işlemini tamamladı.' }
  }
  if (action === 'backup') {
    windows('backup')
    return { message:'Günlük yedekleme görevi başlatıldı. Bittiğinde son görev sonucunu kontrol edin.' }
  }
  const configPath = join(state.scanner.dir, 'config.json')
  const workerPath = join(state.worker, 'config.json')
  const config = await json(configPath)
  const settings = state.agent.settings
  const key = config.policy.storageRootKey
  const agentRoot = JSON.parse(settings.HASARBOTU_AGENT_ROOTS)[key]
  const archive = JSON.parse(settings.HASARBOTU_VALUE_LOSS_ARCHIVE_BINDINGS)
  const output = JSON.parse(settings.HASARBOTU_VALUE_LOSS_OUTPUT_BINDING)
  const load = file => import(pathToFileURL(join(config.runtimeDirectory, 'services/api', file + '.js')))
  const pg = createRequire(join(config.runtimeDirectory, 'services/api/package.json'))('pg')
  const pool = new pg.Pool({ connectionString:process.env.DATABASE_URL, max:2, connectionTimeoutMillis:5000, statement_timeout:15000 })
  const { organizationId, actorUserId } = config.policy
  const actor = { organizationId, actorUserId, requestId: 'office-control-' + randomUUID() }
  const signature = hash([state.scanner.file, state.agent.file, settings, config, state.machine])
  try {
    if (action === 'status') {
      const [health, db, scan, worker, journal, refresh] = await Promise.all([
        fetch('http://127.0.0.1:' + state.api.settings.PORT + '/health', { redirect:'error', signal:AbortSignal.timeout(3000) })
          .then(r => r.ok, () => false),
        pool.query('SELECT count(*)::int AS total, count(*) FILTER (WHERE NOT is_archived)::int AS active FROM cases WHERE organization_id=$1',[organizationId]).then(r => r.rows[0], () => null),
        json(config.statusFile).catch(() => null), json(workerPath).catch(() => null),
        readFile(log, 'utf8').catch(() => ''),
        config.localIdentityFile ? null : json(join(process.env.ProgramData,'HasarBotu','office-management','source-refresh','latest.json')).catch(()=>null)])
      const { listFolderAlerts } = await load('dist/cases/folder-alerts')
      const alerts = db && await listFolderAlerts(pool, organizationId, { config, scan, refresh })
      const problems = alerts?.items.filter(item=>item.office).map(item => ({
        office:item.office, verification:item.reasons.some(r=>r.code==='location_unverified')?'missing':'verified',
        blocked_move:item.reasons.some(r=>r.code==='failed_move'),held:item.reasons.some(r=>!['location_unverified','failed_move'].includes(r.code))
      }))
      const roots = { source: config.sourceRoot, agent: agentRoot, photo: JSON.parse(worker?.environment.HASARBOTU_AGENT_ROOTS ?? '{}')[key],
        archive: Object.values(archive)[0]?.physicalRoot, output:output.physicalRoot }
      const paths = await Promise.all(Object.entries(roots).map(async ([name, path]) => ({ name, path, available:await exists(path) })))
      const { services, disks, backup, photo, hostName } = state
      const backups = []
      for (const id of (await readdir(vault)).filter(f => /^\d{13}$/.test(f)).sort().reverse()) {
        const manifest = await json(join(vault,id,'manifest.json')).catch(() => null)
        if (!manifest) continue
        const description = [manifest.paths.scanner && 'Tarama ayarları',manifest.paths.agent && 'Belge takibi'].filter(Boolean).join(' · ')
        backups.push({ id, migration:manifest.scope === 'migration',description })
      }
      return { services, disks, backup, photo, hostName, paths, db, health, problems, alerts,
        refresh:refresh && {status:refresh.status,at:refresh.checkedAt,previous:refresh.heldAsOf,stage:refresh.stage,
          cases:refresh.casesChecked,files:refresh.filesChecked},local:!!config.localIdentityFile, signature,
        interval: config.intervalMs / 1000, tracking:settings.HASARBOTU_TRACKING_ENABLED !== 'false',
        scan:scan && { status:scan.status, code:scan.code, checkedAt:scan.checkedAt, discovered:scan.discovered, waiting:scan.waitingForCloudIdentity,
          deferred:scan.folderAlerts?.items.length,
          integrity:scan.visibilityIntegrity?.status, missing:scan.visibilityIntegrity?.missingItems, checked:scan.visibilityIntegrity?.checkedCases },
        journal:journal.trim().split('\n').filter(Boolean).slice(-20).reverse().map(line => JSON.parse(line)), backups }
    }
    if (action === 'sourceCheck') {
      demand(req.signature === signature && !config.localIdentityFile)
      try { windows('sourceCheck') }
      catch { demand(false, 'Kaynak kontrolü zaten çalışıyor veya görev hazır değil. Durumu yenileyin.') }
      return {message:'Kaynak kontrolü başlatıldı. Tamamlandığında listeyi yenileyin.'}
    }
    if (action === 'scan') {
      demand(service('folder-discovery')?.State === 'Running', 'Önce klasör tarama servisini başlatın.')
      const { requestFolderCheck } = await load('dist/cases/folder-recovery-store')
      await requestFolderCheck(pool, actor)
      return { message:'Kontrol kuyruğa alındı. Sonraki taramanın sonucunu genel bakıştan izleyin.' }
    }
    if (['settings','preview','migrate','restore'].includes(action)) {
      demand(req.signature === signature)
      const { configure } = await import('./configure-office.mjs')
      return await configure(req, { config, configPath, workerPath, agentRoot, output, archive, state, windows, pool, key, load, sourceIds, json, hash, here, vault, demand, service })
    }
    const { caseFolderIdentitySql } = await load('dist/storage/folder-identity')
    const { pendingPlateCorrection, folderManagementJoin, plateCorrectionIssue, activeFolderOperations } = await load('dist/cases/folder-management-store')
    const search = String(req.search ?? '').trim().toUpperCase().replace(/[\s.-]/g,'')
    demand(/^[\p{L}\d/]{3,32}$/u.test(search), 'En az üç karakter girin. Ofis numarasını 2026/123 biçiminde yazın.')
    if (action === 'folders') {
      demand(!search.includes('/'),'Diskte aramak için plaka girin.')
      const { discoverPlateFolders } = await load('dist/cases/folder-discovery')
      const { plateSearchKey } = await load('node_modules/@hasarbotu/domain/dist/index')
      const folders = await discoverPlateFolders(config.sourceRoot,{officeOnly:!!config.officeInventoryOnly})
      const found = folders.filter(f => plateSearchKey(f.parsedName.plate).includes(search)).slice(0,21)
      const paths = found.map(f => f.relativePath)
      const registered = (await pool.query('SELECT l.relative_path,c.office_number,c.is_archived FROM case_locations l JOIN cases c ON c.id=l.case_id AND c.organization_id=l.organization_id WHERE l.organization_id=$1 AND l.storage_root_key=$2 AND l.relative_path=ANY($3::text[])',[organizationId,key,paths])).rows
      return { folders:paths.slice(0,20).map(folder => {
        const match = registered.find(r => r.relative_path === folder)
        return {folder,office:match?.office_number,archived:match?.is_archived}
      }),more:paths.length>20 }
    }
    const query = "SELECT c.id, c.plate, c.office_number AS office, c.is_archived AS archived,c.version," +
      " l.version AS location,l.relative_path AS folder,l.verification_status AS verification,l.storage_root_key AS root," +
      " (" + pendingPlateCorrection + ") AS pending, " + plateCorrectionIssue + " AS issue, " + caseFolderIdentitySql + " AS identity," +
      " CASE WHEN r.source_relative_path=l.relative_path THEN r.source_folder_id END AS source_id," +
      // Older atomic closes left the registration at the old path. Only content
      // checks may follow the completed move. The live ID and both markers must still match.
      " CASE WHEN c.lifecycle_status='closed' AND last.status='closed' AND f.status='ready' AND f.strategy='atomic_rename'" +
      " AND f.expected_location_id=l.id AND f.source_storage_root_key=l.storage_root_key AND f.destination_storage_root_key=l.storage_root_key" +
      " AND f.source_relative_path=r.source_relative_path AND last.source_relative_path=r.source_relative_path" +
      " AND f.destination_relative_path=l.relative_path AND last.destination_relative_path=l.relative_path" +
      " AND r.source_relative_path<>l.relative_path THEN r.source_folder_id END AS closed_source_id," +
      " m.id AS request_id, " + activeFolderOperations + " AS busy, CASE WHEN f.status IS DISTINCT FROM 'stale' THEN last.failure_reason_code END AS failure," +
      " move.id AS move_id,move.source_relative_path AS previous_folder,move.destination_relative_path AS move_target," +
      " CASE WHEN f.status=last.status AND f.strategy='atomic_rename' AND f.manifest_hash IS NULL AND f.finalized_at IS NULL" +
      " AND ((f.status='manual_recovery_required' AND f.failure_reason_code='source_evidence_missing') OR" +
      " (f.status='failed' AND f.failure_reason_code IN ('case_not_fresh','case_content_conflict','source_missing'))) THEN f.id END AS plan_move," +
      " EXISTS(SELECT 1 FROM case_file_operations resolved WHERE resolved.case_id=c.id AND resolved.organization_id=c.organization_id" +
      " AND resolved.status='stale' AND resolved.failure_reason_code='verified_external_relocation'" +
      " AND resolved.destination_storage_root_key=l.storage_root_key AND resolved.destination_relative_path=l.relative_path) AS move_resolved," +
      " (last.status='failed' AND last.failure_reason_code IN ('case_content_conflict','case_not_fresh') AND last.source_relative_path=l.relative_path" +
      " AND last.expected_case_version=c.version AND f.status='failed' AND f.strategy='atomic_rename' AND f.manifest_hash IS NULL" +
      " AND f.source_storage_root_key=l.storage_root_key AND f.source_relative_path=l.relative_path AND j.status='dead_letter'" +
      " AND j.last_error_code IN ('case_content_conflict','case_not_fresh')) AS retry FROM cases c" +
      " LEFT JOIN case_locations l ON l.case_id=c.id AND l.organization_id=c.organization_id " + folderManagementJoin +
      " LEFT JOIN case_folder_registrations r ON r.case_id=c.id AND r.organization_id=c.organization_id AND r.storage_root_key=l.storage_root_key" +
      " LEFT JOIN LATERAL (SELECT * FROM case_lifecycle_operations o WHERE o.case_id=c.id AND o.organization_id=c.organization_id ORDER BY o.created_at DESC,o.id DESC LIMIT 1) last ON true" +
      " LEFT JOIN case_file_operations f ON f.id=last.linked_file_operation_id AND f.organization_id=c.organization_id AND f.case_id=c.id" +
      " LEFT JOIN jobs j ON j.id=f.active_job_id AND j.organization_id=c.organization_id AND j.target_id=f.id" + failedMoveJoin +
      " WHERE c.organization_id=$1 AND (strpos(c.plate_normalized,$2)>0 OR c.office_number=$2)"
    const rows = (await pool.query(query+" ORDER BY c.updated_at DESC LIMIT 21",[organizationId,search])).rows
    if (['correct','recover','dispute'].includes(action)) {
      const selected = rows.find(row => row.id === req.id)
      demand(selected && selected.version === req.version && selected.location === req.location && !!selected.pending === (action==='dispute'))
      if (action==='dispute') demand(req.signature===signature)
      const { folderManagementDecisionSchema } = await load('node_modules/@hasarbotu/contracts/dist/index')
      const { decideFolderManagement } = await load('dist/cases/folder-management-store')
      const input = folderManagementDecisionSchema.safeParse({ expectedVersion:req.version, expectedLocationVersion:req.location,
        reason:'other', explanation:req.reason, ...(action !== 'correct' ? {action} :
          {action:'correct_plate', correctedPlate:req.plate, ...(selected.folder ? { renameFolder:true } : {})}) })
      demand(input.success, 'Plakayı ve en az üç karakterlik gerekçeyi kontrol edin.')
      const result = await decideFolderManagement(pool, actor, selected.id, input.data)
      demand(result === 'ok', result === 'plate_owner' ? 'Plaka başka bir dosyaya ait.' : 'Kayıt değişti, işlem sürüyor veya klasör henüz doğrulanmadı.')
      return { message: 'Talep kaydedildi. Tarayıcı klasörü doğruladıktan sonra sonucu kontrol edin.' }
    }
    const items = []
    for (const row of rows.slice(0,20)) {
      const { identity, root, source_id, closed_source_id, request_id, busy, failure, move_target, ...item } = row
      if (!row.pending) item.issue = null
      item.retry = !!row.retry
      const folder = root === key ? row.folder : null
      item.source = await markerStatus(config.sourceRoot,folder,identity)
      item.agent = await markerStatus(agentRoot,folder,identity)
      item.canResolveMove = !!(row.move_id && config.officeInventoryOnly && source_id && folder === move_target &&
        !busy && !row.pending && !row.archived && row.verification==='verified' && item.source==='ready' && item.agent==='ready')
      if (action==='resolveMove' && row.id===req.id) {
        demand(item.canResolveMove && row.move_id===req.moveId && row.version===req.version && row.location===req.location &&
          row.office===req.office && row.plate===req.current && req.signature===signature)
        const { reconcileOfficeMove } = await load('dist/cases/office-folder-inventory')
        const ids = await sourceIds(config,[{relativePath:folder}])
        demand(String(ids.get(folder))===source_id,'Klasör kimliği değişti. Kilit kaldırılmadı.')
        const released = await reconcileOfficeMove(pool,config.policy,actor.requestId, {
          caseId:row.id,operationId:row.move_id,caseVersion:row.version,locationVersion:row.location,
        }, async move => {
          demand(move.relative_path===folder && move.source_folder_id===source_id && move.standalone_source===row.previous_folder)
          for (const base of new Set([config.sourceRoot,agentRoot])) {
            const previous = await ordinaryPath(base,move.standalone_source,true)
            demand(await lstat(previous).then(()=>false,error=>{ if (error.code==='ENOENT') return true; throw error }),
              'Önceki klasör hâlâ mevcut. Kaynak ve hedefi karşılaştırın. Kilit kaldırılmadı.')
            demand(await markerStatus(base,folder,move.identity)==='ready','Hedef klasörün kimliği doğrulanamadı. Kilit kaldırılmadı.')
          }
          return true
        })
        demand(released,'Taşıma kaydı değişti veya doğrulama koşulları sağlanmadı. Dosyayı yeniden arayın.')
        return { message:'Önceki taşıma kilidi kaldırıldı. HasarBotu’nda dosyayı yeniden açıp işleminize devam edin.' }
      }
      const pendingWorkspace = row.pending && identity?.kind==='workspace' && item.source==='ready'
      item.canInspect = !config.localIdentityFile && item.source === 'ready' && (item.agent === 'ready' || pendingWorkspace)
      item.canVerify = item.canInspect && identity?.kind === 'pcloud' && !row.archived && !row.pending && row.verification === 'missing'
      const contentId = source_id ?? closed_source_id
      const contentRow = source_id ? row : {...row,source_id:contentId}
      const canRepair = item.canInspect && !!contentId && !row.archived && !busy && !row.pending &&
        row.verification==='verified' && (!failure || item.retry)
      if (['proof','verify','preserve','refreshContent','releasePlan','completeMissing','alignCopies','restoreEmpty'].includes(action) && req.id === row.id) {
        demand(item.canInspect && row.version === req.version && row.location === req.location)
        const protectedPaths=async (db,empty)=>(await db.query(`SELECT relative_path FROM document_versions WHERE case_id=$1
          UNION SELECT relative_path FROM photos WHERE case_id=$1
          UNION SELECT relative_path FROM field_photo_uploads WHERE case_id=$1
          UNION SELECT f.relative_path FROM tracked_files f WHERE f.case_id=$1 AND f.available
            AND ($2::boolean OR EXISTS (SELECT 1 FROM document_observations o WHERE o.file_id=f.id AND o.revision=f.revision
              AND o.status='approved'))`,[row.id,empty])).rows.map(r=>r.relative_path).filter(Boolean)
        const proofConfig = settings.HASARBOTU_AGENT_FRESHNESS_GATE_TOOL_PATH ?
          {...config,runtimeDirectory:dirname(dirname(settings.HASARBOTU_AGENT_FRESHNESS_GATE_TOOL_PATH))} : config
        if (action==='proof') {
          const changedWorkspace = identity?.kind === 'workspace' && contentId &&
            String((await sourceIds(config,[{relativePath:folder}])).get(folder))!==contentId
          if (pendingWorkspace || changedWorkspace || (identity?.kind==='workspace' && !contentId)) {
            const {readWorkspaceFolderIdentity} = await load('dist/cases/source-folder-relocation')
            const {files} = await readWorkspaceFolderIdentity(pool,organizationId,row.id,key,folder,false,row.pending?request_id:undefined,folder)
            return inspectWorkspace(await ordinaryPath(config.sourceRoot,folder),files)
          }
          const proof = await refreshProof(proofConfig, agentRoot, contentRow, false, demand,
            canRepair ? {protectedPaths:()=>protectedPaths(pool,true)} : undefined)
          return {...proof,token:canRepair ? proof.token : undefined,missingToken:canRepair ? proof.missingToken : undefined,
            alignmentToken:canRepair ? proof.alignmentToken : undefined,canRepair}
        }
        if (action==='releasePlan') {
          demand(req.signature===signature && req.office===row.office && req.current===row.plate &&
            !!source_id && row.plan_move && req.moveId===row.plan_move && !row.archived && !row.pending && item.agent==='ready')
          const {releaseInterruptedPlan} = await load('dist/cases/office-folder-inventory')
          const {compareTrees} = await import('./configure-office.mjs')
          const proof = await refreshProof(proofConfig,agentRoot,row,false,demand)
          demand(proof.ready && proof.counts.ok && !proof.issues.length,'İçerik doğrulanamadı. Farkları kontrol edin. Kilit kaldırılmadı.')
          const released = await releaseInterruptedPlan(pool,config.policy,actor.requestId,{
            caseId:row.id, operationId:row.plan_move, caseVersion:row.version, locationVersion:row.location,
          }, async move=>{
            demand(move.folder===folder && move.sourceId===source_id && hash(move.identity)===hash(identity))
            const [cloud,server] = await Promise.all([config.sourceRoot,agentRoot].map(async base=>{
              demand(await markerStatus(base,folder,identity)==='ready')
              return ordinaryPath(base,folder)
            }))
            const counts = await compareTrees(cloud,server,true)
            demand(counts.files>1)
            const ids = await sourceIds(config,[{relativePath:folder},{relativePath:move.other}])
            demand(String(ids.get(folder))===source_id && ids.get(move.other)===null,'Kaynak ve hedef kimlikleri değişti. İşlem durduruldu.')
            for (const base of [config.sourceRoot,agentRoot]) {
              const other = await ordinaryPath(base,move.other,true)
              demand(await lstat(other).then(()=>false,e=>{ if (e.code!=='ENOENT') throw e; return true }),
                'İki klasör de mevcut. Kilit kaldırılmadı.')
            }
            const file=join(vault,'interrupted-'+randomUUID()+'.json')
            const backup=JSON.stringify({ ...move.backup, counts })
            await writeFile(file,backup,{flag:'wx',flush:true})
            return await readFile(file,'utf8')===backup
          })
          demand(released,'Kayıt değişti veya doğrulama koşulları sağlanmadı. Kilit kaldırılmadı.')
          return {message:'Eski işlem yedeklendi ve kilit kaldırıldı. Dosyanın açık veya kapalı durumu korunuyor.'}
        }
        demand(req.signature===signature && (action==='verify' ? item.canVerify && !busy : canRepair))
        const client=await pool.connect()
        try {
          await client.query('BEGIN')
          await client.query("SET LOCAL lock_timeout='3s'")
          const locked = (await client.query(query+" AND c.id=$3 FOR UPDATE OF c NOWAIT",[organizationId,search,row.id])).rows[0]
          const expectedId = action==='verify' ? source_id : contentId
          demand(locked && hash(locked)===hash(row) && expectedId && String((await sourceIds(config,[{relativePath:folder}])).get(folder))===expectedId)
          demand(await markerStatus(config.sourceRoot,folder,identity)==='ready' && await markerStatus(agentRoot,folder,identity)==='ready')
          const resolution = ['preserve','completeMissing','alignCopies','restoreEmpty'].includes(action)
            ? {token:req.token,vault,windows,demand,missing:['completeMissing','alignCopies'].includes(action),
              align:action==='alignCopies',empty:action==='restoreEmpty'} : undefined
          if (resolution?.align || resolution?.empty) {
            demand(req.office===row.office && req.current===row.plate)
            resolution.protectedPaths=resolution.empty ? ()=>protectedPaths(client,true) : await protectedPaths(client,false)
          }
          const proof = await refreshProof(proofConfig,agentRoot,contentRow,true,demand,resolution)
          await client.query('COMMIT')
          if (proof.restored) return {message:proof.restored+' boş fotoğraf yedeklenip doğrulanmış pCloud kopyasıyla tamamlandı. Diğer farklar için tekrar karşılaştırın.'}
          if (proof.copied) return {message:proof.copied+' işlem yedeklenip doğrulandı. Eşitleme bitince içerikleri karşılaştırın ve kaynak kontrolünü yenileyin.'}
          if (proof.syncing) return {message:'İki sürüm yedeklendi. Eşitleme bitince tekrar karşılaştırın ve iki sürümü koruma işlemini tamamlayın.'}
          if (action!=='verify') return {message:proof.ok+' içerik doğrulandı.'+(item.retry?' HasarBotu’nda Güncel Veriyi Yükle ile yeni önizleme oluşturun.':'')}
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        } finally { client.release() }
        return await requeueLocation({pool,load,demand,actor,vault},row)
      }
      item.repairable = item.source === 'missing' && identity?.kind === 'pcloud' && !!identity.registrationId &&
        ['ready','missing'].includes(item.agent) && row.verification === 'verified' && !row.pending && !row.archived
      if (action === 'marker' && row.id === req.id) {
        demand(item.repairable && row.version === req.version && row.location === req.location)
        const ids = await sourceIds(config, [{ relativePath:folder }])
        demand(String(ids.get(folder)) === identity.sourceFolderId,'Kaynak klasör kimliği kayıtla eşleşmedi. Hiçbir dosyaya yazılmadı.')
        const live = await pool.query("SELECT 1 FROM case_locations l JOIN cases c ON c.organization_id=l.organization_id AND l.case_id=c.id WHERE l.organization_id=$1 AND c.id=$2 AND c.version=$3 AND l.version=$4 AND l.relative_path=$5 AND " + caseFolderIdentitySql + "=$6::jsonb",
          [organizationId,row.id,req.version,req.location,folder,JSON.stringify(identity)])
        demand(live.rowCount === 1 && await markerStatus(config.sourceRoot,folder,identity,true) === 'ready')
        return { message:'Eksik kimlik oluşturuldu ve okundu. Eşitleme sonrasında tekrar kontrol edin.' }
      }
      items.push(item)
    }
    demand(action === 'search')
    return { items, more:rows.length > 20 }
  } finally { await pool.end() }
}
let lock
let action
let result
try {
  const req = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'))
  demand(actions.includes(req.action))
  action = req.action
  if (!['search','status','preview','folders','proof'].includes(action)) {
    lock = await open(join(vault,'busy'), 'wx')
    await lock.writeFile(String(process.pid))
    await appendFile(log, JSON.stringify({ action, time:new Date(), status:'started' }) + '\n')
  }
  result = await handle(req, windows('status'))
} catch (error) {
  result = officeFailure(error, error.path === join(vault, 'busy'))
} finally {
  if (lock) {
    await appendFile(log, JSON.stringify({ action, time:new Date(), status:result.error ? 'failed' : 'ok' }) + '\n')
    await lock.close()
    await rm(join(vault, 'busy'))
  }
}
console.log(Buffer.from(JSON.stringify(result)).toString('base64'))
