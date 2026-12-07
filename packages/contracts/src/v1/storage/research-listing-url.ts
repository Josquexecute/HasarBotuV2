const providers = [
  { name: 'kimbulur', hosts: ['www.kimbulur.com'], detail: /^\/ilan\/[\w-]+-([0-9]{5,})\/?$/iu },
  { name: 'arabam', hosts: ['www.arabam.com', 'arabam.com'], detail: /^\/ilan\/(?:[\w-]+\/)+([0-9]{5,})\/?$/iu },
  { name: 'sahibinden', hosts: ['www.sahibinden.com', 'sahibinden.com'], detail: /^\/ilan\/[\w-]+-([0-9]{5,})\/detay\/?$/iu },
  { name: 'dod', hosts: ['dod.com.tr', 'www.dod.com.tr'], detail: /^\/arac-detay\/(suggetionid-[\w-]+)\/?$/iu },
  { name: 'toyota', hosts: ['www.toyota.com.tr'], detail: /^\/ikinci-el\/arac-detay\.[\w-]+-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/iu },
  { name: 'otonomi', hosts: ['otonomi.com', 'www.otonomi.com'], detail: /^\/ilan\/[\w-]+\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/iu },
] as const

/** The registry describes manually opened detail pages; it grants no automated access. */
export function parseListingUrl(input: string) {
  if (typeof input !== 'string' || input.length > 500) return undefined
  try {
    const url = new URL(input)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return undefined
    const provider = providers.find(item => item.hosts.some(host => host === url.hostname))
    const id = provider?.detail.exec(url.pathname)?.[1]?.toLowerCase()
    return provider && id ? { provider: provider.name, id, url: url.href } : undefined
  } catch {
    return undefined
  }
}



/** Manual evidence only. The caller stores the URL and never fetches it. */
export function parseManualListingUrl(input: string) {
  const known = parseListingUrl(input)
  if (known) return known
  if (typeof input !== 'string' || input.length > 500 || /[\s\\?#]/u.test(input)) return undefined
  try {
    const url = new URL(input)
    const host = url.hostname.replace(/^www\./u, '')
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/u.test(host)
      || /\.(?:local|localhost|internal|test|invalid|example|onion|lan|home|arpa)$/u.test(host)
      || providers.some(provider => provider.hosts.some(name => name.replace(/^www\./u, '') === host))
      || !/^\/(?:[\w.-]+\/)*[\w.-]+\/?$/u.test(url.pathname)
      || !/\d/u.test(url.pathname)) return undefined
    return { provider: host, id: url.pathname.replace(/\/$/u, ''), url: url.href }
  } catch {
    return undefined
  }
}
