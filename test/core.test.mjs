import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NotificationCenter,
  approvalToast,
  assistantText,
  completedToast,
  errorSummary,
  errorToast,
  normalizeConfig,
  parseAutoReviewApproval,
  questionToast,
  titleFromEvents,
  toolResultToast,
  truncate,
} from '../lib/core.js'

function manualClock() {
  let now = 1000
  let nextId = 1
  const tasks = new Map()
  return {
    now: () => now,
    setTimer: (fn, delay) => {
      const id = nextId++
      tasks.set(id, { fn, at: now + delay })
      return id
    },
    clearTimer: id => { tasks.delete(id) },
    advance(ms) {
      const until = now + ms
      while (true) {
        let pick
        for (const [id, task] of tasks) {
          if (task.at <= until && (pick === undefined || task.at < pick.task.at)) pick = { id, task }
        }
        if (pick === undefined) break
        tasks.delete(pick.id)
        now = pick.task.at
        pick.task.fn()
      }
      now = until
    },
    pending: () => tasks.size,
  }
}

function fixture(overrides = {}) {
  const clock = manualClock()
  const shown = []
  const logs = []
  const transport = { show: async toast => { shown.push(toast); return true } }
  const center = new NotificationCenter({
    config: normalizeConfig(overrides),
    transport,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    log: message => logs.push(message),
  })
  const events = [
    { type: 'session/title', seq: 1, data: { title: '修复登录' } },
  ]
  const session = {
    id: 'session-a',
    header: { cwd: 'C:\\Projects\\demo' },
    snapshotEvents: () => events,
  }
  const agent = { id: session.id, session, status: 'running' }
  return { clock, shown, logs, center, session, agent, events }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

test('config keeps defaults, ignores invalid values and clamps numbers', () => {
  const defaults = normalizeConfig(undefined)
  assert.equal(defaults.approvals, true)
  assert.equal(defaults.autoReview, true)
  assert.equal(defaults.appId, 'electron.app.DeepSeek Harness')
  const custom = normalizeConfig({ enabled: false, approvals: 'no', idleGraceMs: -5, maxTitleChars: 9999, appId: '  ' })
  assert.equal(custom.enabled, false)
  assert.equal(custom.approvals, true)
  assert.equal(custom.idleGraceMs, 500)
  assert.equal(custom.maxTitleChars, 120)
  assert.equal(custom.appId, 'electron.app.DeepSeek Harness')
})

test('text helpers never expose reasoning and preserve Unicode', () => {
  const message = {
    content: [
      { type: 'reasoning', text: 'private chain of thought' },
      { type: 'tool-call', name: 'x', arguments: 'secret' },
      { type: 'text', text: '第一段\n**重点**' },
      { type: 'text', text: '```ts\nconst x = 1\n```' + '第二段' },
    ],
  }
  const text = assistantText(message)
  assert.equal(text.includes('private'), false)
  assert.equal(text.includes('secret'), false)
  assert.equal(text.includes('**'), false)
  assert.equal(truncate('😀😁😂😃😄', 4), '😀😁😂…')
  assert.equal(errorSummary({ message: 'bad\nnetwork', code: 'E' }), 'bad network')
  assert.equal(errorSummary({ failure: { message: 'rate limited' }, message: 'outer' }), 'rate limited')
  assert.equal(titleFromEvents([{ type: 'session/title', data: { title: '旧标题' } }, { type: 'x' }, { type: 'session/title', data: { title: '新标题' } }]), '新标题')
})

test('auto-review approval wording is distinct from a normal approval', () => {
  assert.deepEqual(parseAutoReviewApproval('Auto review denied tool "pwsh": production change needs approval'), {
    toolName: 'pwsh',
    reviewerReason: 'production change needs approval',
  })
  assert.equal(parseAutoReviewApproval('command requires approval'), null)
  const auto = approvalToast({
    sessionTitle: '部署',
    toolName: 'pwsh',
    reason: 'Auto review denied tool "pwsh": production change needs approval',
  })
  assert.equal(auto.title, '自动审查需要你确认')
  assert.equal(auto.kind, 'auto-review-approval')
  assert.match(auto.body, /部署\n.*pwsh.*production change/u)
  const ordinary = approvalToast({ sessionTitle: '演示', toolName: 'write', reason: 'outside workspace' })
  assert.equal(ordinary.title, '需要你审批')
  assert.equal(ordinary.kind, 'approval')
  assert.match(ordinary.body, /write/u)
})

test('CUA authorization, plan review, and ordinary questions have clear notifications', () => {
  const cua = questionToast({
    sessionTitle: '整理文档',
    request: { questions: [{ question: '允许智能体自动操作此应用吗？', intent: { kind: 'approval' } }] },
  })
  assert.equal(cua.kind, 'app-approval')
  assert.equal(cua.title, '需要你授权')
  assert.match(cua.body, /整理文档\n.*应用操作.*允许智能体/u)
  assert.equal(cua.duration, 'long')
  const plan = questionToast({
    sessionTitle: '迁移',
    request: { questions: [{ question: '按此计划执行？', intent: { kind: 'plan-review' } }, { question: '第二项' }] },
  })
  assert.equal(plan.title, '计划等待你确认')
  assert.match(plan.body, /共 2 项/u)
  const question = questionToast({ sessionTitle: '设置', request: { questions: [{ question: '用哪个端口？' }] } })
  assert.equal(question.title, '需要你回复')
  assert.match(question.body, /用哪个端口/u)
})

test('auto-review final denial and technical failure are classified, other tool errors ignored', () => {
  const denied = toolResultToast({
    sessionTitle: '清理',
    toolName: 'bash',
    error: { code: 'AUTO_REVIEW_DENIED', reason: 'irreversible deletion of pre-existing objects' },
  })
  assert.equal(denied.title, '自动审查已拦截')
  assert.match(denied.body, /bash.*没有执行/u)
  const failed = toolResultToast({
    sessionTitle: '清理',
    toolName: 'bash',
    error: { code: 'AUTO_REVIEW_FAILED', reason: 'invalid reviewer JSON' },
  })
  assert.equal(failed.title, '自动审查失败')
  assert.match(failed.body, /invalid reviewer JSON/u)
  assert.equal(toolResultToast({ sessionTitle: 'x', error: { code: 'UNKNOWN', reason: 'ordinary tool error' } }), null)
})

test('completion waits for idle, includes only the final answer preview, and skips subagents', async () => {
  const { clock, shown, center, session, agent, events } = fixture()
  center.onSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  center.onSessionEvent(session, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: '修好了。' }] } } })
  center.onAgentStatus(agent, { agent, status: 'running' })
  center.onSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  agent.status = 'idle'
  center.onAgentStatus(agent, { agent, status: 'idle' })
  await flush()
  assert.equal(shown.length, 0, 'not before the settle grace period')
  clock.advance(500)
  await flush()
  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '任务已完成')
  assert.equal(shown[0].body, '修复登录\n修好了。')
  assert.equal(shown[0].body.includes('hidden'), false)
  clock.advance(5000)
  await flush()
  assert.equal(shown.length, 1)

  agent.status = 'running'
  center.onAgentStatus(agent, { agent, status: 'running' })
  events[0].data.title = '内部子任务'
  const child = { ...session, id: 'child', header: { cwd: 'C:\\Projects\\demo', origin: 'subagent' } }
  center.titles.set('child', '内部子任务')
  const childAgent = { id: 'child', session: child, status: 'running' }
  center.onSessionEvent(child, { type: 'turn/start', data: { turn: 1 } })
  center.onSessionEvent(child, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  childAgent.status = 'idle'
  center.onAgentStatus(childAgent, { agent: childAgent, status: 'idle' })
  clock.advance(1000)
  await flush()
  assert.equal(shown.length, 1)
})

