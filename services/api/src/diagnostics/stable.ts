import { DESKTOP_RELEASE_API,parseGitHubDesktopRelease } from '@hasarbotu/contracts'

export function createStableVersionLookup() {
  let cached: { expires: number; result: Promise<string | null> } | undefined
  return () => {
    if (cached && cached.expires > Date.now()) return cached.result
    const result = fetch(DESKTOP_RELEASE_API,{
      credentials: 'omit',redirect: 'error',signal: AbortSignal.timeout(4000),
    }).then(async response => response.ok ? parseGitHubDesktopRelease(await response.json()).version : null).catch(() => null)
    cached = { result,expires: Date.now()+300000 }
    return result
  }
}
