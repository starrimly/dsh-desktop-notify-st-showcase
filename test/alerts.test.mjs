import test from 'node:test'
import assert from 'node:assert/strict'
import { AlertCenter, RETRY_PROMPT } from '../lib/alerts.js'
import { NavigationQueue } from '../lib/navigation.js'

const flush = async (rounds = 5) => { for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve)) }

function setup(overrides = {}) {
  const shown = []
  let listener
  const bridge = {
    available: () => true,
    onActivation(fn) { listener = fn; return () => { listener = undefined } },
    async showInteractive(payload) { shown.push(structuredClone(payload)); return true },
    async focusDsh() { events.focused += 1; return true },
  }
  const events = { navigated: [], replied: [], focused: 0, logs: [] }
  let clock = 1000
  const navigation = new NavigationQueue({ now: () => clock, ttlMs: 500, epoch: 'test-epoch' })
  let id = 0
  const alerts = new AlertCenter({
    bridge,
    log: message => events.logs.push(message),
    navigate: sessionId => { navigation.request(sessionId) },
    focus: () => bridge.focusDsh(),
    canReply: sessionId => sessionId === 'session-live',
    reply: async (sessionId, text) => { events.replied.push({ sessionId, text }) },
    randomId: () => `alert-${++id}`,
    ...overrides,
  })
  return { alerts, bridge, shown, navigation, events, activate: event => listener(event), advance: ms => { clock += ms }, listener: () => listener }
}

test('navigation mailbox is one-slot, expiring, acknowledged by renderer sequence', () => {
  let now = 0
  const q = new NavigationQueue({ now: () => now, ttlMs: 500, epoch: 'epoch-a' })
  assert.deepEqual(q.poll(0), { epoch: 'epoch-a', seq: 0, sessionId: null })
  assert.equal(q.request('session-a'), 1)
  assert.deepEqual(q.poll(0), { epoch: 'epoch-a', seq: 1, sessionId: 'session-a' })
  assert.deepEqual(q.poll(0), { epoch: 'epoch-a', seq: 1, sessionId: 'session-a' }, 'unacknowledged command repeats')
  assert.deepEqual(q.poll(1, 'epoch-a'), { epoch: 'epoch-a', seq: 1, sessionId: null })
  assert.deepEqual(q.poll(1, 'epoch-a'), { epoch: 'epoch-a', seq: 1, sessionId: null }, 'ack clears pending command')

  assert.equal(q.request('session-b'), 2)
  assert.equal(q.request('session-c'), 3)
  assert.deepEqual(q.poll(1, 'epoch-a'), { epoch: 'epoch-a', seq: 3, sessionId: 'session-c' }, 'new request supersedes old')
  now += 600
  assert.deepEqual(q.poll(1, 'epoch-a'), { epoch: 'epoch-a', seq: 3, sessionId: null }, 'expired command is dropped')
  assert.equal(q.request(''), 0)

  const reloaded = new NavigationQueue({ epoch: 'epoch-b' })
  reloaded.request('session-new-host')
  assert.deepEqual(reloaded.poll(0), { epoch: 'epoch-b', seq: 1, sessionId: 'session-new-host' }, 'fresh epoch lets renderer reset its old sequence')
})

test('completed reminders default to pure clickable notifications and opt into quick reply via config', async () => {
  const pure = setup()
  const toast = { kind: 'completed', title: '任务已完成', body: '修复登录\n已经通过测试。', sessionId: 'session-live' }
  assert.equal(pure.alerts.handles(toast), true)
  assert.equal(await pure.alerts.show(toast), true)
  assert.equal(pure.shown.length, 1)
  assert.equal(pure.shown[0].kind, 'completed')
  assert.equal(pure.shown[0].title, '任务已完成')
  assert.equal(pure.shown[0].body, toast.body)
  assert.equal('input' in pure.shown[0], false)
  assert.deepEqual(pure.shown[0].actions, [])

  const withInput = setup({ getConfig: () => ({ inputForCompleted: true, inputForErrors: false }) })
  assert.equal(await withInput.alerts.show(toast), true)
  assert.deepEqual(withInput.shown[0].input, { placeholder: '回复这条会话…', button: '发送' })
  withInput.activate({ schema: 2, type: 'popup-action', id: 'alert-1', action: 'submit', input: '  继续处理剩余部分  ' })
  await flush()
  assert.deepEqual(withInput.events.replied, [{ sessionId: 'session-live', text: '继续处理剩余部分' }])
  assert.equal(withInput.events.focused, 0, 'inline quick reply keeps current app focus by default')
  assert.deepEqual(withInput.alerts.pending.size, 0)
})

