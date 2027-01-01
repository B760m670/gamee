import type { DirectoryState } from './operatorDirectory'

interface Connection {
  link?: string
  directory: DirectoryState
  internetEnabled: boolean
  connectedPeers: string[]
}

// A peer may be another local slot. Never infer WAN reachability from
// the connection count, a global-looking IP, or a ledger sync alone.
export function entryProblem(network: Connection) {
  if (!network.internetEnabled || network.connectedPeers.length || network.link === 'ready' || network.link === 'starting') return null
  if (network.directory === 'empty') return 'В списке нет доступных адресов'
  if (network.directory === 'unavailable') return 'Не удалось загрузить адреса'
  return null
}

export const entryAdvice = 'Включите Spirit Link в разделе «Сеть» на обоих устройствах или добавьте адрес доступного узла.'

// One additional attempt after a failed, explicitly submitted search.
// A new term, leaving the screen, or switching accounts cancels this ticket.
export function searchRecovery(account: string, peer: string, term: string, started: number) {
  let failedOffline = false
  let consumed = false
  return (current: { account: string; peer: string; term: string; connected: boolean;
    enabled: boolean; found: boolean; stage: string }, now: number) => {
    const elapsed = now - started
    if (!current.enabled || current.found || current.account !== account || current.peer !== peer ||
        current.term !== term || elapsed < 0 || elapsed > 120_000) consumed = true
    if (consumed) return false
    const failed = ['offline', 'missing', 'unreachable'].includes(current.stage)
    if (!current.connected) { failedOffline = failed; return false }
    if (!failedOffline || !failed) return false
    consumed = true
    return true
  }
}
