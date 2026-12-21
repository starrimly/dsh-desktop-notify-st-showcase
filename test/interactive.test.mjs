import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../lib/core.js'
import {
  InteractiveCoordinator,
  planApprovalInteraction,
  planQuestionInteraction,
  resolveTypedReply,
} from '../lib/interactive.js'

const flush = async (rounds = 6) => {
  for (let index = 0; index < rounds; index += 1) await new Promise(resolve => setImmediate(resolve))
}

class FakeHelper {
  constructor({ foreground = false, showResult = true } = {}) {
    this.fg = foreground
    this.showResult = showResult
    this.shown = []
    this.dismissed = []
    this.listeners = new Set()
  }

  available() { return true }
  async isDshForeground() { return this.fg }
  async showInteractive(payload) {
    this.shown.push(structuredClone(payload))
    return this.showResult
  }
  async dismissInteractive(tag) { this.dismissed.push(tag) }
  onActivation(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  activate(event) { return [...this.listeners].map(listener => listener(event)) }
  emit(event) { return this.activate(event)[0] }
}

function setup({ config = {}, helper = new FakeHelper(), now = 1000 } = {}) {
  let ids = 0
  const intervals = new Map()
  let nextInterval = 1
  const logs = []
  const coordinator = new InteractiveCoordinator({
    config: normalizeConfig(config),
    helper,
    log: message => logs.push(message),
    randomId: () => `id-${++ids}`,
    setIntervalImpl: (fn, ms) => {
      const id = nextInterval++
      intervals.set(id, { fn, ms })
      return id
    },
    clearIntervalImpl: id => { intervals.delete(id) },
  })
  const center = { titleOf: () => '部署计划' }
  return { coordinator, helper, center, intervals, logs }
}

function approvalRequest(overrides = {}) {
  return {
    agent: { id: 'session-1' },
    toolName: 'pwsh',
    reason: 'network access',
    ...overrides,
  }
}

function ordinaryQuestion(overrides = {}) {
  return {
    agent: { id: 'session-1' },
    questions: [{ id: 'port', question: '用哪个端口？' }],
    ...overrides,
  }
}

test('approval plans carry two one-shot choices and preserve the auto-review wording', () => {
  const plan = planApprovalInteraction(approvalRequest(), { id: 'a1', sessionTitle: '部署' })
  assert.equal(plan.payload.title, '需要你审批')
  assert.equal(plan.payload.kind, 'approval')
  assert.deepEqual(plan.payload.actions.map(action => action.id), ['allow', 'reject'])
  assert.equal(plan.outcomes.allow, 'allowed-once')
  assert.equal(plan.outcomes.reject, 'rejected')

  const auto = planApprovalInteraction(approvalRequest({
    reason: 'Auto review denied tool "pwsh": writes production config',
    displayReason: { en: 'English copy', zh: '自动审查拦下了修改生产配置的操作，是否仍允许执行？' },
  }), { id: 'a2', sessionTitle: '发布' })
  assert.equal(auto.payload.title, '自动审查需要你确认')
  assert.equal(auto.payload.kind, 'auto-review-approval')
  assert.equal(auto.payload.actions[0].label, '允许执行')
  assert.match(auto.payload.body, /发布\n.*自动审查拦下了修改生产配置/u)
  assert.equal(auto.outcomes.allow, 'allowed-once')
})

test('only own action names are accepted, never Object prototype properties', async () => {
  const { coordinator, helper, center } = setup()
  const pending = coordinator.tryApproval(approvalRequest(), () => Promise.resolve('rejected'), center)
  await flush()
  for (const action of ['toString', 'constructor', 'hasOwnProperty', '__proto__', '__defineGetter__']) {
    assert.equal(helper.emit({ id: 'id-1', action }), false, `rejected ${action}`)
  }
  assert.equal(helper.emit({ id: 'id-1', action: 42 }), false)
  assert.equal(helper.emit({ id: 'id-1', action: { toString: 'allow' } }), false)
  assert.equal(coordinator.claims.size, 1, 'malformed and prototype-named actions leave the claim pending')
  assert.equal(helper.emit({ id: 'id-1', action: 'reject' }), true)
  assert.equal(await pending, 'rejected')
})

test('approval cancellation removes its timer/toast and cannot later be granted by a stale action', async () => {
  const { coordinator, helper, center, intervals } = setup()
  const ac = new AbortController()
  const pending = coordinator.tryApproval(approvalRequest({ signal: ac.signal }), () => Promise.resolve('unavailable'), center)
  await flush()
  assert.equal(helper.shown.length, 1)
  assert.equal(intervals.size, 0)
  ac.abort()
  assert.equal(await pending, 'cancelled')
  assert.equal(coordinator.claims.size, 0)
  assert.equal(intervals.size, 0)
  assert.equal(helper.dismissed.length, 1)
  assert.equal(helper.emit({ id: 'id-1', action: 'allow' }), false)
})

test('an already-aborted approval never claims or displays a toast', async () => {
  const { coordinator, helper, center } = setup()
  const ac = new AbortController()
  ac.abort()
  assert.equal(await coordinator.tryApproval(approvalRequest({ signal: ac.signal }), () => Promise.resolve('cancelled'), center), null)
  assert.equal(helper.shown.length, 0)
  assert.equal(coordinator.claims.size, 0)
})

test('aborting while the native send is in flight compensates with a late revoke', async () => {
  let finishShow
  const helper = new FakeHelper()
  helper.showInteractive = payload => { helper.shown.push(structuredClone(payload)); return new Promise(resolve => { finishShow = resolve }) }
  const { coordinator, center, intervals } = setup({ helper })
  const ac = new AbortController()
  let result
  let caught
  const pending = coordinator.tryApproval(approvalRequest({ signal: ac.signal }), () => Promise.resolve('unavailable'), center).then(value => { result = value }, error => { caught = error })
  await flush()
  assert.equal(helper.shown.length, 1)
  ac.abort()
  await flush()
  assert.equal(helper.dismissed.length, 1, 'first revoke requested on abort')
  await pending
  assert.equal(caught, undefined)
  assert.equal(result, 'cancelled', 'cancellation is delivered immediately while send is still in flight')
  finishShow(true)
  await flush()
  assert.equal(helper.dismissed.length, 2, 'second revoke compensates for the late send completion')
  assert.equal(intervals.size, 0)
  assert.equal(coordinator.claims.size, 0)
})

test('question abort during in-flight send is handled without an unhandled rejection and revokes late', async () => {
  let finishShow
  const helper = new FakeHelper()
  helper.showInteractive = payload => { helper.shown.push(structuredClone(payload)); return new Promise(resolve => { finishShow = resolve }) }
  const { coordinator, center } = setup({ helper })
  const ac = new AbortController()
  const pending = coordinator.tryQuestion(ordinaryQuestion({ signal: ac.signal }), () => Promise.resolve({}), center)
  await flush()
  ac.abort()
  finishShow(true)
  await assert.rejects(pending, error => error.code === 'ASK_ABORTED')
  assert.equal(helper.dismissed.length, 2)
  assert.equal(coordinator.claims.size, 0)
})

test('dispose while send is in flight hands off and still revokes once the toast appears', async () => {
  let finishShow
  const helper = new FakeHelper()
  helper.showInteractive = payload => { helper.shown.push(structuredClone(payload)); return new Promise(resolve => { finishShow = resolve }) }
  const { coordinator, center } = setup({ helper })
  let finishUi
  let delegated = 0
  const pending = coordinator.tryApproval(approvalRequest(), () => { delegated += 1; return new Promise(resolve => { finishUi = resolve }) }, center)
  await flush()
  coordinator.dispose()
  assert.equal(delegated, 1)
  finishShow(true)
  await flush()
  assert.equal(helper.dismissed.length, 2)
  finishUi('rejected')
  assert.equal(await pending, 'rejected')
})

test('foreground changes while a card is being sent never yank it away from the user', async () => {
  let finishShow
  const helper = new FakeHelper()
  helper.showInteractive = payload => { helper.shown.push(structuredClone(payload)); return new Promise(resolve => { finishShow = resolve }) }
  const { coordinator, center, intervals } = setup({ helper })
  let finishUi
  let delegated = 0
  const pending = coordinator.tryQuestion(ordinaryQuestion(), () => { delegated += 1; return new Promise(resolve => { finishUi = resolve }) }, center)
  await flush()
  assert.equal(intervals.size, 0, 'no automatic foreground poll is started')
  helper.fg = true
  await flush()
  assert.equal(delegated, 0, 'switching to DSH alone does not steal the actionable card')
  assert.equal(coordinator.claims.size, 1)
  finishShow(true)
  await flush()
  assert.equal(helper.dismissed.length, 0)
  assert.equal(helper.emit({ id: 'id-1', action: 'open' }), true, 'explicit open hands off')
  assert.equal(delegated, 1)
  assert.equal(coordinator.claims.size, 0)
  await flush()
  assert.notEqual(helper.dismissed.length, 0)
  finishUi({ answers: [{ id: 'port', selected: [], custom: 'from ui' }] })
  assert.equal((await pending).answers[0].custom, 'from ui')
})

test('after display the card stays claimed until action, explicit open, or expiry', async () => {
  const helper = new FakeHelper()
  let queries = 0
  helper.isDshForeground = async () => { queries += 1; return queries > 1 }
  const { coordinator, center, intervals } = setup({ helper })
  let delegated = 0
  const pending = coordinator.tryQuestion(ordinaryQuestion(), () => { delegated += 1; return Promise.resolve({}) }, center)
  await flush()
  assert.equal(queries, 1, 'only the arrival-time foreground check runs')
  assert.equal(coordinator.claims.size, 1)
  assert.equal(intervals.size, 0)
  helper.fg = true
  await flush()
  assert.equal(delegated, 0)
  assert.equal(helper.emit({ id: 'id-1', action: 'submit', input: '直接用卡片回复' }), true)
  assert.equal((await pending).answers[0].custom, '直接用卡片回复')
  assert.equal(delegated, 0)
})

test('late compensation revoke never delays cancellation propagation', async () => {
  let finishShow
  let releaseDismiss
  const helper = new FakeHelper()
  helper.showInteractive = payload => { helper.shown.push(structuredClone(payload)); return new Promise(resolve => { finishShow = resolve }) }
  helper.dismissInteractive = tag => { helper.dismissed.push(tag); return new Promise(resolve => { releaseDismiss = resolve }) }
  const { coordinator, center } = setup({ helper })
  const ac = new AbortController()
  const pending = coordinator.tryQuestion(ordinaryQuestion({ signal: ac.signal }), () => Promise.resolve({}), center)
  await flush()
  ac.abort()
  finishShow(true)
  await assert.rejects(pending, error => error.code === 'ASK_ABORTED')
  assert.equal(typeof releaseDismiss, 'function', 'background revoke is outstanding')
  releaseDismiss()
})

test('CUA approval buttons use exact offered labels and grant only for the session', () => {
  const req = {
    agent: { id: 's' },
    questions: [{
      id: 'cua-app-access',
      question: 'Allow computer use to launch ...?',
      options: [
        { label: 'Allow for this session' },
        { label: 'Deny' },
        { label: 'Always allow' },
        { label: 'Always deny' },
      ],
      intent: {
        kind: 'approval',
        approve: 'Allow for this session',
        reject: 'Deny',
        subject: { name: '记事本' },
        display: { en: 'Allow computer use?', zh: '允许智能体自动操作此应用吗？' },
      },
    }],
  }
  const plan = planQuestionInteraction(req, { id: 'q1', sessionTitle: '整理笔记' })
  assert.equal(plan.payload.title, '需要你授权')
  assert.equal(plan.payload.kind, 'app-approval')
  assert.match(plan.payload.body, /整理笔记\n.*「记事本」.*允许只对当前会话生效/u)
  assert.deepEqual(plan.outcomes.allow, { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  assert.deepEqual(plan.outcomes.reject, { answers: [{ id: 'cua-app-access', selected: ['Deny'] }] })
  assert.equal(JSON.stringify(plan.outcomes).includes('Always allow'), false)
})

test('CUA approval with missing declared labels is not made interactive', () => {
  const plan = planQuestionInteraction({
    questions: [{ id: 'x', question: '?', options: [{ label: 'Yes' }], intent: { kind: 'approval', approve: 'Not offered', reject: 'No' } }],
  }, { id: 'q', sessionTitle: 's' })
  assert.equal(plan, null)
})

test('plan review offers the exact approval label and hands modifications to the real UI', () => {
  const plan = planQuestionInteraction({
    questions: [{
      id: 'plan-review',
      question: 'Approve this plan and leave plan mode?',
      options: [{ label: 'Approve' }, { label: 'Keep planning' }],
      intent: { kind: 'plan-review', approve: 'Approve' },
    }],
  }, { id: 'p1', sessionTitle: '迁移' })
  assert.equal(plan.payload.title, '计划等待你确认')
  assert.equal(plan.payload.kind, 'plan-review')
  assert.deepEqual(plan.payload.actions.map(action => action.id), ['approve', 'open'])
  assert.equal(plan.payload.actions[1].label, '在 DSH 中处理')
  assert.deepEqual(plan.outcomes.approve, { answers: [{ id: 'plan-review', selected: ['Approve'] }] })
  assert.equal(Object.hasOwn(plan.outcomes, 'decline'), false, 'Discuss/Keep planning is not submitted as a fabricated quick answer')
})

test('only ordinary single-select questions get a free-text input', () => {
  const plan = planQuestionInteraction(ordinaryQuestion(), { id: 'q1', sessionTitle: '配置' })
  assert.equal(plan.payload.title, '需要你回复')
  assert.equal(plan.payload.kind, 'question')
  assert.equal(plan.payload.actions.length, 0)
  assert.equal(plan.payload.input.id, 'reply')
  assert.deepEqual(resolveTypedReply(plan, { reply: '  请用 8080 端口  ' }), {
    answers: [{ id: 'port', selected: [], custom: '请用 8080 端口' }],
  })
  assert.deepEqual(resolveTypedReply(plan, '直连字符串也行'), {
    answers: [{ id: 'port', selected: [], custom: '直连字符串也行' }],
  })
  assert.equal(resolveTypedReply(plan, '   '), null)
  assert.equal(resolveTypedReply(plan, 'x'.repeat(4001)), null)
  assert.equal(resolveTypedReply(plan, 'a\u0000b'), null)

  const withOptions = planQuestionInteraction(ordinaryQuestion({
    questions: [{ id: 'mode', question: '选哪种模式？', options: [{ label: 'A' }, { label: 'B' }] }],
  }), { id: 'q2', sessionTitle: '配置' })
  assert.notEqual(withOptions, null, 'single-select custom text replaces options')
  assert.deepEqual(resolveTypedReply(withOptions, { reply: '自定义方案 C' }), {
    answers: [{ id: 'mode', selected: [], custom: '自定义方案 C' }],
  })

  assert.equal(planQuestionInteraction({ questions: [] }, { id: 'q', sessionTitle: 's' }), null)
  assert.equal(planQuestionInteraction({ questions: [{ id: 'a', question: 'q1' }, { id: 'b', question: 'q2' }] }, { id: 'q', sessionTitle: 's' }), null)
  assert.equal(planQuestionInteraction({ questions: [{ id: 'a', question: 'pick', multiSelect: true }] }, { id: 'q', sessionTitle: 's' }), null)
  assert.equal(planQuestionInteraction({ questions: [{ id: 'a', question: 'unknown intent', intent: { kind: 'something-new' } }] }, { id: 'q', sessionTitle: 's' }), null)
})

test('background approval is claimed exclusively and Allow returns allowed-once', async () => {
  const { coordinator, helper, center, intervals, logs } = setup()
  let focused = 0
  helper.focusDsh = async () => { focused += 1; return true }
  let delegated = 0
  const pending = coordinator.tryApproval(approvalRequest(), () => { delegated += 1; return Promise.resolve('rejected') }, center)
  await flush()
  assert.equal(delegated, 0, 'browser UI is deliberately not called for a claimed request')
  assert.equal(helper.shown.length, 1)
  assert.equal(helper.shown[0].id, 'id-1')
  assert.equal(helper.shown[0].actions.length, 2)
  assert.equal(helper.emit({ id: 'id-1', action: 'allow' }), true)
  assert.equal(await pending, 'allowed-once')
  await flush()
  assert.equal(focused, 0, 'acting inline does not steal focus when focusOnAction is false')
  assert.equal(delegated, 0)
  assert.equal(helper.dismissed.length, 1)
  assert.equal(helper.emit({ id: 'id-1', action: 'reject' }), false, 'second/stale action is ignored')
  assert.ok(logs.some(line => line.includes('ignoring stale activation')))
})

test('two concurrent auto-review cards confirm only their own committed DSH audit outcomes', async () => {
  const { coordinator, helper, center } = setup()
  const session = { id: 's' }
  const agent = { id: session.id, session }
  const send = (type, data, target = session) => coordinator.observeApproval(target, { type, data })
  const reason = 'Auto review denied tool "demo": offline'
  const request = n => approvalRequest({ agent, callId: 'call-' + n, reason, toolName: 'demo' })
  for (const n of [1, 2]) send('approval/asked', { id: String(n), ...request(n) })
  const delegate = () => assert.fail('no secondary UI should receive a settled card')
  const first = coordinator.tryApproval(request(1), delegate, center)
  const second = coordinator.tryApproval(request(2), delegate, center)
  await flush()
  const acks = []
  assert(coordinator.onActivation({ id: 'id-2', action: 'reject' }, v => acks.push([2, v])))
  assert(coordinator.onActivation({ id: 'id-1', action: 'allow' }, v => acks.push([1, v])))
  assert.deepEqual(await Promise.all([first, second]), ['allowed-once', 'rejected'])
  assert.equal(helper.shown[0].kind, 'auto-review-approval')
  assert.deepEqual(acks, [], 'the click alone does not confirm an approval')
  send('approval/decided', { id: '2', outcome: 'rejected' }, { id: 's' })
  send('approval/decided', { id: 'other', outcome: 'allowed-once' })
  assert.deepEqual(acks, [])
  send('approval/decided', { id: '2', outcome: 'rejected' })
  send('approval/decided', { id: '2', outcome: 'rejected' })
  send('approval/decided', { id: '1', outcome: 'cancelled' })
  assert.deepEqual(acks, [[2, 'accepted'], [1, 'stale']])
  assert.equal(coordinator.approvalAudits.has(session), false)
  coordinator.dispose()
})

test('missing, ambiguous, or ended audit requests never produce a successful receipt', async () => {
  for (const n of [0, 1, 2]) {
    const { coordinator, center } = setup()
    const session = { id: 's' }
    const req = approvalRequest({ agent: { id: 's', session } })
    for (let id = 0; id < n; id++) {
      coordinator.observeApproval(session, { type: 'approval/asked', data: { ...req, id: String(id) } })
    }
    const pending = coordinator.tryApproval(req, () => assert.fail(), center)
    await flush()
    const acks = []
    coordinator.onActivation({ id: 'id-1', action: 'allow' }, v => acks.push(v))
    assert.equal(await pending, 'allowed-once')
    if (n === 1) coordinator.observeApproval(session, { type: 'turn/end' })
    coordinator.observeApproval(session, { type: 'approval/decided', data: { id: '0', outcome: 'allowed-once' } })
    assert.deepEqual(acks, [])
    coordinator.dispose()
  }
})

test('disposing while the foreground check is in flight cannot leave an orphan approval or question', async () => {
  const { coordinator, helper, center } = setup()
  const approval = coordinator.tryApproval(approvalRequest(), () => assert.fail(), center)
  const question = coordinator.tryQuestion(ordinaryQuestion(), () => assert.fail(), center)
  coordinator.dispose()
  assert.deepEqual(await Promise.all([approval, question]), [null, null])
  assert.equal(coordinator.claims.size, 0)
  assert.equal(helper.shown.length, 0)
})

test('foreground requests keep the ordinary DSH UI and schedule only the passive toast', async () => {
  const { coordinator, helper, center } = setup({ helper: new FakeHelper({ foreground: true }) })
  const result = await coordinator.tryApproval(approvalRequest(), () => Promise.resolve('allowed-once'), center)
  assert.equal(result, null)
  assert.equal(helper.shown.length, 0)
})

test('helper unavailable or interactive disabled never claims requests', async () => {
  const helper = new FakeHelper()
  helper.available = () => false
  const first = setup({ helper })
  assert.equal(await first.coordinator.tryApproval(approvalRequest(), () => Promise.resolve('allowed-once'), first.center), null)
  assert.equal(helper.shown.length, 0)

  const second = setup({ config: { interactive: false } })
  assert.equal(await second.coordinator.tryQuestion(ordinaryQuestion(), () => Promise.resolve({}), second.center), null)
  assert.equal(second.helper.shown.length, 0)

  const third = setup({ config: { interactiveBackend: 'off' } })
  assert.equal(third.coordinator.helperReady(), false)
  assert.equal(await third.coordinator.tryApproval(approvalRequest(), () => Promise.resolve('allowed-once'), third.center), null)
  assert.equal(await third.coordinator.tryQuestion(ordinaryQuestion(), () => Promise.resolve({}), third.center), null)
  assert.equal(third.helper.shown.length, 0)
  assert.equal(normalizeConfig({ interactiveBackend: 'native' }).interactiveBackend, 'popup', 'unsupported native backend is not selected')
})

test('notification text reply is trimmed and returns the DSH custom answer', async () => {
  const { coordinator, helper, center } = setup()
  const pending = coordinator.tryQuestion(ordinaryQuestion(), () => Promise.resolve({ sentinel: 'ui' }), center)
  await flush()
  assert.equal(helper.shown[0].title, '需要你回复')
  assert.equal(helper.shown[0].input.id, 'reply')
  assert.equal(helper.emit({ id: 'id-1', action: 'submit', input: '  用 8080  ' }), true)
  assert.deepEqual(await pending, { answers: [{ id: 'port', selected: [], custom: '用 8080' }] })
})

test('empty input is ignored without consuming the pending question', async () => {
  const { coordinator, helper, center } = setup()
  const pending = coordinator.tryQuestion(ordinaryQuestion(), () => Promise.resolve({}), center)
  await flush()
  assert.equal(helper.emit({ id: 'id-1', action: 'reply', input: '   ' }), false)
  assert.equal(coordinator.claims.size, 1)
  assert.equal(helper.dismissed.length, 0)
  helper.emit({ id: 'id-1', action: 'submit', input: '好的' })
  assert.equal((await pending).answers[0].custom, '好的')
})

test('CUA approval and plan-review actions return the exact structured labels', async () => {
  const cua = {
    agent: { id: 's' },
    questions: [{
      id: 'cua-app-access',
      question: 'Allow?',
      options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
      intent: { kind: 'approval', approve: 'Allow for this session', reject: 'Deny' },
    }],
  }
  const first = setup()
  const pendingCua = first.coordinator.tryQuestion(cua, () => Promise.resolve({ sentinel: 'ui' }), first.center)
  await flush()
  assert.equal(first.helper.shown[0].title, '需要你授权')
  assert.equal(first.helper.emit({ id: 'id-1', action: 'allow' }), true)
  assert.deepEqual(await pendingCua, { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })

  const second = setup()
  const pendingPlan = second.coordinator.tryQuestion({
    agent: { id: 's' },
    questions: [{
      id: 'plan-review', question: 'Approve this plan?', options: [{ label: 'Approve' }, { label: 'Keep planning' }],
      intent: { kind: 'plan-review', approve: 'Approve' },
    }],
  }, () => Promise.resolve({ sentinel: 'ui' }), second.center)
  await flush()
  assert.equal(second.helper.shown[0].title, '计划等待你确认')
  assert.equal(second.helper.emit({ id: 'id-1', action: 'approve' }), true)
  assert.deepEqual(await pendingPlan, { answers: [{ id: 'plan-review', selected: ['Approve'] }] })
})

test('multiple-question batches remain with the normal DSH UI', async () => {
  const { coordinator, helper, center } = setup()
  const result = await coordinator.tryQuestion({ questions: [{ id: 'a', question: 'A?' }, { id: 'b', question: 'B?' }] }, () => Promise.resolve({ ui: true }), center)
  assert.equal(result, null)
  assert.equal(helper.shown.length, 0)
})

test('opening the toast hands the intact pending request to the DSH UI', async () => {
  const { coordinator, helper, center } = setup()
  let finishUi
  let delegated = 0
  const pending = coordinator.tryApproval(approvalRequest(), () => {
    delegated += 1
    return new Promise(resolve => { finishUi = resolve })
  }, center)
  await flush()
  assert.equal(helper.emit({ id: 'id-1', action: 'open' }), true)
  assert.equal(delegated, 1)
  assert.equal(coordinator.claims.size, 0)
  assert.equal(helper.emit({ id: 'id-1', action: 'allow' }), false, 'late toast click no longer decides')
  finishUi('rejected')
  assert.equal(await pending, 'rejected', 'the result comes from the real UI after handoff')
})

test('a Windows body click reported as a null/absent action hands off rather than deciding', async () => {
  for (const action of [null, undefined, '']) {
    const { coordinator, helper, center } = setup()
    let finishUi
    let delegated = 0
    let focused = 0
    helper.focusDsh = async () => { focused += 1; return true }
    const pending = coordinator.tryApproval(approvalRequest(), () => { delegated += 1; return new Promise(resolve => { finishUi = resolve }) }, center)
    await flush()
    assert.equal(helper.emit({ id: 'id-1', action }), true)
    await flush()
    assert.equal(delegated, 1)
    assert.equal(focused, 1)
    assert.equal(coordinator.claims.size, 0)
    finishUi('allowed-once')
    assert.equal(await pending, 'allowed-once')
  }
})

test('returning to DSH keeps the card; closing or expiry is the only automatic handoff', async () => {
  const second = setup()
  let finishSecond
  let delegatedSecond = 0
  const pendingSecond = second.coordinator.tryQuestion(ordinaryQuestion(), () => {
    delegatedSecond += 1
    return new Promise(resolve => { finishSecond = resolve })
  }, second.center)
  await flush()
  second.helper.fg = true
  await flush()
  assert.equal(delegatedSecond, 0)
  assert.equal(second.coordinator.claims.size, 1)
  assert.equal(second.intervals.size, 0)
  assert.equal(second.helper.emit({ id: 'id-1', action: 'expire' }), true)
  assert.equal(delegatedSecond, 1)
  await flush()
  assert.notEqual(second.helper.dismissed.length, 0)
  finishSecond({ answers: [{ id: 'port', selected: ['8080'] }] })
  assert.deepEqual(await pendingSecond, { answers: [{ id: 'port', selected: ['8080'] }] })
})

test('aborting a claimed timed question rejects with ASK_ABORTED and removes its toast', async () => {
  const { coordinator, helper, center, intervals } = setup()
  const ac = new AbortController()
  const pending = coordinator.tryQuestion(ordinaryQuestion({ signal: ac.signal, wait: { callId: 'call-1', timed: true } }), () => Promise.resolve({}), center)
  await flush()
  assert.equal(helper.shown.length, 1)
  ac.abort()
  await assert.rejects(pending, error => error.name === 'UserQuestionError' && error.code === 'ASK_ABORTED')
  assert.equal(helper.dismissed.length, 1)
  assert.equal(intervals.size, 0)
})

test('an already aborted question is left to the normal Host/UI path', async () => {
  const { coordinator, helper, center } = setup()
  const ac = new AbortController()
  ac.abort()
  const result = await coordinator.tryQuestion(ordinaryQuestion({ signal: ac.signal }), () => Promise.resolve({}), center)
  assert.equal(result, null)
  assert.equal(helper.shown.length, 0)
})

test('a failed actionable send gives the request back to DSH instead of swallowing it', async () => {
  const { coordinator, helper, center } = setup({ helper: new FakeHelper({ showResult: false }) })
  let delegated = 0
  const result = await coordinator.tryApproval(approvalRequest(), () => { delegated += 1; return Promise.resolve('allowed-once') }, center)
  assert.equal(delegated, 1)
  assert.equal(result, 'allowed-once')
  assert.equal(helper.dismissed.length, 1)
})

test('disposing the plugin hands claimed requests back to the UI', async () => {
  const { coordinator, helper, center, intervals } = setup()
  let finishUi
  let delegated = 0
  const pending = coordinator.tryApproval(approvalRequest(), () => {
    delegated += 1
    return new Promise(resolve => { finishUi = resolve })
  }, center)
  await flush()
  coordinator.dispose()
  assert.equal(delegated, 1)
  assert.equal(intervals.size, 0)
  assert.equal(helper.listeners.size, 0)
  finishUi('rejected')
  assert.equal(await pending, 'rejected')
  assert.equal(Boolean(helper.emit({ id: 'id-1', action: 'allow' })), false)
})

test('auto-review approval menu explicitly marks review trust and passes it to the always rule', async () => {
  const automaticReq = approvalRequest({ reason: 'Auto review denied tool "pwsh": contact outside workspace' })
  const plan = planApprovalInteraction(automaticReq, { id: 'auto-plan', sessionTitle: '测试' })
  const menu = Object.fromEntries(plan.payload.menuActions.map(item => [item.id, item.label]))
  assert.match(menu['allow-session-tool'], /含自动审查/)
  assert.match(menu['allow-always-tool'], /含自动审查/)

  let alwaysArgs = null
  let sessionArgs = null
  const helper = new FakeHelper({ foreground: false })
  const coordinator = new InteractiveCoordinator({
    config: normalizeConfig({ focusOnAction: false }),
    helper,
    onAllowAlwaysTool: (...args) => { alwaysArgs = args },
    onAllowSessionTool: (...args) => { sessionArgs = args },
    randomId: () => 'id-auto',
  })
  const pending = coordinator.tryApproval(automaticReq, () => Promise.resolve('rejected'), { titleOf: () => '测试' })
  await flush()
  assert.equal(helper.emit({ id: 'id-auto', action: 'allow-always-tool' }), true)
  assert.equal(await pending, 'allowed-once')
  assert.deepEqual(alwaysArgs, ['pwsh', true])
  assert.equal(sessionArgs, null)
})
