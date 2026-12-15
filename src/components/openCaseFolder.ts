import type { CaseLocationResponse } from '@hasarbotu/contracts'

async function readLocation(caseId: string) {
  const response = await fetch(`/api/v1/cases/${encodeURIComponent(caseId)}/location?folderIdentity=true`, { credentials: 'include', cache: 'no-store' })
  if (response.status === 404) return null
  if (!response.ok) throw new Error('Case location request failed')
  return (await response.json() as CaseLocationResponse).location
}

export interface FolderOpenNotice {
  message: string
  canChooseRoot?: boolean
}

export async function openCaseFolder(caseId: string, chooseRoot: boolean): Promise<FolderOpenNotice | null> {
  const folders = window.hasarbotuFolders
  if (!folders) return { message: 'Klasörü açmak için masaüstü uygulamasını kullanın.' }
  const location = await readLocation(caseId)
  if (!location) return { message: 'Bu dosyanın kayıtlı klasör konumu yok.' }
  if (location.folderIdentity === undefined) return { message: 'Sunucu klasör kimliği göndermedi. Sunucu sürümünü yöneticinize bildirin.' }
  if (location.verificationStatus === 'pending') return { message: 'Klasör doğrulaması bekleniyor. Biraz sonra tekrar deneyin.' }
  if (location.verificationStatus === 'missing') return { message: 'Klasör kayıtlı konumda doğrulanamadı. pCloud eşitlemesini ve klasörün taşınıp taşınmadığını kontrol edin.' }
  if (location.verificationStatus !== 'verified' || !location.folderIdentity) {
    return { message: 'Bu dosyanın doğrulanmış klasör kimliği yok.' }
  }

  let result = await folders.open(location.storageRootKey, location.relativePath, chooseRoot, location.folderIdentity)
  if (!chooseRoot && (result === 'folder_unavailable' || result === 'folder_identity_unverified')) {
    const current = await readLocation(caseId)
    if (current?.verificationStatus === 'verified' && current.folderIdentity && current.version !== location.version) {
      result = await folders.open(current.storageRootKey, current.relativePath, false, current.folderIdentity)
    }
  }
  if (result === 'folder_identity_unverified') return { message: 'Yerel klasör kimliği doğrulanamadı.', canChooseRoot: true }
  if (result === 'folder_unavailable') return {
    message: chooseRoot ? 'Dosya klasörü seçilen konumda bulunamadı.' : 'Kayıtlı klasör bu bilgisayarda açılamadı. pCloud bağlantısını ve eşitlemeyi kontrol edip yeniden deneyin.',
    canChooseRoot: true,
  }
  return null
}
