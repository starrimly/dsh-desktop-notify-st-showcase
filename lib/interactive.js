/**
 * Actionable Windows notifications for approvals and user questions.
 *
 * When DSH is not in the foreground, an eligible waterfall request can be
 * owned by this coordinator instead of being forwarded to the browser UI.
 */

import {
  DEFAULT_CONFIG,
  approvalToast,
  cleanText,
  errorSummary,
  parseAutoReviewApproval,
  questionToast,
  truncate,
} from './core.js'

/** Construct the compatible rejection expected by dsh-user-questions. */
export function questionAbortError() {
  const error = new Error('ask_user_question was aborted before the user answered')
  error.name = 'UserQuestionError'
  error.code = 'ASK_ABORTED'
  return error
}

function answersFor(id, selected, custom) {
  return {
    answers: [{
      id,
      selected,
      ...(custom === undefined ? {} : { custom }),
    }],
  }
}

/**
 * Plan an actionable approval toast. `outcomes` maps the helper's action ids
 * to the exact Host waterfall return values.
 */
export function planApprovalInteraction(req, {
  id,
  sessionTitle,
  maxDetailChars = DEFAULT_CONFIG.maxDetailChars,
  compactMaxLines = DEFAULT_CONFIG.compactMaxLines,
  popupTimeoutMs = DEFAULT_CONFIG.popupTimeoutMs,
  allowPresetMenu = true,
}) {
  const base = approvalToast({
    sessionTitle,
    toolName: req.toolName,
    reason: req.reason,
    maxDetailChars,
  })
  const automatic = parseAutoReviewApproval(req.reason) !== null
  const toolName = cleanText(req.toolName)
  const reviewDisplay = req.displayReason?.zh ?? req.displayReason?.en
  const cleanSession = truncate(sessionTitle || 'DSH 会话', 64)
  let detail = base.detail ?? ''
  if (automatic && typeof reviewDisplay === 'string' && cleanText(reviewDisplay) !== '') {
    detail = truncate(reviewDisplay, maxDetailChars)
  }
  const body = `${cleanSession}\n${detail}`
  const menuActions = [{ id: 'open', label: '打开对话' }]
  if (toolName !== '') {
    const reviewSuffix = automatic ? '（含自动审查）' : ''
    menuActions.push(
      { id: 'allow-session-tool', label: `本会话自动允许「${toolName}」${reviewSuffix}`, group: 'auto' },
      { id: 'allow-always-tool', label: `始终自动允许「${toolName}」${reviewSuffix}`, group: 'auto' },
    )
  }
  if (allowPresetMenu) {
    menuActions.push(
      { id: 'set-preset:auto', label: '切换为自动审查 (Auto)', group: 'preset' },
      { id: 'set-preset:danger-full-access', label: '切换为完全信任 (免审批)', group: 'preset' },
      { id: 'set-preset:workspace-write', label: '切换为工作区写入 (每次询问)', group: 'preset' },
    )
  }
  menuActions.push({ id: 'open-settings', label: '通知与审批设置…', group: 'settings' })

  return {
    payload: {
      id,
      tag: `dsh-notify-${id}`,
      kind: base.kind,
      title: base.title,
      sessionTitle: cleanSession,
      detail,
      toolName,
      body,
      compactMaxLines,
      timeoutMs: popupTimeoutMs,
      actions: [
        { id: 'allow', label: automatic ? '允许执行' : '允许一次', style: 'primary' },
        { id: 'reject', label: '拒绝', style: 'default' },
      ],
      menuActions,
    },
    outcomes: {
      allow: 'allowed-once',
      'allow-session-tool': 'allowed-once',
      'allow-always-tool': 'allowed-once',
      reject: 'rejected',
    },
  }
}

/**
 * Plan an actionable question toast. Returns null when the request needs the
 * full DSH composer (multiple questions, multi-select, or an unusual intent).
 */
