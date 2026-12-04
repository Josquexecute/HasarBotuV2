import { z } from 'zod'

export const desktopReleaseSchema = z.strictObject({
  version: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/).max(32),
  platform: z.literal('win32'),
  arch: z.literal('x64'),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().min(2).max(250 * 1024 * 1024),
  publishedAt: z.iso.datetime(),
  notes: z.string().max(4000),
})
export type DesktopRelease = z.infer<typeof desktopReleaseSchema>

export const desktopReleaseResponseSchema = z.strictObject({ release: desktopReleaseSchema.nullable() })

export const DESKTOP_RELEASE_REPOSITORY = 'Josquexecute/HasarBotuV2'
export const DESKTOP_RELEASE_API = 'https://api.github.com/repos/' + DESKTOP_RELEASE_REPOSITORY + '/releases/latest'

const githubDesktopReleaseSchema = z.object({
  tag_name: z.string().regex(/^v\d+\.\d+\.\d+$/u),
  draft: z.literal(false),
  prerelease: z.literal(false),
  body: z.string().refine(value => value.includes('<!-- hasarbotu-channel:win32-x64-api-v1 -->')),
  published_at: z.iso.datetime(),
  assets: z.array(z.object({ name: z.string() }).passthrough()),
})

export function parseGitHubDesktopRelease(value: unknown): DesktopRelease {
  const data = githubDesktopReleaseSchema.parse(value)
  const version = data.tag_name.slice(1)
  const asset = z.object({
    state: z.literal('uploaded'),
    browser_download_url: z.literal('https://github.com/' + DESKTOP_RELEASE_REPOSITORY + '/releases/download/v' + version + '/HasarBotu-Kurulum.exe'),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
    size: z.number(),
  }).parse(data.assets.find(item => item.name === 'HasarBotu-Kurulum.exe'))
  return desktopReleaseSchema.parse({
    version,platform: 'win32',arch: 'x64',size: asset.size,sha256: asset.digest.slice(7),
    publishedAt: data.published_at,notes: data.body.replace(/<!--[^]*?-->/gu,'').trim(),
  })
}