test('a new turn or a late running status cancels a pending completion toast', async () => {
  const { clock, shown, center, session, agent } = fixture()
  center.titles.set(session.id, '自动续跑')
  const finish = () => {
    center.onSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    agent.status = 'idle'
    center.onAgentStatus(agent, { agent, status: 'idle' })
  }
  finish()
  agent.status = 'running'
  center.onSessionEvent(session, { type: 'turn/start', data: { turn: 2 } })
  center.onAgentStatus(agent, { agent, status: 'running' })
  clock.advance(1000)
  await flush()
  assert.equal(shown.length, 0)

  finish()
  agent.status = 'running'
  clock.advance(500)
  await flush()
  assert.equal(shown.length, 0)
})

test('agent/error and its matching turn/end error produce one detailed toast', async () => {
  const { clock, shown, center, session, agent } = fixture()
  center.onSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  const error = Object.assign(new Error('provider unavailable'), { code: 'E_PROVIDER' })
  center.onAgentError(agent, { agent, turn: 1, step: 2, error })
  center.onSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'provider unavailable', code: 'E_PROVIDER' } } } })
  agent.status = 'idle'
  center.onAgentStatus(agent, { agent, status: 'idle' })
  clock.advance(1000)
  await flush()
  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '任务出错')
  assert.match(shown[0].body, /修复登录\nprovider unavailable/u)
  assert.equal(shown[0].kind, 'error')
})

