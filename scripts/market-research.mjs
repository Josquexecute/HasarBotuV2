import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { addMarketLink, evaluateSavedMarket, saveMarketCapture } from '@hasarbotu/file-agent/value-loss-research'

const [action, store, argument, screenshot] = process.argv.slice(2)
if (!store || !argument || !['add', 'open', 'capture', 'evaluate'].includes(action)) {
  throw new Error('Usage: node scripts/market-research.mjs add|open|capture|evaluate <local-store> <listing-url|metadata.json|query.json> [screenshot.png]')
}

async function boundedRead(path, limit) {
  if ((await stat(path)).size > limit) throw new Error('market_input_limit')
  const data = await readFile(path)
  if (data.length > limit) throw new Error('market_input_limit')
  return data
}

async function json(path) {
  return JSON.parse((await boundedRead(path, 16 * 1024)).toString('utf8').replace(/^\uFEFF/u, ''))
}

let result
if (action === 'add' || action === 'open') {
  result = await addMarketLink(store, argument)
  if (action === 'open') {
    if (process.platform !== 'win32') throw new Error('market_open_browser_windows_only')
    await new Promise((resolve, reject) => {
      const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', result.url],
        { stdio: 'ignore', windowsHide: true, shell: false })
      child.once('error', reject)
      child.once('exit', code => code === 0 ? resolve() : reject(new Error('market_browser_open_failed')))
    })
  }
} else if (action === 'capture') {
  // Open the listing yourself; import only the visible evidence crop and the public vehicle facts.
  result = await saveMarketCapture(store, await json(argument), screenshot ? await boundedRead(screenshot, 5 * 1024 * 1024) : undefined)
} else {
  result = await evaluateSavedMarket(store, await json(argument))
}
console.log(JSON.stringify(result, null, 2))