export function planQuestionInteraction(request, {
  id,
  sessionTitle,
  maxDetailChars = DEFAULT_CONFIG.maxDetailChars,
  compactMaxLines = DEFAULT_CONFIG.compactMaxLines,
  popupTimeoutMs = DEFAULT_CONFIG.popupTimeoutMs,
  inputForQuestions = true,
}) {
  const questions = Array.isArray(request?.questions) ? request.questions : []
  if (questions.length !== 1) return null
  const question = questions[0]
  const intent = question?.intent
  const titleLine = truncate(sessionTitle || 'DSH 会话', 64)
  const menuActions = [
    { id: 'open', label: '在 DSH 中打开此对话' },
    { id: 'open-settings', label: '管理自动审批与提醒设置…' },
  ]

  if (intent?.kind === 'approval') {
    const labels = (Array.isArray(question.options) ? question.options : []).map(option => option?.label)
    if (!labels.includes(intent.approve) || !labels.includes(intent.reject)) return null
    const subject = cleanText(intent.subject?.name)
    const localized = cleanText(intent.display?.zh?.question ?? '')
    let detail
    if (subject !== '') detail = `智能体请求操作「${subject}」。${localized || '是否允许本次操作？'} 允许只对当前会话生效。`
    else detail = `${localized || cleanText(question.question) || '有一个操作正在等待你的授权。'} 允许只对当前会话生效。`
    const shortDetail = truncate(detail, maxDetailChars)
    return {
      payload: {
        id,
        tag: `dsh-notify-${id}`,
        kind: 'app-approval',
        title: '需要你授权',
        sessionTitle: titleLine,
        detail: shortDetail,
        body: `${titleLine}\n${shortDetail}`,
        compactMaxLines,
        timeoutMs: popupTimeoutMs,
        actions: [
          { id: 'allow', label: '允许本次', style: 'primary' },
          { id: 'reject', label: '拒绝', style: 'default' },
        ],
        menuActions,
      },
      outcomes: {
        allow: answersFor(question.id, [intent.approve]),
        reject: answersFor(question.id, [intent.reject]),
      },
    }
  }

  if (intent?.kind === 'plan-review') {
    const options = Array.isArray(question.options) ? question.options : []
    const approve = options.find(option => option?.label === intent.approve)
    if (approve === undefined) return null
    const questionText = cleanText(question.question)
    const detail = truncate(`${questionText || '计划已准备好，等待你的确认。'} 批准后会按计划继续；需要讨论或修改，请在 DSH 中处理。`, maxDetailChars)
    return {
      payload: {
        id,
        tag: `dsh-notify-${id}`,
        kind: 'plan-review',
        title: '计划等待你确认',
        sessionTitle: titleLine,
        detail,
        body: `${titleLine}\n${detail}`,
        compactMaxLines,
        timeoutMs: popupTimeoutMs,
        actions: [
          { id: 'approve', label: '批准计划', style: 'primary' },
          { id: 'open', label: '在 DSH 中处理', style: 'default' },
        ],
        menuActions,
      },
      outcomes: { approve: answersFor(question.id, [approve.label]) },
    }
  }

  if (intent !== undefined && intent !== null) return null
  if (question.multiSelect === true) return null
  if (typeof question.id !== 'string' || typeof question.question !== 'string') return null
  const prompt = cleanText(question.question)
  if (prompt === '') return null
  const shortDetail = truncate(prompt, maxDetailChars)
  const rawOptions = Array.isArray(question.options) ? question.options : []
  const actions = []
  const outcomes = { reply: { questionId: question.id } }
  if (rawOptions.length > 0 && rawOptions.length <= 4) {
    rawOptions.forEach((opt, index) => {
      if (typeof opt?.label !== 'string' || opt.label === '') return
      const actionId = `option:${index}`
      actions.push({
        id: actionId,
        label: cleanText(opt.label),
        ...(typeof opt.description === 'string' && cleanText(opt.description) !== '' ? { description: cleanText(opt.description) } : {}),
        style: 'option',
      })
      outcomes[actionId] = answersFor(question.id, [opt.label])
    })
  }
  const attachInput = actions.length === 0 || inputForQuestions !== false
  return {
    payload: {
      id,
      tag: `dsh-notify-${id}`,
      kind: 'question',
      title: '需要你回复',
      sessionTitle: titleLine,
      detail: shortDetail,
      body: `${titleLine}\n${shortDetail}`,
      compactMaxLines,
      timeoutMs: popupTimeoutMs,
      ...(attachInput ? {
        input: {
          id: 'reply',
          placeholder: actions.length > 0 ? '或输入其他回复…' : '输入回复…',
          button: '发送',
        },
      } : {}),
      actions,
      menuActions,
    },
    outcomes,
  }
}

/** Convert a typed toast reply into the DSH single-select custom answer. */
export function resolveTypedReply(plan, input) {
  const raw = typeof input === 'string' ? input : input?.reply
  if (typeof raw !== 'string') return null
  if (raw.includes('\u0000')) return null
  const text = raw.trim()
  if (text === '') return null
  const chars = Array.from(text)
  if (chars.length > 4000) return null
  const questionId = plan?.outcomes?.reply?.questionId
  if (typeof questionId !== 'string') return null
  return answersFor(questionId, [], text)
}

