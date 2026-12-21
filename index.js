/**
 * Host plugin: subscribe to DSH's durable session feed and interaction
 * waterfalls, manage live user preferences & auto-approval rules, and deliver
 * native WinUI 3 acrylic notifications when DSH is out of focus.
 */

import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  NotificationCenter,
  errorSummary,
  normalizeConfig,
  parseAutoReviewApproval,
} from './lib/core.js'
import { PreferencesStore } from './lib/preferences.js'
import { PopupBridge } from './lib/popup-bridge.js'
import { InteractiveCoordinator } from './lib/interactive.js'
import { AlertCenter } from './lib/alerts.js'
import { NavigationQueue } from './lib/navigation.js'

export const name = 'desktop-notify'
export const inject = ['agents']

const TOAST_SCRIPT = fileURLToPath(new URL('./toast.ps1', import.meta.url))
const POWERSHELL = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
const MAX_BODY_BYTES = 64 * 1024

function writeJson(response, statusCode, payload, isHead = false) {
  const body = JSON.stringify(payload)
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  })
  response.end(isHead ? undefined : body)
}

function readJsonBody(request) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = []
    let bytes = 0
    let done = false
    request.on('data', (chunk) => {
      if (done) return
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        done = true
        rejectBody(new Error('request body too large'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (done) return
      done = true
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolveBody({})
        return
      }
      try {
        const parsed = JSON.parse(text)
        resolveBody(parsed !== null && typeof parsed === 'object' ? parsed : {})
      } catch (error) {
        rejectBody(error)
      }
    })
    request.on('error', (error) => {
      if (done) return
      done = true
      rejectBody(error)
    })
  })
}

/** Deliver a toast through Windows PowerShell and the OS notification platform. */
export function createWindowsToastTransport({ appId, log = () => {}, spawnImpl = spawn }) {
  const children = new Set()
  let disposed = false
  return {
    show(toast) {
      if (disposed) return Promise.resolve(false)
      const isPureCompleted = toast.kind === 'completed'
        && typeof toast.sessionTitle === 'string' && toast.sessionTitle !== ''
      const fallbackTitle = isPureCompleted ? toast.sessionTitle : toast.title
      const fallbackBody = isPureCompleted
        ? (typeof toast.detail === 'string' && toast.detail !== '' ? toast.detail : toast.title)
        : toast.body
      const payload = Buffer.from(JSON.stringify({
        appId,
        title: fallbackTitle,
        body: fallbackBody,
        duration: toast.duration === 'long' ? 'long' : 'short',
      }), 'utf8').toString('base64')
      return new Promise((resolveShow) => {
        let settled = false
        const finish = (ok, detail) => {
          if (settled) return
          settled = true
          children.delete(child)
          if (!ok) log(`toast transport failed (${toast.kind}): ${detail}`)
          resolveShow(ok)
        }
        let child
        try {
          child = spawnImpl(POWERSHELL, [
            '-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
            '-ExecutionPolicy', 'Bypass', '-File', TOAST_SCRIPT, '-PayloadBase64', payload,
          ], { windowsHide: true, stdio: 'ignore' })
        } catch (error) {
          resolveShow(false)
          log(`toast transport could not start: ${errorSummary(error)}`)
          return
        }
        children.add(child)
        child.once('error', error => finish(false, errorSummary(error) || 'spawn error'))
        child.once('exit', (code, signal) => finish(code === 0, code === 0 ? '' : `exit=${String(code)} signal=${String(signal)}`))
      })
    },
    dispose() {
      disposed = true
      for (const child of children) {
        try { child.kill() } catch { /* already gone */ }
      }
      children.clear()
    },
  }
}

