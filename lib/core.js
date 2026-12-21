/**
 * Pure notification policy for @local/dsh-desktop-notify-st.
 *
 * This module has no Electron, Cordis, or Windows dependencies so the wording,
 * classification, truncation, and deduplication rules can be unit-tested on
 * any platform. index.js owns the live subscriptions and process transport.
 */

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  appId: 'electron.app.DeepSeek Harness',
  onlyWhenUnfocused: true,
  focusOnAction: false,
  completion: true,
  errors: true,
  approvals: true,
  autoReview: true,
  questions: true,
  interactive: true,
  interactiveBackend: 'popup',
  popupRenderer: 'auto',
  includeSubagents: false,
  replyPreview: true,
  inputForCompleted: false,
  inputForErrors: false,
  inputForQuestions: true,
  compactMaxLines: 3,
  infoTimeoutMs: 10000,
  popupTimeoutMs: 300000,
  approvalGraceMs: 350,
  questionGraceMs: 250,
  idleGraceMs: 500,
  duplicateWindowMs: 3000,
  maxTitleChars: 40,
  maxDetailChars: 420,
  autoApproveTools: Object.freeze([]),
  autoReviewAutoApproveTools: Object.freeze([]),
  autoApproveAutoReview: false,
  mutedSessions: Object.freeze([]),
  prefsFile: '',
  debug: false,
  announceOnLoad: false,
  logFile: '',
  popupSpoolPath: '',
})

const BOOLEAN_KEYS = [
  'enabled', 'onlyWhenUnfocused', 'focusOnAction',
  'completion', 'errors', 'approvals', 'autoReview', 'questions',
  'interactive', 'includeSubagents', 'replyPreview',
  'inputForCompleted', 'inputForErrors', 'inputForQuestions',
  'autoApproveAutoReview', 'debug', 'announceOnLoad',
]
const DELAY_KEYS = ['approvalGraceMs', 'questionGraceMs', 'idleGraceMs', 'duplicateWindowMs']

function sanitizeStringArray(value, maxItems, maxItemChars = 128) {
  if (!Array.isArray(value)) return null
  const seen = new Set()
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const cleaned = cleanText(item)
    if (cleaned === '' || Array.from(cleaned).length > maxItemChars) continue
    if (seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
    if (out.length >= maxItems) break
  }
  return out
}

/** Validate the small user-editable row config without requiring schemastery. */
export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const config = {
    ...DEFAULT_CONFIG,
    autoApproveTools: [...DEFAULT_CONFIG.autoApproveTools],
    autoReviewAutoApproveTools: [...DEFAULT_CONFIG.autoReviewAutoApproveTools],
    mutedSessions: [...DEFAULT_CONFIG.mutedSessions],
  }
  for (const key of BOOLEAN_KEYS) {
    if (typeof input[key] === 'boolean') config[key] = input[key]
  }
  for (const key of DELAY_KEYS) {
    if (typeof input[key] === 'number' && Number.isFinite(input[key]) && input[key] >= 0) {
      config[key] = Math.min(10_000, Math.round(input[key]))
    }
  }
  if (typeof input.appId === 'string' && input.appId.trim() !== '') config.appId = input.appId.trim()
  if (typeof input.logFile === 'string') config.logFile = input.logFile.trim()
  if (typeof input.popupSpoolPath === 'string') config.popupSpoolPath = input.popupSpoolPath.trim()
  if (typeof input.prefsFile === 'string') config.prefsFile = input.prefsFile.trim()
  if (input.interactiveBackend === 'popup' || input.interactiveBackend === 'off') {
    config.interactiveBackend = input.interactiveBackend
  }
  if (input.popupRenderer === 'auto' || input.popupRenderer === 'winui3' || input.popupRenderer === 'wpf') {
    config.popupRenderer = input.popupRenderer
  }
  if (typeof input.popupTimeoutMs === 'number' && Number.isFinite(input.popupTimeoutMs)) {
    config.popupTimeoutMs = Math.min(600_000, Math.max(3_000, Math.round(input.popupTimeoutMs)))
  }
  if (typeof input.infoTimeoutMs === 'number' && Number.isFinite(input.infoTimeoutMs)) {
    config.infoTimeoutMs = Math.min(600_000, Math.max(3_000, Math.round(input.infoTimeoutMs)))
  }
  if (typeof input.compactMaxLines === 'number' && Number.isFinite(input.compactMaxLines)) {
    config.compactMaxLines = Math.min(10, Math.max(1, Math.round(input.compactMaxLines)))
  }
  for (const [key, min, max] of [['maxTitleChars', 8, 120], ['maxDetailChars', 30, 1200]]) {
    if (typeof input[key] === 'number' && Number.isFinite(input[key])) {
      config[key] = Math.min(max, Math.max(min, Math.round(input[key])))
    }
  }
  const tools = sanitizeStringArray(input.autoApproveTools, 100, 128)
  if (tools !== null) config.autoApproveTools = tools
  const autoReviewTools = sanitizeStringArray(input.autoReviewAutoApproveTools, 100, 128)
  if (autoReviewTools !== null) config.autoReviewAutoApproveTools = autoReviewTools
  const muted = sanitizeStringArray(input.mutedSessions, 200, 128)
  if (muted !== null) config.mutedSessions = muted
  return config
}