/** Fallback passive notification copy for a question request. */
export function passiveQuestionCopy(request, sessionTitle, maxDetailChars) {
  return questionToast({ sessionTitle, request, maxDetailChars })
}

export class InteractiveCoordinator {
  constructor({
    config,
    getConfig,
    helper,
    transport,
    log = () => {},
    navigate = () => {},
    onAllowSessionTool = () => {},
    onAllowAlwaysTool = () => {},
    onSetPreset = () => false,
    onOpenSettings = () => {},
    randomId = () => globalThis.crypto.randomUUID(),
    setIntervalImpl = setInterval,
    clearIntervalImpl = clearInterval,
  }) {
    this.staticConfig = config
    this.getConfig = typeof getConfig === 'function' ? getConfig : () => this.staticConfig
    this.helper = helper
    this.transport = transport
    this.log = log
    this.navigate = navigate
    this.onAllowSessionTool = typeof onAllowSessionTool === 'function' ? onAllowSessionTool : () => {}
    this.onAllowAlwaysTool = typeof onAllowAlwaysTool === 'function' ? onAllowAlwaysTool : () => {}
    this.onSetPreset = typeof onSetPreset === 'function' ? onSetPreset : () => false
    this.onOpenSettings = typeof onOpenSettings === 'function' ? onOpenSettings : () => {}
    this.randomId = randomId
    this.setIntervalImpl = setIntervalImpl
    this.clearIntervalImpl = clearIntervalImpl
    this.claims = new Map()
    this.approvalAudits = new WeakMap()
    this.disposed = false
    this.pollTimer = undefined
    this.polling = false
    this.stopActivations = typeof helper?.onActivation === 'function'
      ? helper.onActivation((event, acknowledge) => this.onActivation(event, acknowledge))
      : () => {}
  }

  get config() {
    return this.getConfig()
  }

  helperReady() {
    const cfg = this.config
    return cfg.interactive === true && cfg.interactiveBackend !== 'off'
      && typeof this.helper?.available === 'function' && this.helper.available() === true
  }

  /** Resolve session title through the center's durable-title cache. */
  titleOf(req, center) {
    const session = req?.agent?.session
    return session !== undefined && typeof center?.titleOf === 'function' ? center.titleOf(session) : 'DSH 会话'
  }

  // DSH emits the audit ID only on the session feed. The approval waterfall
  // receives the same session, tool, call ID and reason, but no audit ID.
  // Never guess by tool or most recent request when several calls overlap.
  observeApproval(session, event) {
    if (this.disposed || session === null || typeof session !== 'object') return
    const { type, data } = event
    if (type === 'turn/end') {
      this.approvalAudits.delete(session)
      return
    }
    if (typeof data?.id !== 'string' || !data.id) return
    let pending = this.approvalAudits.get(session)
    if (type === 'approval/asked') {
      if (!pending) this.approvalAudits.set(session, pending = new Map())
      pending.set(data.id, { toolName: data.toolName, callId: data.callId, reason: data.reason })
      return
    }
    if (type !== 'approval/decided' || !pending) return
    const entry = pending.get(data.id)
    pending.delete(data.id)
    if (!pending.size) this.approvalAudits.delete(session)
    if (!entry?.acknowledge) return
    entry.acknowledge(data.outcome === entry.expected ? 'accepted' : 'stale')
  }

  auditOf(req) {
    const pending = this.approvalAudits.get(req.agent?.session)
    if (!pending) return
    let match
    for (const entry of pending.values()) {
      if (entry.toolName !== req.toolName || entry.callId !== req.callId || entry.reason !== req.reason) continue
      if (match || entry.claimed) return
      match = entry
    }
    if (match) match.claimed = true
    return match
  }

  stopPollingIfIdle() {
    if (this.pollTimer === undefined) return
    if ([...this.claims.values()].some(claim => claim.state === 'claimed')) return
    this.clearIntervalImpl(this.pollTimer)
    this.pollTimer = undefined
  }

  removeClaim(claim, state) {
    claim.state = state
    this.claims.delete(claim.id)
    if (claim.onAbort !== undefined) claim.req?.signal?.removeEventListener?.('abort', claim.onAbort)
    this.stopPollingIfIdle()
    if (claim.tag !== undefined) {
      Promise.resolve()
        .then(() => this.helper.dismissInteractive?.(claim.tag))
        .catch(error => this.log(`dismiss failed: ${errorSummary(error)}`))
    }
  }