test('tapping an informational reminder only navigates to its exact session', async () => {
  const { alerts, activate, events, navigation } = setup()
  await alerts.show({ kind: 'error', title: '任务出错', body: '网络异常', sessionId: 'session-live' })
  activate({ schema: 2, type: 'popup-action', id: 'alert-1', action: 'open' })
  await flush()
  assert.deepEqual(events.replied, [])
  assert.equal(events.focused, 1)
  assert.deepEqual(navigation.poll(0), { epoch: 'test-epoch', seq: 1, sessionId: 'session-live' })
})

test('auto-review failure and reconnect alerts offer tailored native buttons without forced input', async () => {
  const { alerts, shown, activate, events } = setup()
  await alerts.show({ kind: 'auto-review-failed', title: '自动审查失败', body: 'dsh-vps-Sh\n自动审查没能给出结论，工具「timeline_tree」没有执行。', sessionId: 'session-live' })
  assert.deepEqual(shown[0].actions, [
    { id: 'open', label: '打开对话', style: 'default' },
    { id: 'retry', label: '重试审查', style: 'primary' },
  ])
  assert.equal('input' in shown[0], false)
  activate({ schema: 2, type: 'popup-action', id: 'alert-1', action: 'retry', input: null })
  await flush()
  assert.deepEqual(events.replied, [{ sessionId: 'session-live', text: RETRY_PROMPT }])
  assert.equal(events.focused, 0)

  await alerts.show({ kind: 'reconnect', title: '连接中断', body: '修复登录\nECONNRESET', sessionId: 'session-live' })
  assert.deepEqual(shown[1].actions, [
    { id: 'open', label: '打开对话', style: 'default' },
    { id: 'reconnect', label: '重连并继续', style: 'primary' },
  ])
  activate({ schema: 2, type: 'popup-action', id: 'alert-2', action: 'reconnect', input: null })
  await flush()
  assert.equal(events.replied.length, 2)
  assert.match(events.replied[1].text, /重新连接/u)
})

test('dismiss, expiration and unknown actions never reply or navigate', async () => {
  const { alerts, activate, events, advance, shown } = setup()
  await alerts.show({ kind: 'completed', title: '完成', body: 'done', sessionId: 'session-live' })
  activate({ id: 'alert-1', action: 'dismiss' })
  assert.equal(alerts.pending.size, 0)
  assert.deepEqual(events.replied, [])
  assert.equal(events.focused, 0)

  await alerts.show({ kind: 'completed', title: '完成', body: 'done', sessionId: 'session-live' })
  activate({ id: 'alert-2', action: 'expire' })
  await flush()
  assert.deepEqual(events.replied, [])
  assert.equal(events.focused, 0)

  await alerts.show({ kind: 'completed', title: '完成', body: 'done', sessionId: 'session-live' })
  activate({ id: 'alert-3', action: 'toString' })
  activate({ id: 'stale', action: 'open' })
  await flush()
  assert.equal(alerts.pending.has('alert-3'), true)
  assert.equal(events.focused, 0)
})

test('offline historical sessions get a clickable notice without a reply box', async () => {
  const { alerts, shown, activate, events } = setup()
  await alerts.show({ kind: 'completed', title: '完成', body: '历史记录', sessionId: 'session-old' })
  assert.equal('input' in shown[0], false)
  assert.deepEqual(shown[0].actions, [])
  activate({ id: 'alert-1', action: 'submit', input: 'should not send' })
  await flush()
  assert.deepEqual(events.replied, [])
})

