import { createContext, useEffect, useState } from 'react'
import { folderAlertsResponseSchema, type FolderAlertsResponse } from '@hasarbotu/contracts'
import { useSession } from '../app/sessionContext'
import { trackingRequest, TrackingHttpError } from '../features/tracking/trackingApi'

type Alerts = { data?: FolderAlertsResponse; failed: boolean; reload: () => void }
export const FolderAlertsContext = createContext<Alerts | null>(null)

export function useFolderAlerts(): Alerts | null {
  const { mode, user, reportUnauthorized } = useSession()
  const key = mode === 'api' && user?.roles.includes('admin') ? user.organizationId + '/' + user.id : null
  const [state, setState] = useState<{ key: string; data?: FolderAlertsResponse; failed: boolean }>()
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    let pending = false
    async function load() {
      if (!key || pending) return
      pending = true
      try {
        const data = folderAlertsResponseSchema.parse(await trackingRequest('administration/folder-alerts', undefined, controller.signal))
        if (!controller.signal.aborted) setState({ key, data, failed: false })
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof TrackingHttpError && error.status === 401) reportUnauthorized()
        const denied = error instanceof TrackingHttpError && [401, 403].includes(error.status)
        setState(previous => ({ key, failed: true, data: !denied && previous?.key === key ? previous.data : undefined }))
      } finally { pending = false }
    }
    void load()
    const update = () => { if (!document.hidden) void load() }
    const timer = window.setInterval(update, 120_000)
    document.addEventListener('visibilitychange', update)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [key, revision, reportUnauthorized])
  if (!key) return null
  return { ...(state?.key === key ? state : { failed: false }), reload: () => refresh(n => n + 1) }
}
