/**
 * Plugin-owned interactive notification surface for Windows.
 *
 * Each actionable reminder runs one short-lived process that displays a native
 * WinUI 3 acrylic card (or WPF fallback) in the desktop work area's bottom-right
 * corner. WinUI uses dedicated, per-process pipes for the click and confirmation.
 * Older WinUI and WPF can still use the private one-shot inbox file. Both paths
 * validate the receipt and consume the same single pending request.
 */

import { execFile, spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, lstatSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanText, errorSummary } from './core.js'

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
export const POPUP_SCRIPT = join(PACKAGE_ROOT, 'popup.ps1')
export const POPUP_POWERSHELL = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
export const WINUI_DIR = join(PACKAGE_ROOT, 'tools', 'winui')
export const WINUI_EXE = join(WINUI_DIR, 'DshNotifyCard.exe')
export const DEFAULT_POPUP_SPOOL = join(process.env.LOCALAPPDATA ?? process.env.TEMP ?? '.', 'dsh-desktop-notify', 'popup-results.jsonl')
export const FOREGROUND_HELPER = join(PACKAGE_ROOT, 'tools', 'dsh-window.exe')

const RESULTS = new Set([
  'allow',
  'reject',
  'approve',
  'open',
  'retry',
  'retry-error',
  'reconnect',
  'dismiss',
  'expire',
  'submit',
  'reply',
  'allow-session-tool',
  'allow-always-tool',
  'mute-session',
  'open-settings',
])

const ALWAYS_ALLOWED_ACTIONS = ['open', 'dismiss', 'expire']

export function isValidActionId(id) {
  if (typeof id !== 'string' || id === '') return false
  if (RESULTS.has(id)) return true
  if (/^option:[0-9]{1,2}$/u.test(id)) return true
  if (/^set-preset:[a-z0-9_-]{1,32}$/u.test(id)) return true
  return false
}

function parseJsonOutput(stdout) {
  const lines = String(stdout ?? '').trim().split(/\r?\n/u).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const value = JSON.parse(lines[index])
      if (value !== null && typeof value === 'object') return value
    } catch { /* keep looking for the helper's JSON line */ }
  }
  return null
}

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function resolvePopupSpoolPath(config = {}, env = process.env) {
  if (typeof config.popupSpoolPath === 'string' && config.popupSpoolPath.trim() !== '') return config.popupSpoolPath.trim()
  if (typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim() !== '') {
    return join(env.LOCALAPPDATA.trim(), 'dsh-desktop-notify', 'popup-results.jsonl')
  }
  return DEFAULT_POPUP_SPOOL
}

export class PopupBridge {
  constructor({
    config,
    getConfig,
    log = () => {},
    popupScript = POPUP_SCRIPT,
    winuiExe = WINUI_EXE,
    spoolPath,
    powershellPath = POPUP_POWERSHELL,
    foregroundHelperPath = FOREGROUND_HELPER,
    spawnImpl = spawn,
    execFileImpl = execFile,
    foregroundQuery,
    pollMs = 90,
  }) {
    this.staticConfig = config
    this.getConfig = typeof getConfig === 'function' ? getConfig : () => this.staticConfig
    this.log = log
    this.popupScript = popupScript
    this.winuiExe = winuiExe
    this.spoolPath = spoolPath || resolvePopupSpoolPath(this.config)
    this.inboxDir = dirname(this.spoolPath)
    this.powershellPath = powershellPath
    this.foregroundHelperPath = foregroundHelperPath
    this.spawnImpl = spawnImpl
    this.execFileImpl = execFileImpl
    this.customForegroundQuery = foregroundQuery
    this.pollMs = pollMs
    this.listeners = new Set()
    this.timer = undefined
    this.receipts = new Map()
    this.acknowledgements = new Set()
    this.activeSlots = new Map()
    this.clientFocus = null
    this.initError = ''
    this.readWarning = ''
    this.disposed = false
    try {
      mkdirSync(this.inboxDir, { recursive: true })
      for (const name of readdirSync(this.inboxDir)) {
        if (/^popup-[0-9a-f]{32}\.jsonl(?:\.ack)?$/u.test(name)) {
          // Other live hosts can share this directory. Only reap stale receipts.
          const file = join(this.inboxDir, name)
          try {
            const info = lstatSync(file)
            if (info.isFile() && Date.now() - info.mtimeMs > 86_400_000) unlinkSync(file)
          } catch { /* already removed or unavailable */ }
        }
      }
    } catch (error) {
      this.initError = errorSummary(error)
      this.log(`could not initialize popup result inbox: ${this.initError}`)
    }
  }