test('bridge failure reports false for native fallback and clears pending map', async () => {
  const { alerts, activate } = setup()
  alerts.bridge.showInteractive = async () => false
  assert.equal(await alerts.show({ kind: 'completed', title: '完成', body: 'x', sessionId: 'session-live' }), false)
  assert.equal(alerts.pending.size, 0)
})

test('foreground cleanup dismisses idle alerts but preserves the Settings preview until explicit action', async () => {
  const { alerts, activate, events } = setup()
  await alerts.show({ kind: 'completed', title: '完成', body: 'idle', sessionId: 'session-live' })
  alerts.dismissAll()
  await flush()
  assert.equal(alerts.pending.size, 0)

  await alerts.show({ kind: 'test', title: '任务已完成', body: '__test__\n桌面提醒样式预览', sessionId: '__test__' })
  alerts.dismissAll() // focus heartbeat must not close an explicitly opened preview
  await flush()
  assert.equal(alerts.pending.size, 1)
  await activate({ id: 'alert-2', action: 'submit', input: '测试输入不会发送到真实会话' })
  await flush()
  assert.deepEqual(events.replied, [], 'preview submission never reaches an agent')
  assert.equal(alerts.pending.size, 0)

  const disposeCase = setup()
  await disposeCase.alerts.show({ kind: 'test', title: '任务已完成', body: 'preview', sessionId: '__test__' })
  disposeCase.alerts.dispose()
  await flush()
  assert.equal(disposeCase.alerts.pending.size, 0)
})

test('stale or absent epoch must not acknowledge a fresh host command', () => {
  const q = new NavigationQueue({ epoch: 'fresh' })
  q.request('target')
  assert.equal(q.poll(7, 'old').sessionId, 'target')
  assert.equal(q.poll(1, 'old').sessionId, 'target')
  assert.equal(q.poll(1, null).sessionId, 'target')
  assert.equal(q.poll(1, 'fresh').sessionId, null)
  assert.equal(q.pending, null)
})

test('settings previews exercise approvals without user sessions or lasting rules', async () => {
  const x = setup()
  for (const action of ['allow','reject']) {
    const pending = x.alerts.preview('approval')
    const card = x.shown.at(-1)
    assert.equal(card.kind, 'auto-review-approval')
    assert.equal(card.menuActions, undefined)
    assert.equal(card.sessionId, undefined)
    assert.equal(card.toolName, undefined)
    assert.deepEqual(card.actions.map(a => a.id), ['allow','reject'])
    assert.match(await x.alerts.preview('approval'), /上一张/)
    x.alerts.dismissAll()
    const ack = []
    const event = { id: card.id, action }
    x.listener()(event, value => ack.push(value))
    x.listener()(event, value => ack.push(value))
    assert.deepEqual(ack, ['accepted'])
    assert.match(await pending, action === 'allow' ? /允许/ : /拒绝/)
  }
  assert.equal(x.alerts.pending.size, 0)
  assert.deepEqual(x.events.replied, [])
  assert.equal(x.navigation.pending, null)
  assert.equal(x.events.focused, 0)
  x.alerts.dispose()
})

test('preview questions never send or echo input, even on early exit', async () => {
  const x = setup()
  const pending = x.alerts.preview('question')
  const card = x.shown.at(-1)
  assert.ok(card.input)
  x.activate({id:card.id, action:'submit', input:'never echo this'})
  const label = await pending
  assert.match(label,/模拟回复/)
  assert.doesNotMatch(label,/never echo this/)
  assert.deepEqual(x.events.replied, [])
  const other = x.alerts.preview('question')
  x.activate({id:x.shown.at(-1).id, action:'dismiss', synthetic:true})
  assert.match(await other,/提前退出/)
  const unloaded = x.alerts.preview('approval')
  x.alerts.dispose()
  assert.match(await unloaded,/停止预览/)
  assert.equal(x.alerts.pending.size, 0)
})

test('invalid and unavailable previews fail closed', async () => {
  const x = setup()
  await assert.rejects(x.alerts.preview('allow-always-tool'),/未知/)
  x.bridge.showInteractive = async () => false
  assert.match(await x.alerts.preview('approval'), /未启动/)
  assert.equal(x.alerts.pending.size, 0)
  assert.deepEqual(x.shown,[])
  x.alerts.dispose()
})