/** Collapse control characters and whitespace for safe single-line display. */
export function cleanText(value) {
  if (value === null || value === undefined) return ''
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, ' ').replace(/\s+/gu, ' ').trim()
}

/** Truncate by Unicode code point rather than splitting a surrogate pair. */
export function truncate(value, maxChars) {
  const text = cleanText(value)
  const chars = Array.from(text)
  if (chars.length <= maxChars) return text
  return chars.slice(0, Math.max(1, maxChars - 1)).join('') + '…'
}

/** Extract only visible assistant text; reasoning and tool payloads stay private. */
export function assistantText(message) {
  const blocks = Array.isArray(message?.content) ? message.content : []
  return blocks
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join(' ')
    .replace(/```(?:[^\n`]*)\n?/gu, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/[*_`~>#{}\[\]]/gu, ' ')
}

/** Turn an unknown host error into one short, non-stack user-facing line. */
export function errorSummary(error) {
  if (error === null || error === undefined) return ''
  if (typeof error === 'string') return truncate(error, 240)
  if (typeof error !== 'object') return truncate(String(error), 240)
  const candidates = [
    error.failure?.message,
    error.message,
    error.error?.message,
    error.detail,
    error.reason,
    error.code,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && cleanText(candidate) !== '') return truncate(candidate, 240)
  }
  return ''
}

/** A stable, readable fallback when no session/title event is known yet. */
export function fallbackSessionTitle(session) {
  const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
  const cleaned = cwd.replace(/[\\/]+$/u, '')
  const segment = cleaned.split(/[\\/]/u).filter(Boolean).pop()
  if (segment !== undefined && segment !== '') return segment
  return 'DSH 会话'
}

/** Read the latest durable title from a session snapshot, if one exists. */
export function titleFromEvents(events) {
  if (!Array.isArray(events)) return ''
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type === 'session/title' && typeof event.data?.title === 'string') {
      return cleanText(event.data.title)
    }
  }
  return ''
}

const AUTO_REVIEW_APPROVAL = /^Auto review denied tool\s+["']?([^"':]+)["']?(?::\s*([\s\S]*))?$/iu

/** Recognize the audited reason produced by experimental-auto-review's askUser(). */
export function parseAutoReviewApproval(reason) {
  const match = AUTO_REVIEW_APPROVAL.exec(cleanText(reason))
  if (match === null) return null
  return { toolName: cleanText(match[1]), reviewerReason: cleanText(match[2] ?? '') }
}

function toast(kind, title, sessionTitle, detail, duration = 'short', sessionId = '') {
  return {
    kind,
    title,
    sessionTitle,
    detail,
    body: `${sessionTitle}\n${detail}`,
    duration,
    ...(sessionId !== '' ? { sessionId } : {}),
  }
}

/** Task finished normally and its agent has settled to idle. */
export function completedToast({ sessionTitle, preview = '', maxDetailChars = 420, replyPreview = true, sessionId = '' }) {
  const title = truncate(sessionTitle || 'DSH 会话', 64)
  let detail = replyPreview ? cleanText(preview) : ''
  if (detail === '') detail = '已完成，点击查看'
  return { ...toast('completed', '任务已完成', title, truncate(detail, maxDetailChars), 'short', sessionId), sessionId }
}

const CONNECTION_ERROR_RE = /econnreset|etimedout|enotfound|econnrefused|eai_again|und_err_|fetch failed|network|socket|stream|disconnect|reconnect|gateway timeout|bad gateway|service unavailable|\b(429|502|503|504)\b|连接中断|连接断开|网络|重连|超时/iu

/** Detect network, stream, or upstream connection interruptions suitable for reconnect UI. */
export function isConnectionError(error) {
  const summary = errorSummary(error)
  return summary !== '' && CONNECTION_ERROR_RE.test(summary)
}

/** A turn or agent failed. */
export function errorToast({ sessionTitle, error, maxDetailChars = 420, sessionId = '' }) {
  const title = truncate(sessionTitle || 'DSH 会话', 64)
  const detail = errorSummary(error) || '执行出错，点击查看详情'
  return { ...toast('error', '任务出错', title, truncate(detail, maxDetailChars), 'long', sessionId), sessionId }
}

/** Network or stream connection was interrupted and can be reconnected. */
export function reconnectToast({ sessionTitle, error, maxDetailChars = 420, sessionId = '' }) {
  const title = truncate(sessionTitle || 'DSH 会话', 64)
  const detail = errorSummary(error) || '连接已断开，点击可重连并继续'
  return { ...toast('reconnect', '连接中断', title, truncate(detail, maxDetailChars), 'long', sessionId), sessionId }
}

/** A turn stopped without success for a reason other than error. */
export function stoppedToast({ sessionTitle, reasonKind, maxDetailChars = 420, sessionId = '' }) {
  const title = truncate(sessionTitle || 'DSH 会话', 64)
  const detail = reasonKind === 'max-tokens'
    ? '输出达到上限，点击继续'
    : '任务已中断，点击查看'
  return { ...toast('stopped', reasonKind === 'max-tokens' ? '任务达到输出上限' : '任务被阻止', title, truncate(detail, maxDetailChars), 'long', sessionId), sessionId }
}

/**
 * A pending approval. Auto-review denials are classified from the durable
 * approval/asked reason and get their own copy instead of a generic approval.
 */
export function approvalToast({ sessionTitle, toolName = '', reason = '', maxDetailChars = 420, sessionId = '' }) {
  const title = truncate(sessionTitle || 'DSH 会话', 64)
  const tool = cleanText(toolName)
  const review = parseAutoReviewApproval(reason)
  if (review !== null) {
    const name = review.toolName || tool || '工具'
    const detail = review.reviewerReason !== ''
      ? `${name}：${review.reviewerReason}`
      : `自动审查拦下了「${name}」，请确认是否执行。`
    return toast('auto-review-approval', '自动审查需要你确认', title, truncate(detail, maxDetailChars), 'long', sessionId)
  }
  const cleanedReason = cleanText(reason)
  let detail
  if (tool !== '' && cleanedReason !== '') detail = `${tool}：${cleanedReason}`
  else if (tool !== '') detail = `请求执行「${tool}」`
  else detail = cleanedReason || '有操作等待你确认'
  return toast('approval', '需要你审批', title, truncate(detail, maxDetailChars), 'long', sessionId)
}

function intentOf(question) {
  return question?.intent !== null && typeof question?.intent === 'object' ? question.intent : null
}

/**
 * A structured human interaction is waiting. This includes CUA application
 * authorization and plan review, both of which use user-questions rather than
 * the tool approval service.
 */
export function questionToast({ sessionTitle, request, maxDetailChars = 420, sessionId = '' }) {
  const title = truncate(sessionTitle || 'DSH 会话', 64)
  const questions = Array.isArray(request?.questions) ? request.questions : []
  const first = questions[0]
  const intent = intentOf(first)
  const count = questions.length > 1 ? `（共 ${questions.length} 项）` : ''
  const intentKind = intent?.kind
  let heading = '需要你回复'
  let detail = ''
  let kind = 'question'
  if (intentKind === 'plan-review') {
    heading = '计划等待你确认'
    kind = 'plan-review'
    detail = `计划已准备好，等待你的确认${count}。`
  } else if (intentKind === 'approval') {
    heading = '需要你授权'
    kind = 'app-approval'
    detail = `有一个应用操作正在等待你的授权${count}。`
  }
  const questionText = cleanText(first?.question ?? intent?.display?.question?.zh ?? intent?.display?.question?.en ?? '')
  if (questionText !== '') detail = detail === '' ? `${questionText}${count}` : `${detail} ${questionText}`
  if (detail === '') detail = 'DSH 正在等待你的输入。'
  return toast(kind, heading, title, truncate(detail, maxDetailChars), 'long', sessionId)
}

/** Auto review rejected a call permanently (approval policy never) or failed. */
export function toolResultToast({ sessionTitle, toolName = '', error, maxDetailChars = 420, sessionId = '' }) {
  const code = typeof error?.code === 'string' ? error.code.toUpperCase() : ''
  if (code !== 'AUTO_REVIEW_DENIED' && code !== 'AUTO_REVIEW_FAILED') return null
  const title = truncate(sessionTitle || 'DSH 会话', 64)
  const name = cleanText(toolName) || '工具'
  const reason = cleanText(error?.reason)
  if (code === 'AUTO_REVIEW_FAILED') {
    let detail = `自动审查没能给出结论，工具「${name}」没有执行。`
    if (reason !== '') detail += ` ${reason}`
    return { ...toast('auto-review-failed', '自动审查失败', title, truncate(detail, maxDetailChars), 'long', sessionId), sessionId }
  }
  let detail = `工具「${name}」被自动审查拦截，没有执行。`
  if (reason !== '') detail += ` 审查理由：${reason}`
  return { ...toast('auto-review-denied', '自动审查已拦截', title, truncate(detail, maxDetailChars), 'long', sessionId), sessionId }
}

/** A small user-facing confirmation for the first activation. */
export function readyToast() {
  return {
    kind: 'ready',
    title: '桌面提醒已开启',
    body: '任务完成、出错或需要你审批和输入时，会在这里提醒你。',
    duration: 'short',
  }
}

/**
 * Stateful but clock- and transport-injected event reducer. index.js adapts
 * live Host events into these calls; tests feed the same calls directly.
 */
export class NotificationCenter {
  constructor({
    config,
    getConfig,
    shouldSuppress,
    transport,
    now = () => Date.now(),
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    log = () => {},
  }) {
    this.staticConfig = config
    this.getConfig = typeof getConfig === 'function' ? getConfig : () => this.staticConfig
    this.shouldSuppress = typeof shouldSuppress === 'function' ? shouldSuppress : () => false
    this.transport = transport
    this.now = now
    this.setTimer = setTimer
    this.clearTimer = clearTimer
    this.log = log
    this.disposed = false
    this.titles = new Map()
    this.previews = new Map()
    this.outcomes = new Map()
    this.settleTimers = new Map()
    this.errorNotified = new Map()
    this.pendingApprovals = new Map()
    this.pendingQuestions = new Map()
    this.callNames = new Map()
    this.sent = []
    this.attempted = 0
  }

  get config() {
    return this.getConfig()
  }

  emit(toast) {
    if (this.disposed || toast === null || toast === undefined) return false
    if (this.shouldSuppress(toast)) return false
    this.attempted += 1
    this.sent.push({ at: this.now(), ...toast })
    this.log(`notify kind=${toast.kind} title=${toast.title}`)
    Promise.resolve()
      .then(() => this.transport.show(toast))
      .then((result) => {
        if (result === false) this.log(`notify kind=${toast.kind} transport reported failure`)
      })
      .catch(error => this.log(`notify kind=${toast.kind} failed: ${errorSummary(error)}`))
    return true
  }

  titleOf(session) {
    const cached = this.titles.get(session?.id)
    if (cached !== undefined && cached !== '') return cached
    let title = ''
    try {
      if (typeof session?.snapshotEvents === 'function') title = titleFromEvents(session.snapshotEvents())
      if (title === '' && typeof session?.ownEvents === 'function') title = titleFromEvents(session.ownEvents())
    } catch (error) {
      this.log(`title read failed: ${errorSummary(error)}`)
    }
    if (title === '') title = fallbackSessionTitle(session)
    if (session?.id !== undefined) this.titles.set(session.id, title)
    return title
  }

  isSubagent(session) {
    return session?.header?.origin === 'subagent'
  }

  onSessionEvent(session, event) {
    if (this.disposed || session === undefined || event === null || typeof event !== 'object') return
    const id = session.id
    switch (event.type) {
      case 'session/title': {
        const title = cleanText(event.data?.title)
        if (title !== '') this.titles.set(id, title)
        break
      }
      case 'turn/start': {
        this.cancelSettle(id)
        this.outcomes.delete(id)
        this.previews.delete(id)
        break
      }
      case 'assistant/message': {
        const text = cleanText(assistantText(event.data?.message))
        if (text !== '') this.previews.set(id, text)
        break
      }
      case 'tool/call': {
        const callId = event.data?.callId
        if (callId === undefined) break
        let calls = this.callNames.get(id)
        if (calls === undefined) {
          calls = new Map()
          this.callNames.set(id, calls)
        }
        calls.set(callId, cleanText(event.data?.name))
        while (calls.size > 400) calls.delete(calls.keys().next().value)
        break
      }
      case 'turn/end': {
        this.onTurnEnd(session, event.data)
        break
      }
      case 'tool/result': {
        this.onToolResult(session, event.data)
        break
      }
      default:
        break
    }
  }

  onTurnEnd(session, data) {
    const id = session.id
    const reason = data?.reason
    const kind = typeof reason?.kind === 'string' ? reason.kind : ''
    this.outcomes.set(id, { turn: data?.turn, kind, error: reason?.error, at: this.now() })
    if (this.isSubagent(session) && !this.config.includeSubagents) return
    if (kind === 'error' && this.config.errors && !this.recentError(id)) {
      const builder = isConnectionError(reason?.error) ? reconnectToast : errorToast
      if (this.emit(builder({
        sessionId: id,
        sessionTitle: this.titleOf(session),
        error: reason?.error,
        maxDetailChars: this.config.maxDetailChars,
      }))) this.markError(id, data?.turn)
    }
    this.cancelApprovalsOf(id)
  }

  recentError(id) {
    const previous = this.errorNotified.get(id)
    return previous !== undefined && this.now() - previous.at <= this.config.duplicateWindowMs
  }

  markError(id, turn) {
    this.errorNotified.set(id, { turn, at: this.now() })
  }

  onAgentError(agent, payload) {
    if (this.disposed || !this.config.enabled || !this.config.errors || agent === undefined) return
    const id = agent.id
    const session = agent.session
    if ((session !== undefined && this.isSubagent(session)) && !this.config.includeSubagents) return
    if (this.recentError(id)) return
    this.cancelSettle(id)
    const builder = isConnectionError(payload?.error) ? reconnectToast : errorToast
    if (this.emit(builder({
      sessionId: id,
      sessionTitle: session !== undefined ? this.titleOf(session) : 'DSH 会话',
      error: payload?.error,
      maxDetailChars: this.config.maxDetailChars,
    }))) this.markError(id, payload?.turn)
  }

  onAgentErrorOutsideTurn(sessionId, message) {
    if (this.disposed || !this.config.enabled || !this.config.errors) return
    const id = sessionId
    if (this.recentError(id)) return
    this.cancelSettle(id)
    const title = this.titles.get(id) ?? 'DSH 会话'
    const builder = isConnectionError(message) ? reconnectToast : errorToast
    if (this.emit(builder({ sessionId: id, sessionTitle: title, error: message, maxDetailChars: this.config.maxDetailChars }))) {
      this.markError(id, undefined)
    }
  }

  onAgentStatus(agent, payload) {
    if (this.disposed || agent === undefined || payload === null || typeof payload !== 'object') return
    const id = agent.id
    if (payload.status === 'running') {
      this.cancelSettle(id)
      return
    }
    if (payload.status !== 'idle' || !this.config.enabled) return
    const outcome = this.outcomes.get(id)
    if (outcome === undefined) return
    const session = agent.session
    if ((session !== undefined && this.isSubagent(session)) && !this.config.includeSubagents) return
    if (outcome.kind !== 'completed' && !(outcome.kind === 'max-tokens' || outcome.kind === 'blocked')) return
    if (outcome.kind === 'completed' && !this.config.completion) return
    if (outcome.kind !== 'completed' && !this.config.errors) return
    this.cancelSettle(id)
    const timer = this.setTimer(() => {
      this.settleTimers.delete(id)
      if (this.disposed) return
      if (agent.status === 'running') return
      const current = this.outcomes.get(id)
      if (current !== outcome) return
      this.outcomes.delete(id)
      const sessionTitle = session !== undefined ? this.titleOf(session) : 'DSH 会话'
      if (outcome.kind === 'completed') {
        this.emit(completedToast({
          sessionId: id,
          sessionTitle,
          preview: this.previews.get(id) ?? '',
          maxDetailChars: this.config.maxDetailChars,
          replyPreview: this.config.replyPreview,
        }))
      } else {
        this.emit(stoppedToast({ sessionId: id, sessionTitle, reasonKind: outcome.kind, maxDetailChars: this.config.maxDetailChars }))
      }
    }, this.config.idleGraceMs)
    this.settleTimers.set(id, timer)
  }

  cancelSettle(id) {
    const timer = this.settleTimers.get(id)
    if (timer !== undefined) this.clearTimer(timer)
    this.settleTimers.delete(id)
  }

  /**
   * One-way fallback for a live approval/request that is still handled by
   * DSH's UI. It is scheduled before delegating and cancelled if the UI
   * settles the request inside the grace period, so already-answered asks do
   * not leave a stale toast behind.
   */
  observePassiveApproval(req, delegate) {
    const review = parseAutoReviewApproval(req?.reason)
    const allowed = review !== null ? this.config.autoReview : this.config.approvals
    if (!this.config.enabled || !allowed) return delegate()
    const key = `request:${String(req?.toolName)}:${String(req?.callId)}:${this.now()}`
    let timer
    timer = this.setTimer(() => {
      this.pendingApprovals.delete(key)
      if (this.disposed) return
      const session = req?.agent?.session
      this.emit(approvalToast({
        sessionId: req?.agent?.id ?? session?.id ?? '',
        sessionTitle: session !== undefined ? this.titleOf(session) : 'DSH 会话',
        toolName: req?.toolName,
        reason: req?.reason,
        maxDetailChars: this.config.maxDetailChars,
      }))
    }, this.config.approvalGraceMs)
    this.pendingApprovals.set(key, { timer, sessionId: req?.agent?.id })
    let result
    try {
      result = delegate()
    } catch (error) {
      this.clearTimer(timer)
      this.pendingApprovals.delete(key)
      throw error
    }
    return Promise.resolve(result).finally(() => {
      this.clearTimer(timer)
      this.pendingApprovals.delete(key)
    })
  }

  onApprovalAsked(session, data) {
    if (!this.config.enabled || session === undefined || data?.id === undefined) return
    const review = parseAutoReviewApproval(data.reason)
    const allowed = review !== null ? this.config.autoReview : this.config.approvals
    if (!allowed) return
    const key = `${session.id}:${String(data.id)}`
    if (this.pendingApprovals.has(key)) return
    const timer = this.setTimer(() => {
      this.pendingApprovals.delete(key)
      if (this.disposed) return
      this.emit(approvalToast({
        sessionId: session.id,
        sessionTitle: this.titleOf(session),
        toolName: data.toolName,
        reason: data.reason,
        maxDetailChars: this.config.maxDetailChars,
      }))
    }, this.config.approvalGraceMs)
    this.pendingApprovals.set(key, { timer, sessionId: session.id })
  }

  cancelApproval(id) {
    if (id === undefined) return
    for (const [key, pending] of this.pendingApprovals) {
      if (key.endsWith(`:${String(id)}`)) {
        this.clearTimer(pending.timer)
        this.pendingApprovals.delete(key)
      }
    }
  }

  cancelApprovalsOf(sessionId) {
    for (const [key, pending] of this.pendingApprovals) {
      if (pending.sessionId === sessionId) {
        this.clearTimer(pending.timer)
        this.pendingApprovals.delete(key)
      }
    }
  }

  /**
   * Begin observing one user-questions request. The returned ticket is passed
   * to cancelQuestion when the composed answerers settle.
   */
  onQuestionRequest(request) {
    if (!this.config.enabled) return null
    const questions = Array.isArray(request?.questions) ? request.questions : []
    const intentKind = intentOf(questions[0])?.kind
    const allowed = intentKind === 'approval' || intentKind === 'plan-review'
      ? this.config.approvals
      : this.config.questions
    if (!allowed || request?.signal?.aborted === true) return null
    const ticket = { session: request.agent?.session, request, timer: undefined }
    const onAbort = () => this.cancelQuestion(ticket)
    ticket.onAbort = onAbort
    request?.signal?.addEventListener?.('abort', onAbort, { once: true })
    ticket.timer = this.setTimer(() => {
      ticket.timer = undefined
      if (this.disposed || request?.signal?.aborted === true) return
      const session = ticket.session
      this.emit(questionToast({
        sessionId: request?.agent?.id ?? session?.id ?? '',
        sessionTitle: session !== undefined ? this.titleOf(session) : 'DSH 会话',
        request,
        maxDetailChars: this.config.maxDetailChars,
      }))
    }, this.config.questionGraceMs)
    this.pendingQuestions.set(ticket, true)
    return ticket
  }

  cancelQuestion(ticket) {
    if (ticket === null || ticket === undefined) return
    if (ticket.timer !== undefined) this.clearTimer(ticket.timer)
    ticket.timer = undefined
    ticket.request?.signal?.removeEventListener?.('abort', ticket.onAbort)
    this.pendingQuestions.delete(ticket)
  }

  onToolResult(session, data) {
    if (!this.config.enabled || !this.config.autoReview || session === undefined) return
    const error = data?.error
    const code = typeof error?.code === 'string' ? error.code.toUpperCase() : ''
    if (code !== 'AUTO_REVIEW_DENIED' && code !== 'AUTO_REVIEW_FAILED') return
    if (this.isSubagent(session) && !this.config.includeSubagents) return
    const callId = data?.message?.toolCallId
    const name = this.callNames.get(session.id)?.get(callId) ?? ''
    this.emit(toolResultToast({
      sessionId: session.id,
      sessionTitle: this.titleOf(session),
      toolName: name,
      error,
      maxDetailChars: this.config.maxDetailChars,
    }))
  }

  announceReady() {
    if (this.config.enabled && this.config.announceOnLoad) this.emit(readyToast())
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const timer of this.settleTimers.values()) this.clearTimer(timer)
    this.settleTimers.clear()
    for (const pending of this.pendingApprovals.values()) this.clearTimer(pending.timer)
    this.pendingApprovals.clear()
    for (const ticket of [...this.pendingQuestions.keys()]) this.cancelQuestion(ticket)
    this.pendingQuestions.clear()
    this.outcomes.clear()
    this.previews.clear()
    this.errorNotified.clear()
    this.callNames.clear()
  }
}