  get config() {
    return this.getConfig()
  }

  winuiAvailable() {
    return existsSync(this.winuiExe)
  }

  wpfAvailable() {
    return !this.initError && existsSync(this.popupScript) && existsSync(this.powershellPath)
  }

  available() {
    const renderer = this.config.popupRenderer ?? 'auto'
    if (renderer === 'winui3') return this.winuiAvailable()
    if (renderer === 'wpf') return this.wpfAvailable()
    return this.winuiAvailable() || this.wpfAvailable()
  }

  reportClientFocus(focused) {
    const previous = this.clientFocus === null ? null : this.clientFocus.focused
    this.clientFocus = { focused: Boolean(focused), at: Date.now() }
    return previous
  }

  recentClientFocus(maxAgeMs = 120_000) {
    if (this.clientFocus === null) return null
    if (Date.now() - this.clientFocus.at > maxAgeMs) return null
    return this.clientFocus.focused
  }

  async isDshForeground() {
    if (this.disposed) return true
    if (typeof this.customForegroundQuery === 'function') {
      try { return Boolean(await this.customForegroundQuery()) } catch { return true }
    }
    if (!existsSync(this.foregroundHelperPath)) {
      const fallback = this.recentClientFocus()
      return fallback !== null ? fallback : true
    }
    return await new Promise((resolve) => {
      try {
        this.execFileImpl(this.foregroundHelperPath, ['foreground'], { windowsHide: true, timeout: 3000, encoding: 'utf8', maxBuffer: 256 * 1024 }, (error, stdout) => {
          if (error) {
            const fallback = this.recentClientFocus()
            resolve(fallback !== null ? fallback : true)
            return
          }
          const output = parseJsonOutput(stdout)
          if (typeof output?.isDsh !== 'boolean') {
            const fallback = this.recentClientFocus()
            resolve(fallback !== null ? fallback : true)
            return
          }
          resolve(output.isDsh)
        })
      } catch {
        const fallback = this.recentClientFocus()
        resolve(fallback !== null ? fallback : true)
      }
    })
  }

  async focusDsh() {
    if (!existsSync(this.foregroundHelperPath)) return false
    return await new Promise((resolve) => {
      try {
        this.execFileImpl(this.foregroundHelperPath, ['focus'], { windowsHide: true, timeout: 3000, encoding: 'utf8', maxBuffer: 256 * 1024 }, (error, stdout) => {
          if (error) { resolve(false); return }
          resolve(parseJsonOutput(stdout)?.focused === true)
        })
      } catch { resolve(false) }
    })
  }

  allocateSlot(id) {
    const used = new Set(this.activeSlots.values())
    let slot = 0
    while (used.has(slot)) slot += 1
    this.activeSlots.set(id, slot)
    return slot
  }

  unlinkInbox(receipt) {
    try { unlinkSync(receipt.path) } catch (error) {
      if (error?.code !== 'ENOENT') this.log(`popup inbox cleanup failed: ${errorSummary(error)}`)
    }
  }

  removeReceipt(receipt, { kill = false } = {}) {
    clearTimeout(receipt.watchdog)
    if (this.receipts.get(receipt.id) === receipt) {
      this.receipts.delete(receipt.id)
      this.activeSlots.delete(receipt.id)
      if (this.receipts.size === 0) this.stopPolling()
    }
    if (kill && receipt.child !== undefined) {
      try { receipt.child.kill() } catch { /* already exited */ }
    }
    this.unlinkInbox(receipt)
  }