export function apply(ctx, rawConfig) {
  const baseConfig = normalizeConfig(rawConfig)
  if (!baseConfig.enabled || process.platform !== 'win32') return
  let prefs
  const log = (message) => {
    const cfg = prefs?.get() ?? baseConfig
    if (!cfg.debug && cfg.logFile === '') return
    const line = `[dsh-desktop-notify-st] ${message}\n`
    if (cfg.debug) {
      try { console.warn(`[dsh-desktop-notify-st] ${message}`) } catch { /* logging must never break notifications */ }
    }
    if (cfg.logFile !== '') {
      try { appendFileSync(cfg.logFile, line, 'utf8') } catch { /* diagnostic logging is best-effort */ }
    }
  }
  prefs = new PreferencesStore({ baseConfig, log })
  const getConfig = () => prefs.get()
  const nativeTransport = createWindowsToastTransport({ appId: baseConfig.appId, log })
  const bridge = baseConfig.interactiveBackend === 'off'
    ? { available: () => false, onActivation: () => () => {}, isDshForeground: async () => true, reportClientFocus: () => {}, dispose() {} }
    : new PopupBridge({ config: baseConfig, getConfig, log })
  const navigation = new NavigationQueue()
  const agents = ctx.agents
  let permissionPresetsService = null
  ctx.inject(['permissionPresets'], (child) => {
    permissionPresetsService = child.permissionPresets
    child.effect(() => () => { permissionPresetsService = null }, 'desktop-notify permission presets ref')
  })

  let llmModule
  const loadLlm = () => {
    if (llmModule === undefined) {
      const install = process.env.DSH_INSTALL_DIR
      if (typeof install !== 'string' || install === '') return Promise.reject(new Error('DSH_INSTALL_DIR is unavailable'))
      const modulePath = resolve(dirname(install), '../dsh-llm/lib/index.js')
      llmModule = import(pathToFileURL(modulePath).href)
    }
    return llmModule
  }

  const openSettingsInDsh = () => {
    const seq = navigation.requestSettings()
    log(`settings navigation queued seq=${seq}`)
  }

  const alerts = new AlertCenter({
    bridge,
    log,
    getConfig,
    navigate: (sessionId) => {
      const seq = navigation.request(sessionId)
      log(`navigation queued session=${sessionId} seq=${seq}`)
    },
    focus: () => bridge.focusDsh?.(),
    canReply: (sessionId) => agents?.get(sessionId) !== undefined,
    reply: async (sessionId, text) => {
      const agent = agents?.get(sessionId)
      if (agent === undefined) throw new Error('target conversation is no longer live')
      const { createUserMessage } = await loadLlm()
      const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
      agent.followup(message)
      log(`quick reply queued session=${sessionId} chars=${Array.from(text).length}`)
    },
    onMuteSession: (sessionId) => {
      prefs.muteSession(sessionId)
      log(`session muted from notification session=${sessionId}`)
    },
    onOpenSettings: openSettingsInDsh,
  })

  const transport = {
    async show(toast) {
      const cfg = getConfig()
      if (!cfg.enabled) return true
      if (toast?.force !== true && prefs.isSessionMuted(toast?.sessionId)) {
        log(`suppressed muted session=${String(toast.sessionId)}`)
        return true
      }
      if (cfg.onlyWhenUnfocused === true && toast?.force !== true && toast?.kind !== 'ready') {
        let foreground = true
        try { foreground = await bridge.isDshForeground() } catch { foreground = true }
        if (foreground) {
          log(`suppressed notification (${String(toast?.kind)}) while DSH is foreground`)
          return true
        }
      }
      if (alerts.handles(toast)) {
        let shown = false
        try { shown = await alerts.show(toast) } catch (error) { log(`clickable alert failed: ${errorSummary(error)}`) }
        if (shown) return true
      }
      return nativeTransport.show(toast)
    },
    dispose() {
      alerts.dispose()
      nativeTransport.dispose()
    },
  }

  const center = new NotificationCenter({
    config: baseConfig,
    getConfig,
    shouldSuppress: (toast) => !getConfig().enabled || prefs.isSessionMuted(toast?.sessionId),
    transport,
    log,
  })

  const interactive = new InteractiveCoordinator({
    config: baseConfig,
    getConfig,
    helper: bridge,
    transport,
    log,
    navigate: (sessionId) => {
      const seq = navigation.request(sessionId)
      log(`navigation queued session=${sessionId} seq=${seq}`)
    },
    onAllowSessionTool: (sessionId, toolName) => {
      prefs.addSessionAutoApprove(sessionId, toolName)
      log(`session auto-approve added session=${sessionId} tool=${toolName}`)
    },
    onAllowAlwaysTool: (toolName, allowAutoReview) => {
      prefs.addGlobalAutoApprove(toolName, { allowAutoReview: allowAutoReview === true })
      log(`global auto-approve added tool=${toolName} autoReview=${String(allowAutoReview === true)}`)
    },
    onSetPreset: (sessionId, preset) => {
      const agent = agents?.get(sessionId)
      if (agent?.session === undefined || typeof permissionPresetsService?.set !== 'function') return false
      try {
        permissionPresetsService.set(agent.session, preset)
        return true
      } catch (error) {
        log(`set preset failed: ${errorSummary(error)}`)
        return false
      }
    },
    onOpenSettings: openSettingsInDsh,
  })

  ctx.effect(() => () => {
    interactive.dispose()
    transport.dispose()
    navigation.dispose()
    center.dispose()
    bridge.dispose()
  }, 'desktop-notify lifecycle')

  ctx.inject(['webServer'], (web) => {
    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: '/dsh-desktop-notify/nav',
      auth: 'required',
      handler(request, response) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' })
          response.end()
          return
        }
        let ack = 0
        let epoch = null
        try {
          const url = new URL(request.url ?? '/', 'http://dsh.invalid')
          epoch = url.searchParams.get('epoch')
          ack = Number(url.searchParams.get('seq') ?? '0')
          if (!Number.isSafeInteger(ack) || ack < 0) ack = 0
        } catch { ack = 0 }
        const hadPending = navigation.pending !== null
        const reply = navigation.poll(request.method === 'GET' ? ack : 0, epoch)
        if (reply.sessionId !== null || reply.action !== undefined) {
          log(`navigation delivering session=${String(reply.sessionId)} action=${String(reply.action ?? 'open-session')} seq=${reply.seq}`)
        } else if (hadPending && navigation.pending === null) {
          log(`navigation acknowledged seq=${reply.seq}`)
        }
        writeJson(response, 200, reply, request.method === 'HEAD')
      },
    }), 'desktop-notify navigation mailbox')

    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: '/dsh-desktop-notify/focus',
      auth: 'required',
      async handler(request, response) {
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        try {
          const body = await readJsonBody(request)
          const focused = body?.focused === true
          const previous = bridge.reportClientFocus?.(focused)
          // Only a real background→foreground transition dismisses idle info
          // cards. Heartbeats while already focused must not eat a fresh alert
          // (notably the preview opened from Settings and opt-in foreground alerts).
          if (focused && previous === false) alerts.dismissAll()
          writeJson(response, 200, { ok: true, focused })
        } catch (error) {
          writeJson(response, 400, { ok: false, error: errorSummary(error) || 'invalid body' })
        }
      },
    }), 'desktop-notify focus reporter')

    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: '/dsh-desktop-notify/prefs',
      auth: 'required',
      async handler(request, response) {
        if (request.method === 'GET' || request.method === 'HEAD') {
          writeJson(response, 200, prefs.snapshot(), request.method === 'HEAD')
          return
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'GET, HEAD, POST' })
          response.end()
          return
        }
        try {
          const body = await readJsonBody(request)
          const action = typeof body?.action === 'string' ? body.action : ''
          if (action === 'addAutoApproveTool') {
            const tool = typeof body.toolName === 'string' ? body.toolName.trim() : ''
            if (tool === '*' || tool === '') {
              writeJson(response, 400, { ok: false, error: '请输入具体工具名称（不支持通配符 *）' })
              return
            }
            writeJson(response, 200, { ok: true, snapshot: prefs.addGlobalAutoApprove(tool) })
            return
          }
          if (action === 'removeAutoApproveTool') {
            writeJson(response, 200, { ok: true, snapshot: prefs.removeGlobalAutoApprove(body.toolName) })
            return
          }
          if (action === 'clearSessionAutoApprove') {
            writeJson(response, 200, { ok: true, snapshot: prefs.clearSessionAutoApprove(body.sessionId) })
            return
          }
          if (action === 'unmuteSession') {
            writeJson(response, 200, { ok: true, snapshot: prefs.unmuteSession(body.sessionId) })
            return
          }
          if (action === 'previewInteraction') {
            const message = await alerts.preview(body.kind)
            writeJson(response, 200, { message })
            return
          }
          if (action === 'testNotification') {
            const shown = await transport.show({
              kind: 'test',
              force: true,
              sessionId: '__test__',
              title: '任务已完成',
              sessionTitle: '完成提醒预览',
              detail: '这是一条测试通知。点击正文返回 DSH。',
              body: '完成提醒预览\n这是一条测试通知。点击正文返回 DSH。',
              duration: 'short',
            })
            writeJson(response, 200, { ok: Boolean(shown), snapshot: prefs.snapshot() })
            return
          }
          const snapshot = prefs.patch(body?.patch ?? body)
          writeJson(response, 200, { ok: true, snapshot })
        } catch (error) {
          writeJson(response, 400, { ok: false, error: errorSummary(error) || 'invalid request' })
        }
      },
    }), 'desktop-notify preferences')

    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: '/dsh-desktop-notify/ping',
      auth: 'anonymous',
      handler(_request, response) {
        log('renderer companion ping')
        writeJson(response, 200, { ok: true, service: 'dsh-desktop-notify' })
      },
    }), 'desktop-notify companion ping')

    log('desktop-notify web routes registered')
  })

  ctx.on('session/event', (session, event) => {
    if (getConfig().debug && event !== null && typeof event === 'object') log(`session/event ${String(event.type)}`)
    if (event?.type === 'approval/asked' || event?.type === 'approval/decided' || event?.type === 'turn/end') {
      try { interactive.observeApproval(session, event) } catch (error) { log(`approval receipt failed: ${errorSummary(error)}`) }
    }
    try { center.onSessionEvent(session, event) } catch (error) { log(`session/event handler failed: ${errorSummary(error)}`) }
  })
  ctx.on('agent/error', (payload) => {
    if (getConfig().debug) log(`agent/error turn=${String(payload?.turn)}`)
    try { center.onAgentError(payload?.agent, payload) } catch (error) { log(`agent/error handler failed: ${errorSummary(error)}`) }
  })
  ctx.on('agent/status', (payload) => {
    if (getConfig().debug) log(`agent/status ${String(payload?.status)} id=${String(payload?.agent?.id)}`)
    try { center.onAgentStatus(payload?.agent, payload) } catch (error) { log(`agent/status handler failed: ${errorSummary(error)}`) }
  })
  ctx.on('api-session/error', (sessionId, message) => {
    if (getConfig().debug) log(`api-session/error session=${String(sessionId)}`)
    try { center.onAgentErrorOutsideTurn(sessionId, message) } catch (error) { log(`api-session/error handler failed: ${errorSummary(error)}`) }
  })

  ctx.on('approval/request', async (req, next) => {
    const cfg = getConfig()
    if (cfg.debug) log(`approval/request tool=${String(req?.toolName)}`)
    const sessionId = typeof req?.agent?.id === 'string'
      ? req.agent.id
      : (typeof req?.agent?.session?.id === 'string' ? req.agent.session.id : '')
    const isAutoReview = parseAutoReviewApproval(req?.reason) !== null
    if (req?.signal?.aborted !== true && prefs.shouldAutoApprove({ sessionId, toolName: req?.toolName, isAutoReview })) {
      log(`auto-approved tool=${String(req?.toolName)} session=${sessionId} autoReview=${String(isAutoReview)}`)
      return 'allowed-once'
    }
    if (!cfg.enabled || prefs.isSessionMuted(sessionId)) return next()
    let claimed = null
    try {
      claimed = await interactive.tryApproval(req, () => next(), center)
    } catch (error) {
      log(`approval notification path ended with rejection: ${errorSummary(error)}`)
      throw error
    }
    if (claimed !== null && claimed !== undefined) return claimed
    if (cfg.onlyWhenUnfocused === true || interactive.helperReady()) {
      let foreground = true
      try { foreground = await bridge.isDshForeground() } catch { foreground = true }
      if (foreground) return next()
    }
    try {
      return await center.observePassiveApproval(req, () => next())
    } catch (error) {
      log(`approval pass-through failed: ${errorSummary(error)}`)
      throw error
    }
  }, { prepend: true })

  ctx.on('user-questions/request', async (request, next) => {
    const cfg = getConfig()
    if (cfg.debug) log(`user-questions/request questions=${String(request?.questions?.length)}`)
    const sessionId = typeof request?.agent?.id === 'string'
      ? request.agent.id
      : (typeof request?.agent?.session?.id === 'string' ? request.agent.session.id : '')
    if (!cfg.enabled || prefs.isSessionMuted(sessionId)) return next()
    const claimed = await interactive.tryQuestion(request, () => next(), center)
    if (claimed !== null && claimed !== undefined) return claimed
    if ((cfg.onlyWhenUnfocused === true || interactive.helperReady()) && request?.signal?.aborted !== true) {
      let foreground = true
      try { foreground = await bridge.isDshForeground() } catch { foreground = true }
      if (foreground) return next()
    }
    let ticket = null
    try { ticket = center.onQuestionRequest(request) } catch (error) { log(`question observer failed: ${errorSummary(error)}`) }
    try {
      return await next()
    } finally {
      try { center.cancelQuestion(ticket) } catch (error) { log(`question cleanup failed: ${errorSummary(error)}`) }
    }
  }, { prepend: true })

  log(`host plugin active (interactive=${String(baseConfig.interactive)} backend=${baseConfig.interactiveBackend} renderer=${baseConfig.popupRenderer})`)
  center.announceReady()
}