test('a durable turn/end error without agent/error still reports once', async () => {
  const { clock, shown, center, session } = fixture()
  center.onSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'HTTP 429', code: 'RATE' } } } })
  center.onSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'HTTP 429', code: 'RATE' } } } })
  clock.advance(5000)
  await flush()
  assert.equal(shown.length, 1)
  assert.match(shown[0].body, /HTTP 429/u)
})

test('blocked and max-token turns notify as incomplete, aborts and forks do not', async () => {
  const { clock, shown, center, session, agent } = fixture()
  for (const kind of ['blocked', 'max-tokens', 'aborted', 'forked', 'interrupted']) {
    agent.status = 'running'
    center.onAgentStatus(agent, { agent, status: 'running' })
    center.onSessionEvent(session, { type: 'turn/start', data: { turn: 2 } })
    center.onSessionEvent(session, { type: 'turn/end', data: { turn: 2, reason: kind === 'aborted' ? { kind, reason: { kind: 'user' } } : { kind } } })
    agent.status = 'idle'
    center.onAgentStatus(agent, { agent, status: 'idle' })
    clock.advance(1000)
    await flush()
  }
  assert.deepEqual(shown.map(toast => toast.kind), ['stopped', 'stopped'])
  assert.equal(shown[0].title, '任务被阻止')
  assert.equal(shown[1].title, '任务达到输出上限')
})

test('pending approval toasts once; decided, turned, or quickly resolved approvals stay silent', async () => {
  const { clock, shown, center, session } = fixture()
  let finishUi
  const pending = center.observePassiveApproval({ agent: { session }, toolName: 'pwsh', reason: 'network access' }, () => new Promise(resolve => { finishUi = resolve }))
  clock.advance(350)
  await flush()
  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '需要你审批')
  assert.match(shown[0].body, /pwsh.*network access/u)
  clock.advance(1000)
  await flush()
  assert.equal(shown.length, 1, 'one pending request produces one passive toast')
  finishUi('allowed-once')
  assert.equal(await pending, 'allowed-once')

  const fastApproved = center.observePassiveApproval({ agent: { session }, toolName: 'pwsh' }, () => Promise.resolve('allowed-once'))
  clock.advance(100)
  assert.equal(await fastApproved, 'allowed-once')
  clock.advance(1000)
  await flush()
  assert.equal(shown.length, 1)
})

test('auto-review approval is controlled by autoReview independently of generic approvals', async () => {
  const { clock, shown, center, session } = fixture({ approvals: false, autoReview: true })
  const generic = await center.observePassiveApproval({ agent: { session }, toolName: 'bash' }, () => Promise.resolve('allowed-once'))
  assert.equal(generic, 'allowed-once')
  let finish
  const auto = center.observePassiveApproval({ agent: { session }, toolName: 'pwsh', reason: 'Auto review denied tool "pwsh": production' }, () => new Promise(resolve => { finish = resolve }))
  clock.advance(400)
  await flush()
  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '自动审查需要你确认') // fake Chinese copy uses the same auto-review title
  finish('allowed-once')
  await auto

  const off = fixture({ approvals: true, autoReview: false })
  const result = await off.center.observePassiveApproval({ agent: { session: off.session }, toolName: 'pwsh', reason: 'Auto review denied tool "pwsh": production' }, () => Promise.resolve('allowed-once'))
  assert.equal(result, 'allowed-once')
  off.clock.advance(400)
  await flush()
  assert.equal(off.shown.length, 0)
})

