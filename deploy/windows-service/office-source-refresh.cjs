const fs=require('node:fs')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {createRequire}=require('node:module')
const {loadSourceRefreshConfig}=require('./office-source-refresh-config.cjs')
const reportDirectory=process.env.HASARBOTU_SOURCE_REFRESH_DIRECTORY||__dirname
const stamp=new Date().toISOString().replaceAll(':','').replaceAll('.','')
const pendingOnly=process.env.HB_SOURCE_REFRESH_PENDING_ONLY==='1'
const latestPath=reportDirectory+(pendingOnly?'/pending-latest.json':'/latest.json')
// A scan can take several minutes. Keep the last complete list visible until its replacement is ready.
let prior
function writeLatest(report){
 if(report.status==='RUNNING'||report.status==='FAIL'){
  prior??=readPrevious()
  if(Array.isArray(prior.held)){
   report.held=prior.held
   report.heldAsOf=prior.heldAsOf??prior.checkedAt
  }
 }
 const temp=latestPath+'.'+stamp+'.'+process.pid+'.tmp'
 fs.writeFileSync(temp,JSON.stringify(report,null,2),{flag:'wx',flush:true})
 fs.renameSync(temp,latestPath)
}
function readPrevious(){
 try{return JSON.parse(fs.readFileSync(latestPath,'utf8').replace(/^\uFEFF/,''))??{}}
 catch(error){if(error instanceof SyntaxError||error.code==='ENOENT')return {};throw error}
}
;(async()=>{
 const config=loadSourceRefreshConfig(reportDirectory)
 const root=config.runtimeRoot
 const roots=JSON.parse(process.env.HASARBOTU_AGENT_ROOTS)
 const rootKey=config.storageRootKey??(Object.keys(roots).length===1?Object.keys(roots)[0]:undefined)
 const targetRoot=rootKey&&roots[rootKey]
 if(!targetRoot)throw new Error('SOURCE_REFRESH_ROOT_CONFIGURATION_INVALID')
 if(!fs.statSync(config.sourceRoot).isDirectory())throw new Error('PCLOUD_SOURCE_NOT_AVAILABLE')
 function underRoot(base,relative){
  if(path.win32.isAbsolute(relative))throw new Error('ABSOLUTE_CASE_PATH_REJECTED')
  const resolved=path.resolve(base,relative)
  if(!resolved.toUpperCase().startsWith(path.resolve(base).toUpperCase()+path.sep))throw new Error('CASE_PATH_OUTSIDE_ROOT')
  return resolved
 }
 const pg=createRequire(root+'/services/api/package.json')('pg')
 const url=new URL(process.env.DATABASE_URL)
 if(!['127.0.0.1','localhost'].includes(url.hostname)||url.pathname!=='/'+config.databaseName)throw new Error('SOURCE_REFRESH_DATABASE_MISMATCH')
 const db=new pg.Client({connectionString:url.href});await db.connect()
 let rows
 try{rows=(await db.query(`SELECT c.id case_id,l.relative_path,
   (SELECT json_object_agg(f.relative_path,json_build_array(f.current_hash,extract(epoch FROM o.observed_at)*1000))
    FROM tracked_files f JOIN document_observations o ON o.file_id=f.id AND o.revision=f.revision
    WHERE f.organization_id=c.organization_id AND f.case_id=c.id AND f.storage_root_key=l.storage_root_key AND f.available) AS tracked
   FROM case_locations l JOIN cases c ON c.id=l.case_id AND c.organization_id=l.organization_id
  WHERE c.organization_id=$3 AND NOT c.is_archived
   AND l.verification_status='verified' AND l.storage_root_key=$2
   AND ($1::boolean=false OR EXISTS (
    SELECT 1 FROM case_file_operations operation JOIN jobs job ON job.id=operation.active_job_id
    WHERE operation.organization_id=c.organization_id AND operation.case_id=c.id
     AND operation.approved_by_user_id IS NOT NULL
     AND job.status IN ('pending','leased') AND job.last_error_code='case_not_fresh'
   )) ORDER BY c.id`,[pendingOnly,rootKey,config.organizationId])).rows}finally{await db.end()}
 const cases=rows.map(r=>({caseId:r.case_id,caseRelativePath:r.relative_path,targetCaseRoot:underRoot(targetRoot,r.relative_path),sourceCaseRoot:underRoot(config.sourceRoot,r.relative_path),mirrorTracking:r.tracked??{}}))
 const {findCasesNeedingAttestation,buildAttestationRecordsBatch,writeAttestationRecord}=await import(pathToFileURL(root+'/tools/pcloud-source-attestation.mjs'))
 const started=Date.now()
 writeLatest({checkedAt:new Date().toISOString(),status:'RUNNING',stage:'SELECTING_CURRENT_REVISIONS',casesChecked:cases.length})
 const directSourceRoot=path.resolve(targetRoot).toUpperCase()===path.resolve(config.sourceRoot).toUpperCase()?config.sourceRoot:undefined
 const check=cases=>findCasesNeedingAttestation({cases,databasePath:process.env.HASARBOTU_AGENT_PCLOUD_DB_PATH,topLevelFolderName:process.env.HASARBOTU_AGENT_PCLOUD_TOP_LEVEL_FOLDER,attestationStoreDirectory:process.env.HASARBOTU_AGENT_ATTESTATION_STORE,directSourceRoot})
 const selected=cases.length===0?{casesToRefresh:[],heldCases:[],checkedFiles:0}:await check(cases)
 const heldByPath=new Map(selected.heldCases.map(item=>[item.caseRelativePath,item]))
 const refreshed=[]
 let refreshedCases=0,sourceFilesAttested=0
 const preview=process.env.HB_SOURCE_REFRESH_PLAN_ONLY==='1'
 function progress(){writeLatest({checkedAt:new Date().toISOString(),status:'RUNNING',stage:'READING_SOURCE_BYTES',casesChecked:cases.length,casesRequiringNewSourceProof:selected.casesToRefresh.length,refreshedCases,sourceFilesAttested,heldCases:heldByPath.size,durationMs:Date.now()-started})}
 if(!preview)progress()
 async function refresh(group){
  const records=await buildAttestationRecordsBatch({cases:group,databasePath:process.env.HASARBOTU_AGENT_PCLOUD_DB_PATH,topLevelFolderName:process.env.HASARBOTU_AGENT_PCLOUD_TOP_LEVEL_FOLDER,attestedBy:'office-independent-source-refresh'})
  for(const record of records)await writeAttestationRecord(process.env.HASARBOTU_AGENT_ATTESTATION_STORE,record)
  refreshed.push(...group)
  refreshedCases+=group.length;sourceFilesAttested+=records.length
 }
 if(!preview)for(let i=0;i<selected.casesToRefresh.length;i+=20){
  const group=selected.casesToRefresh.slice(i,i+20)
  try{await refresh(group)}catch(e){
   if(!e.safeCode&&!['ENOENT','EACCES','EPERM','EIO'].includes(e.code))throw e
   for(const item of group){try{await refresh([item])}catch(error){if(!error.safeCode&&!['ENOENT','EACCES','EPERM','EIO'].includes(error.code))throw error;heldByPath.set(item.caseRelativePath,{caseId:item.caseId,caseRelativePath:item.caseRelativePath,code:error.safeCode||error.code,fileSystemCode:error.fileSystemCode,sourceRelativePath:error.sourceRelativePath})}}
  }
  progress()
 }
 if(refreshed.length&&!directSourceRoot){
  const after=await check(refreshed)
  for(const item of refreshed)heldByPath.delete(item.caseRelativePath)
  for(const {caseRelativePath} of after.casesToRefresh)heldByPath.set(caseRelativePath,{caseRelativePath,code:'source_held'})
  for(const item of after.heldCases)heldByPath.set(item.caseRelativePath,item)
 }
 const held=[...heldByPath.values()]
 const proof={checkedAt:new Date().toISOString(),status:preview?'PREVIEW':held.length?'PARTIAL':'PASS',pendingOnly,directSource:directSourceRoot!==undefined,casesChecked:cases.length,filesChecked:selected.checkedFiles,casesRequiringNewSourceProof:selected.casesToRefresh.length,refreshedCases,sourceFilesAttested,heldCases:held.length,held,durationMs:Date.now()-started,sourceReadOnly:true,targetReadOnly:true,gateBypassed:false}
 if(!pendingOnly||cases.length>0)fs.writeFileSync(reportDirectory+'/'+stamp+'.json',JSON.stringify(proof,null,2),{flag:'wx'})
 writeLatest(proof)
 if(!pendingOnly&&config.statusFile)fs.writeFileSync(config.statusFile,'\uFEFF'+`Kaynak doğrulaması: ${proof.status}\r\nTarih: ${proof.checkedAt}\r\nKontrol edilen klasör: ${proof.casesChecked}\r\nYeni kaynak kanıtı gereken: ${proof.casesRequiringNewSourceProof}\r\nYenilenen: ${refreshedCases}\r\nBekleyen: ${held.length}\r\nEvraklara yazılmadı; dosya işlemlerinin güvenlik kontrolü devam ediyor.\r\n`)
})().catch(e=>{
 const failure={checkedAt:new Date().toISOString(),status:'FAIL',stage:'SOURCE_REFRESH',pendingOnly,code:e.safeCode||e.code||e.message}
 fs.writeFileSync(reportDirectory+'/failure-'+stamp+'.json',JSON.stringify(failure))
 writeLatest(failure)
 process.exitCode=1
})
