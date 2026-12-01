import {
  caseFileChunkBytes, caseFileRoute, caseFileUploadBytes,
  type CaseFolderBrowseRequest, type CaseFolderBrowseResult,
} from '@hasarbotu/contracts'

const messages: Readonly<Record<string, string>> = {
  location_not_found: 'Bu dosyanın doğrulanmış merkezi klasörü bulunamadı.',
  location_changed: 'Klasör konumu değişti. Listeyi yenileyin.',
  entry_not_found: 'Öğe taşınmış veya silinmiş olabilir. Listeyi yenileyin.',
  entry_changed: 'Öğe değişti. Listeyi yenileyin.',
  case_closed: 'Kapalı dosyanın klasörü salt okunurdur.',
  case_busy: 'Bu dosyanın klasöründe başka bir işlem sürüyor.',
  case_not_fresh: 'Dosyalar henüz eşitlenmedi. Biraz sonra yeniden deneyin.',
  folder_identity_required: 'Klasör kimliği eksik. Klasör Bağlantıları’nı kontrol edin.',
  folder_identity_unverified: 'Klasör kimliği doğrulanamadı.',
  file_exists: 'Aynı adlı bir dosya var.',
  upload_capacity: 'Yükleme kapasitesi dolu. Biraz sonra yeniden deneyin.',
}

export function caseFileUrl(caseId: string, suffix = '', query?: URLSearchParams) {
  return caseFileRoute.replace(':caseId', encodeURIComponent(caseId)) + suffix + (query ? '?' + query : '')
}

function pathQuery(path: readonly string[], version?: number) {
  const query = new URLSearchParams({ path: JSON.stringify(path) })
  if (version !== undefined) query.set('version', String(version))
  return query
}

async function responseError(response: Response): Promise<Extract<CaseFolderBrowseResult, { kind: 'error' }>> {
  const body = await response.json().catch(() => null) as { code?: string } | null
  const code = body?.code ?? ''
  const message = response.status === 401 ? 'Oturumunuz sona erdi. Yeniden giriş yapın.'
    : response.status === 403 ? 'Bu işlem için yetkiniz yok.'
      : messages[code] ?? 'Merkezi dosya işlemi tamamlanamadı. Yeniden deneyin.'
  return { kind: 'error', message, ...([401, 403].includes(response.status) || ['location_not_found', 'location_changed', 'folder_identity_required', 'folder_identity_unverified'].includes(code) ? { reset: true } : {}) }
}

export async function browseCaseFiles(request: CaseFolderBrowseRequest): Promise<CaseFolderBrowseResult> {
  const { caseId, path, locationVersion, action } = request
  const query = pathQuery(path, locationVersion)
  if (action === 'download') {
    const url = caseFileUrl(caseId, '/download', query)
    const response = await fetch(url, {
      credentials: 'same-origin', cache: 'no-store', headers: { range: 'bytes=0-0' },
    })
    const emptyFile = response.status === 416 && response.headers.get('content-range') === 'bytes */0'
    if (!response.ok && !emptyFile) return responseError(response)
    await response.body?.cancel()
    const link = document.createElement('a')
    link.href = url
    link.download = path.at(-1) ?? ''
    document.body.append(link)
    try { link.click() } finally { link.remove() }
    return { kind: 'downloaded' }
  }
  if (action === 'paste') {
    const response = await fetch(caseFileUrl(caseId, '/copy'), {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: locationVersion, path, source: request.source, names: request.names }),
    })
    return response.ok ? await response.json() as CaseFolderBrowseResult : responseError(response)
  }
  if (action === 'preview' && request.page) query.set('page', String(request.page))
  const response = await fetch(caseFileUrl(caseId, action === 'preview' ? '/preview' : '', query), {
    credentials: 'same-origin', cache: 'no-store',
  })
  return response.ok ? await response.json() as CaseFolderBrowseResult : responseError(response)
}

async function sendUploadPart(url: string, init: RequestInit) {
  const options: RequestInit = { credentials: 'same-origin', cache: 'no-store', ...init }
  const first = await fetch(url, options).catch(() => undefined)
  if (first && ![502, 504].includes(first.status)) return first
  await first?.body?.cancel()
  await new Promise(resolve => setTimeout(resolve, 700))
  return fetch(url, options)
}

export async function uploadCaseFile(caseId: string, path: readonly string[], version: number, file: File): Promise<CaseFolderBrowseResult> {
  if (file.size > caseFileUploadBytes) return { kind: 'error', message: 'Dosya en fazla 512 MB olabilir.' }
  const query = pathQuery([...path, file.name], version)
  query.set('id', crypto.randomUUID())
  query.set('size', String(file.size))
  let offset = 0
  while (offset < file.size) {
    const end = Math.min(offset + caseFileChunkBytes, file.size)
    query.set('offset', String(offset))
    const response = await sendUploadPart(caseFileUrl(caseId, '/upload', query), {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: file.slice(offset, end),
    })
    if (!response.ok) return responseError(response)
    const result = await response.json() as { offset: number }
    if (result.offset !== end) return { kind: 'error', message: 'Yükleme kaldığı yeri doğrulayamadı.' }
    offset = end
  }
  query.delete('offset')
  const response = await sendUploadPart(caseFileUrl(caseId, '/upload/finish', query), { method: 'POST' })
  return response.ok ? await response.json() as CaseFolderBrowseResult : responseError(response)
}