test('CUA approval is announced while it is pending and cancelled when answered', async () => {
  const { clock, shown, center, session } = fixture()
  const ac = new AbortController()
  const request = {
    questions: [{ question: '允许智能体自动操作此应用吗？', intent: { kind: 'approval' } }],
    agent: { session },
    signal: ac.signal,
  }
  const ticket = center.onQuestionRequest(request)
  center.cancelQuestion(ticket)
  clock.advance(1000)
  await flush()
  assert.equal(shown.length, 0, 'answered before the grace period')

  const answered = center.onQuestionRequest({ ...request, signal: new AbortController().signal })
  center.cancelQuestion(answered)
  const pending = new AbortController()
  center.onQuestionRequest({ ...request, signal: pending.signal })
  clock.advance(250)
  await flush()
  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '需要你授权')
  assert.equal(shown[0].kind, 'app-approval')
  pending.abort()
})

test('cancelled question signal suppresses the scheduled toast', async () => {
  const { clock, shown, center, session } = fixture()
  const ac = new AbortController()
  center.onQuestionRequest({ questions: [{ question: '选哪个？' }], agent: { session }, signal: ac.signal })
  ac.abort()
  clock.advance(500)
  await flush()
  assert.equal(shown.length, 0)
})

test('auto-review final tool errors resolve the originating tool name and respect flags', async () => {
  const { clock, shown, center, session } = fixture()
  center.onSessionEvent(session, { type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: '{}' } })
  center.onSessionEvent(session, { type: 'tool/result', data: { message: { toolCallId: 'c1', role: 'tool', content: [] }, error: { code: 'AUTO_REVIEW_DENIED', reason: 'high risk' } } })
  center.onSessionEvent(session, { type: 'tool/result', data: { message: { toolCallId: 'c2', role: 'tool', content: [] }, error: { code: 'UNKNOWN', reason: 'exit code 1' } } })
  clock.advance(10)
  await flush()
  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, '自动审查已拦截')
  assert.match(shown[0].body, /bash.*high risk/u)

  const disabled = fixture({ autoReview: false })
  disabled.center.onSessionEvent(disabled.session, { type: 'tool/result', data: { message: { toolCallId: 'c1' }, error: { code: 'AUTO_REVIEW_FAILED' } } })
  await flush()
  assert.equal(disabled.shown.length, 0)
})

test('all categories can be disabled and dispose cancels every pending timer', async () => {
  const { clock, shown, center, session, agent } = fixture({ completion: false, errors: false, approvals: false, autoReview: false, questions: false })
  center.onSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  center.onAgentError(agent, { agent, error: 'boom' })
  center.onSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'boom' } } } })
  center.onAgentStatus(agent, { agent, status: 'idle' })
  const immediate = await center.observePassiveApproval({ agent: { session }, toolName: 'bash' }, () => Promise.resolve('allowed-once'))
  assert.equal(immediate, 'allowed-once')
  center.onSessionEvent(session, { type: 'tool/result', data: { message: { toolCallId: 'c' }, error: { code: 'AUTO_REVIEW_DENIED' } } })
  clock.advance(10_000)
  await flush()
  assert.equal(shown.length, 0)

  const second = fixture({ idleGraceMs: 500, approvalGraceMs: 350, questionGraceMs: 250 })
  second.center.onAgentStatus(second.agent, { agent: second.agent, status: 'running' })
  second.center.onSessionEvent(second.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  second.center.onAgentStatus(second.agent, { agent: second.agent, status: 'idle' })
  second.center.observePassiveApproval({ agent: { session: second.session }, toolName: 'bash' }, () => new Promise(() => {}))
  second.center.onQuestionRequest({ questions: [{ question: '继续？' }], agent: { session: second.session }, signal: new AbortController().signal })
  assert.equal(second.clock.pending(), 3)
  second.center.dispose()
  second.clock.advance(10_000)
  await flush()
  assert.equal(second.shown.length, 0)
  assert.equal(second.clock.pending(), 0)
})

test('a throwing transport is contained and logged', async () => {
  const { center, session, logs } = fixture()
  center.transport = { show: async () => { throw new Error('powershell missing') } }
  center.onSessionEvent(session, { type: 'tool/result', data: { error: { code: 'AUTO_REVIEW_FAILED' } } })
  await flush()
  assert.ok(logs.some(line => line.includes('powershell missing')))
})

test('errorSummary tolerates unusual failures', () => {
  assert.equal(errorSummary(undefined), '')
  assert.equal(errorSummary(null), '')
  assert.equal(errorSummary('  '), '')
  assert.equal(errorSummary({ code: 'E_X' }), 'E_X')
})