  /** Hand a claimed request to DSH's real UI listeners and adopt their result. */
  handoff(claim) {
    if (claim.state !== 'claimed') return
    this.removeClaim(claim, 'delegated')
    let delegated
    try {
      delegated = Promise.resolve(claim.delegate())
    } catch (error) {
      delegated = Promise.reject(error)
    }
    delegated.then(
      (value) => claim.resolve(value),
      error => claim.reject(error),
    )
  }

  settleWith(claim, value) {
    if (claim.state !== 'claimed') return false
    this.removeClaim(claim, 'resolved')
    claim.resolve(value)
    if (this.config.focusOnAction === true) {
      this.bringDshForward(claim.sessionId)
    }
    return true
  }

  bringDshForward(sessionId) {
    try { if (typeof sessionId === 'string' && sessionId !== '') this.navigate(sessionId) } catch (error) {
      this.log(`navigation request failed: ${errorSummary(error)}`)
    }
    Promise.resolve()
      .then(() => this.helper.focusDsh?.())
      .catch(error => this.log(`focus after action failed: ${errorSummary(error)}`))
  }

  onActivation(event, acknowledge) {
    if (this.disposed || event === null || typeof event !== 'object') return false
    const claim = this.claims.get(event.id)
    if (claim === undefined || claim.state !== 'claimed') {
      this.log(`ignoring stale activation id=${String(event.id)} action=${String(event.action)}`)
      return false
    }
    const action = event.action === null || event.action === undefined || event.action === ''
      ? 'open'
      : typeof event.action === 'string' ? event.action : null
    if (action === null) return false
    if (action === 'open' || action === 'dismiss' || action === 'expire') {
      this.log(`notification ${action} id=${claim.id}; handing off to DSH UI`)
      if (action === 'open') {
        this.bringDshForward(claim.sessionId)
      }
      this.handoff(claim)
      return true
    }
    if (action === 'open-settings') {
      this.log(`notification open-settings id=${claim.id}; handing off to DSH UI`)
      try { this.onOpenSettings() } catch (error) { this.log(`open settings failed: ${errorSummary(error)}`) }
      Promise.resolve().then(() => this.helper.focusDsh?.()).catch(() => {})
      this.handoff(claim)
      return true
    }
    if (action.startsWith('set-preset:')) {
      const preset = action.slice('set-preset:'.length)
      let switched = false
      try { switched = Boolean(this.onSetPreset(claim.sessionId, preset)) } catch (error) { this.log(`preset switch failed: ${errorSummary(error)}`) }
      this.log(`preset switch requested session=${claim.sessionId} preset=${preset} ok=${String(switched)}`)
      if (switched && preset === 'danger-full-access' && claim.kind === 'approval') {
        return this.settleWith(claim, 'allowed-once')
      }
      this.handoff(claim)
      return true
    }
    if (claim.kind === 'approval') {
      const outcome = Object.hasOwn(claim.plan.outcomes, action) ? claim.plan.outcomes[action] : undefined
      if (outcome === undefined) return false
      if (acknowledge && claim.audit) {
        claim.audit.expected = outcome
        claim.audit.acknowledge = acknowledge
      }
      if (action === 'allow-session-tool' && claim.toolName !== '') {
        try { this.onAllowSessionTool(claim.sessionId, claim.toolName) } catch (error) { this.log(`session auto-approve failed: ${errorSummary(error)}`) }
      } else if (action === 'allow-always-tool' && claim.toolName !== '') {
        try { this.onAllowAlwaysTool(claim.toolName, claim.automatic === true) } catch (error) { this.log(`global auto-approve failed: ${errorSummary(error)}`) }
      }
      this.log(`approval resolved from notification action=${action} outcome=${outcome}`)
      return this.settleWith(claim, outcome)
    }
    if (action === 'reply' || action === 'submit') {
      const answer = resolveTypedReply(claim.plan, event.value ?? event.input)
      if (answer === null) {
        this.log('ignoring empty or invalid notification reply')
        return false
      }
      this.log(`question answered from notification input_chars=${Array.from(answer.answers[0].custom).length}`)
      return this.settleWith(claim, answer)
    }
    const outcome = Object.hasOwn(claim.plan.outcomes, action) ? claim.plan.outcomes[action] : undefined
    if (outcome === undefined) return false
    this.log(`question answered from notification action=${action}`)
    return this.settleWith(claim, outcome)
  }