  attachPipes(receipt, child) {
    // Handle asynchronous EPIPE as well as synchronous write failures. A card
    // closing before its confirmation must never interrupt the DSH process.
    for (const channel of ['stdin', 'stdout', 'stderr']) {
      child[channel]?.on('error', error => this.log(`popup ${channel} closed: ${error?.code ?? 'I/O error'}`))
    }
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', chunk => {
      const diagnostic = /^DSH_NOTIFY_ERROR:([a-zA-Z0-9_.]{1,96})\s*$/mu.exec(chunk)
      if (diagnostic) this.log(`popup reported ${diagnostic[1]}`)
    })
    let buffer = ''
    let overflow = false
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', chunk => {
      if (receipt.child !== child || this.receipts.get(receipt.id) !== receipt) return
      // Bound partial lines, and never treat the tail of a truncated message
      // as a new action. setEncoding keeps split UTF-8 responses intact.
      const lines = chunk.split('\n')
      for (const [index, part] of lines.entries()) {
        if (buffer.length + part.length > 64 * 1024) overflow = true
        if (!overflow) buffer += part
        if (index === lines.length - 1) break
        if (!overflow && this.consumeLine(receipt, buffer, 'stdio')) {
          buffer = ''
          return
        }
        buffer = ''
        overflow = false
      }
    })
  }

  showInteractive(payload) {
    if (this.disposed) return Promise.resolve(false)
    if (!this.available()) {
      this.log('popup surface unavailable')
      return Promise.resolve(false)
    }
    if (this.receipts.has(payload.id)) return Promise.resolve(false)
    const nonce = randomBytes(16).toString('hex')
    const tag = typeof payload.tag === 'string' && payload.tag !== '' ? payload.tag : `dsh-notify-${payload.id}`
    const allowed = new Set(ALWAYS_ALLOWED_ACTIONS)
    const actions = Array.isArray(payload.actions) ? payload.actions : []
    for (const action of actions) {
      if (isValidActionId(action?.id)) allowed.add(action.id)
    }
    const rawMenu = Array.isArray(payload.menuActions) ? payload.menuActions : []
    const menuActions = []
    for (const item of rawMenu) {
      if (isValidActionId(item?.id) && typeof item?.label === 'string' && cleanText(item.label) !== '') {
        allowed.add(item.id)
        menuActions.push({
          id: item.id,
          label: cleanText(item.label),
          ...(typeof item.group === 'string' && item.group !== '' ? { group: item.group } : {}),
        })
      }
    }
    if (payload.input !== undefined && payload.input !== null) {
      allowed.add('submit')
      allowed.add('reply')
    }
    const rendererPref = this.config.popupRenderer ?? 'auto'
    const firstSurface = rendererPref === 'wpf' || (rendererPref === 'auto' && !this.winuiAvailable()) ? 'wpf' : 'winui3'
    const slotIndex = this.allocateSlot(payload.id)
    const receipt = {
      id: payload.id,
      tag,
      nonce,
      path: join(this.inboxDir, `popup-${nonce}.jsonl`),
      allowed,
      ack: payload.kind === 'approval' || payload.kind === 'auto-review-approval',
      child: undefined,
      surface: firstSurface,
    }
    this.receipts.set(payload.id, receipt)
    const timeoutMs = typeof payload.timeoutMs === 'number' && Number.isFinite(payload.timeoutMs)
      ? Math.min(600_000, Math.max(3_000, Math.round(payload.timeoutMs)))
      : this.config.popupTimeoutMs ?? 300_000
    const compactMaxLines = typeof payload.compactMaxLines === 'number' && Number.isFinite(payload.compactMaxLines)
      ? Math.min(10, Math.max(1, Math.round(payload.compactMaxLines)))
      : (this.config.compactMaxLines ?? 3)
    const wire = {
      schema: 2,
      ...(firstSurface === 'winui3' ? { resultChannel: 'stdio' } : {}),
      ...(receipt.ack ? { ack: true } : {}),
      id: payload.id,
      tag,
      nonce,
      kind: typeof payload.kind === 'string' ? payload.kind : 'notice',
      title: payload.title,
      body: payload.body,
      ...(typeof payload.sessionTitle === 'string' && payload.sessionTitle !== '' ? { sessionTitle: payload.sessionTitle } : {}),
      ...(typeof payload.detail === 'string' && payload.detail !== '' ? { detail: payload.detail } : {}),
      ...(typeof payload.toolName === 'string' && payload.toolName !== '' ? { toolName: payload.toolName } : {}),
      compactMaxLines,
      slotIndex,
      actions,
      ...(menuActions.length > 0 ? { menuActions } : {}),
      ...(payload.input === undefined || payload.input === null ? {} : {
        input: { placeholder: payload.input.placeholder, button: payload.input.button },
      }),
      timeoutMs,
    }
    const encoded = Buffer.from(JSON.stringify(wire), 'utf8').toString('base64')
    return new Promise((resolve) => {
      const launch = (surface, allowFallback) => {
        receipt.surface = surface
        let child
        try {
          if (surface === 'winui3') {
            child = this.spawnImpl(this.winuiExe, ['--payload-base64', encoded, '--spool-path', receipt.path], {
              windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: dirname(this.winuiExe),
            })
          } else {
            child = this.spawnImpl(this.powershellPath, [
              '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
              '-File', this.popupScript, '-PayloadBase64', encoded, '-SpoolPath', receipt.path,
            ], { windowsHide: true, stdio: 'ignore' })
          }
        } catch (error) {
          if (surface === 'winui3' && allowFallback && this.wpfAvailable()) {
            this.log(`WinUI 3 card could not start (${errorSummary(error)}); trying WPF fallback`)
            launch('wpf', false)
            return
          }
          this.removeReceipt(receipt)
          this.log(`popup spawn failed (${surface}): ${errorSummary(error)}`)
          resolve(false)
          return
        }
        receipt.child = child
        if (surface === 'winui3') this.attachPipes(receipt, child)
        let started = false
        child.once('spawn', () => {
          started = true
          if (this.receipts.get(payload.id) !== receipt) {
            try { child.kill() } catch { /* already exited */ }
            resolve(false)
            return
          }
          // A hung native process must not monopolize an approval forever.
          // Leave time for hover/animations before returning to the full UI.
          if (receipt.ack) {
            receipt.watchdog = setTimeout(() => {
              if (this.receipts.get(receipt.id) !== receipt) return
              this.poll()
              if (this.receipts.get(receipt.id) !== receipt) return
              this.log('popup approval timed out; handing off to DSH')
              this.returnToDsh(receipt, true)
            }, timeoutMs + 30_000)
            receipt.watchdog.unref?.()
          }
          this.startPolling()
          resolve(true)
        })
        child.once('error', (error) => {
          if (!started && surface === 'winui3' && allowFallback && this.wpfAvailable() && this.receipts.get(payload.id) === receipt) {
            this.log(`WinUI 3 card process error (${errorSummary(error)}); trying WPF fallback`)
            launch('wpf', false)
            return
          }
          this.log(`popup process error (${surface}): ${errorSummary(error)}`)
          if (started) {
            // A process error can be emitted without a subsequent exit. Drain
            // a flushed click first, then return any live request to DSH.
            this.onChildExit(receipt, null, 'error')
            return
          }
          if (this.receipts.get(payload.id) === receipt) this.removeReceipt(receipt)
          resolve(false)
        })
        child.once('exit', (code, signal) => {
          if (receipt.child === child) this.onChildExit(receipt, code, signal)
        })
      }
      launch(firstSurface, rendererPref === 'auto')
    })
  }

  returnToDsh(receipt, kill) {
    this.removeReceipt(receipt, { kill })
    this.deliver({
      schema: 2,
      type: 'popup-action',
      id: receipt.id,
      tag: receipt.tag,
      nonce: receipt.nonce,
      action: 'dismiss',
      input: null,
      synthetic: true,
    })
  }

  onChildExit(receipt, code, signal) {
    receipt.exited = true
    this.clearAcknowledgement(receipt)
    if (this.receipts.get(receipt.id) !== receipt) {
      // A failed stdout flush may have also triggered a late file fallback.
      if (receipt.resultChannel === 'stdio') this.unlinkInbox(receipt)
      return
    }
    this.poll()
    if (this.receipts.get(receipt.id) !== receipt) return
    // Give NTFS/AV a brief grace window if the popup flushed its spool right at exit.
    const finalizeExit = () => {
      if (this.disposed || this.receipts.get(receipt.id) !== receipt) return
      this.poll()
      if (this.receipts.get(receipt.id) !== receipt) return
      this.log(`popup exited without an action (code=${String(code)} signal=${String(signal)}); returning request to DSH`)
      this.returnToDsh(receipt, false)
    }
    const grace = setTimeout(finalizeExit, receipt.child?.stdout ? 300 : 60)
    grace.unref?.()
  }

  async dismissInteractive(tag) {
    if (typeof tag !== 'string' || tag === '') return
    for (const receipt of [...this.receipts.values()]) {
      if (receipt.tag === tag) this.removeReceipt(receipt, { kill: true })
    }
  }

  onActivation(listener) {
    this.listeners.add(listener)
    this.startPolling()
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.stopPolling()
    }
  }

  stopPolling() {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  startPolling() {
    if (!this.receipts.size || !this.listeners.size) return
    if (this.disposed || this.timer !== undefined || this.initError !== '') return
    this.timer = setInterval(() => this.poll(), this.pollMs)
    this.timer.unref?.()
  }

  validate(receipt, event) {
    if (receipt === undefined || event === null || typeof event !== 'object') return false
    if (event.schema !== 2 || event.type !== 'popup-action') return false
    if (event.id !== receipt.id || event.tag !== receipt.tag || typeof event.nonce !== 'string' || !safeEqual(event.nonce, receipt.nonce)) return false
    if (typeof event.action !== 'string' || !receipt.allowed.has(event.action)) return false
    if (event.action === 'submit' || event.action === 'reply') {
      const input = event.input
      if (typeof input !== 'string' || input.includes('\u0000')) return false
      const trimmed = input.trim()
      if (trimmed === '' || Array.from(trimmed).length > 4000) return false
    }
    return true
  }

  clearAcknowledgement(receipt) {
    if (!this.acknowledgements.delete(receipt)) return
    clearTimeout(receipt.ackTimer)
    if (receipt.ackWritten && receipt.resultChannel === 'file') this.unlinkInbox({ path: receipt.path + '.ack' })
  }

  // A click is just a proposal. Only the coordinator observing the matching
  // DSH approval/decided event can send the final status to this WinUI card.
  acknowledgementFor(receipt, action) {
    if (!receipt.ack || receipt.exited || receipt.surface !== 'winui3') return
    if (action !== 'allow' && action !== 'reject') return
    this.acknowledgements.add(receipt)
    receipt.ackTimer = setTimeout(() => this.clearAcknowledgement(receipt), 5000)
    receipt.ackTimer.unref?.()
    return status => {
      if (!this.acknowledgements.has(receipt) || receipt.ackWritten) return
      if (status !== 'accepted' && status !== 'stale') return
      try {
        const line = JSON.stringify({ nonce: receipt.nonce, action, status }) + '\n'
        if (receipt.resultChannel === 'stdio') {
          const input = receipt.child.stdin
          if (!input?.writable || input.destroyed || input.writableEnded) {
            this.log('popup closed before acknowledgement')
            return
          }
          input.end(line, 'utf8')
        } else {
          writeFileSync(receipt.path + '.ack', line, { flag: 'wx' })
        }
        receipt.ackWritten = true
        this.log(`popup acknowledgement action=${action} status=${status} channel=${receipt.resultChannel}`)
      } catch (error) {
        this.log(`popup acknowledgement failed: ${errorSummary(error)}`)
      }
    }
  }

  consumeLine(receipt, line, channel) {
    if (this.disposed || this.receipts.get(receipt.id) !== receipt || line.trim() === '') return false
    let event
    try { event = JSON.parse(line.trim()) } catch {
      this.log('ignoring malformed popup result line')
      return false
    }
    if (!this.validate(receipt, event)) {
      this.log('ignoring uncorrelated, replayed, or invalid popup result')
      return false
    }
    receipt.resultChannel = channel
    this.removeReceipt(receipt)
    this.log(`popup result action=${event.action} channel=${channel}`)
    this.deliver(event, this.acknowledgementFor(receipt, event.action))
    return true
  }

  poll() {
    if (this.disposed || this.initError) return
    for (const receipt of [...this.receipts.values()]) {
      if (this.receipts.get(receipt.id) !== receipt) continue
      // A pipe-only card normally has no file. Avoid allocating an ENOENT
      // exception on every compatibility poll for every visible card.
      if (!existsSync(receipt.path)) continue
      let text
      try {
        text = readFileSync(receipt.path, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        const reason = errorSummary(error)
        if (reason !== this.readWarning) {
          this.readWarning = reason
          this.log(`popup inbox read failed: ${reason}`)
        }
        continue
      }
      if (this.readWarning !== '') {
        this.readWarning = ''
        this.log('popup inbox read recovered')
      }
      const lastNewline = text.lastIndexOf('\n')
      if (lastNewline < 0) continue
      for (const line of text.slice(0, lastNewline).split(/\r?\n/u)) {
        if (this.consumeLine(receipt, line, 'file')) break
      }
    }
  }

  deliver(event, acknowledge) {
    for (const listener of [...this.listeners]) {
      try { listener(event, acknowledge) } catch (error) { this.log(`popup result listener failed: ${errorSummary(error)}`) }
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.listeners.clear()
    for (const receipt of [...this.receipts.values()]) this.removeReceipt(receipt, { kill: true })
    for (const receipt of this.acknowledgements) this.clearAcknowledgement(receipt)
    this.receipts.clear()
    this.activeSlots.clear()
    this.stopPolling()
  }
}
