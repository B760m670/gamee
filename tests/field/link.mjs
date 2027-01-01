// Explicit opt-in only. Use the actual client URL, TLS and response limits.
// Never put temporary session credentials in argv or in CI logs.
import { sendLink } from '../../apps/mobile/ios/utils/httpsLink.ts'
import { createInterface } from 'node:readline'
if (process.env.SPIRIT_LINK_LIVE !== '1') throw Error('Missing opt-in')
for await (const body of createInterface({ input: process.stdin })) {
  const reply = await sendLink(fetch, body, AbortSignal.timeout(8000))
  process.stdout.write(reply.text + '\n')
}