  claim(kind, req, plan, delegate, audit) {
    const id = plan.payload.id
    let resolve
    let reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    promise.catch(() => {})
    const sessionId = typeof req?.agent?.id === 'string' ? req.agent.id : (typeof req?.agent?.session?.id === 'string' ? req.agent.session.id : '')
    const toolName = cleanText(req?.toolName)
    const automatic = kind === 'approval' && parseAutoReviewApproval(req?.reason) !== null
    const claim = { id, sessionId, toolName, automatic, tag: plan.payload.tag, kind, req, plan, delegate, audit, state: 'claimed', resolve, reject, onAbort: undefined }
    this.claims.set(id, claim)
    if (req.signal !== undefined) {
      claim.onAbort = () => {
        if (claim.state !== 'claimed') return
        this.removeClaim(claim, 'aborted')
        if (kind === 'approval') resolve('cancelled')
        else reject(questionAbortError())
      }
      req.signal.addEventListener('abort', claim.onAbort, { once: true })
      if (req.signal.aborted) claim.onAbort()
    }
    if (claim.state !== 'claimed') return promise
    this.finishShowing(claim).catch(error => this.log(`interactive surface failed: ${errorSummary(error)}`))
    return promise
  }

  async finishShowing(claim) {
    let shown = false
    try {
      shown = await this.helper.showInteractive(claim.plan.payload)
    } catch (error) {
      this.log(`interactive toast failed: ${errorSummary(error)}`)
      shown = false
    }
    if (!shown) {
      if (claim.state === 'claimed') {
        this.handoff(claim)
      }
      return
    }
    if (claim.state !== 'claimed') {
      Promise.resolve()
        .then(() => this.helper.dismissInteractive?.(claim.tag))
        .catch(error => this.log(`late dismiss failed: ${errorSummary(error)}`))
      return
    }
  }

  async tryApproval(req, delegate, center) {
    const cfg = this.config
    const automatic = parseAutoReviewApproval(req?.reason) !== null
    const allowed = cfg.enabled === true && (automatic ? cfg.autoReview : cfg.approvals)
    if (!allowed || this.disposed || req?.signal?.aborted === true) return null
    if (this.helperReady()) {
      try {
        const audit = this.auditOf(req)
        const foreground = await this.helper.isDshForeground()
        if (this.disposed || req?.signal?.aborted === true) return null
        if (!foreground) {
          const id = this.randomId()
          const plan = planApprovalInteraction(req, {
            id,
            sessionTitle: this.titleOf(req, center),
            maxDetailChars: cfg.maxDetailChars,
            compactMaxLines: cfg.compactMaxLines,
            popupTimeoutMs: cfg.popupTimeoutMs,
          })
          return this.claim('approval', req, plan, delegate, audit)
        }
      } catch (error) {
        this.log(`approval foreground check failed; leaving request to DSH: ${errorSummary(error)}`)
      }
    }
    return null
  }

  async tryQuestion(req, delegate, center) {
    const cfg = this.config
    const first = Array.isArray(req?.questions) ? req.questions[0] : undefined
    const intentKind = first?.intent?.kind
    const allowed = cfg.enabled === true && (intentKind === 'approval' || intentKind === 'plan-review'
      ? cfg.approvals
      : cfg.questions)
    if (!allowed || this.disposed || req?.signal?.aborted === true) return null
    if (this.helperReady()) {
      const id = this.randomId()
      const plan = planQuestionInteraction(req, {
        id,
        sessionTitle: req.agent?.session !== undefined ? this.titleOf(req, center) : cleanText(req.agent?.id) || 'DSH 会话',
        maxDetailChars: cfg.maxDetailChars,
        compactMaxLines: cfg.compactMaxLines,
        popupTimeoutMs: cfg.popupTimeoutMs,
        inputForQuestions: cfg.inputForQuestions,
      })
      if (plan !== null) {
        try {
          const foreground = await this.helper.isDshForeground()
          if (this.disposed || req?.signal?.aborted === true) return null
          if (!foreground) return this.claim('question', req, plan, delegate)
        } catch (error) {
          this.log(`question foreground check failed; leaving request to DSH: ${errorSummary(error)}`)
        }
      }
    }
    return null
  }

  observePassiveQuestion(req, center) {
    return center.onQuestionRequest(req)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.pollTimer !== undefined) this.clearIntervalImpl(this.pollTimer)
    this.pollTimer = undefined
    for (const claim of [...this.claims.values()]) {
      if (claim.state === 'claimed') this.handoff(claim)
    }
    this.claims.clear()
    this.approvalAudits = new WeakMap()
    try { this.stopActivations() } catch { /* already detached */ }
  }
}
