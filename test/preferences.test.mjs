import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NotificationCenter, normalizeConfig } from '../lib/core.js'
import { PreferencesStore } from '../lib/preferences.js'
import { PopupBridge } from '../lib/popup-bridge.js'
import { AlertCenter } from '../lib/alerts.js'
import { InteractiveCoordinator, planQuestionInteraction } from '../lib/interactive.js'
import { NavigationQueue } from '../lib/navigation.js'

const flush = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-notify-prefs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('preferences store persists atomically, recovers from corrupt JSON, and enforces auto-approve boundaries', (t) => {
  const dir = scratch(t)
  const file = join(dir, 'prefs.json')
  writeFileSync(file, '{corrupt json', 'utf8')

  const logs = []
  const store = new PreferencesStore({ baseConfig: { prefsFile: file }, log: m => logs.push(m) })
  assert.equal(store.get().onlyWhenUnfocused, true)
  assert.equal(store.get().focusOnAction, false)
  assert.ok(logs.some(l => l.includes('preferences load ignored')))

  store.patch({ compactMaxLines: 5, inputForCompleted: false, infoTimeoutMs: 18000 })
  store.addGlobalAutoApprove('read_file')
  store.muteSession('session-muted')
  store.addSessionAutoApprove('session-a', 'pwsh')

  assert.equal(store.shouldAutoApprove({ sessionId: 'session-a', toolName: 'pwsh', isAutoReview: true }), true, 'explicit session rule covers that session')
  assert.equal(store.shouldAutoApprove({ sessionId: 'session-b', toolName: 'pwsh', isAutoReview: false }), false)
  assert.equal(store.shouldAutoApprove({ sessionId: 'session-b', toolName: 'READ_FILE', isAutoReview: false }), true)
  assert.equal(store.shouldAutoApprove({ sessionId: 'session-b', toolName: 'read_file', isAutoReview: true }), false, 'global rule does not bypass auto-review by default')

  // Choosing "始终自动允许（含自动审查）" from a review prompt opts in only
  // that tool; normal global rules remain non-review-approving.
  store.addGlobalAutoApprove('pwsh', { allowAutoReview: true })
  assert.equal(store.shouldAutoApprove({ sessionId: 'other', toolName: 'pwsh', isAutoReview: true }), true)
  assert.equal(store.shouldAutoApprove({ sessionId: 'other', toolName: 'BASH', isAutoReview: true }), false)
  assert.equal(store.shouldAutoApprove({ sessionId: 'other', toolName: 'pwsh', isAutoReview: false }), true)
  store.removeGlobalAutoApprove('pwsh')
  assert.equal(store.shouldAutoApprove({ sessionId: 'other', toolName: 'pwsh', isAutoReview: true }), false)

  store.patch({ autoApproveAutoReview: true })
  assert.equal(store.shouldAutoApprove({ sessionId: 'session-b', toolName: 'read_file', isAutoReview: true }), true)
  store.patch({ autoApproveAutoReview: false })

  // Free-text wildcard additions are refused; explicit config still supports wildcard.
  const beforeWildcard = store.snapshot()
  store.addGlobalAutoApprove('*')
  assert.deepEqual(store.snapshot(), beforeWildcard)

  const reloaded = new PreferencesStore({ baseConfig: { prefsFile: file } })
  assert.equal(reloaded.get().compactMaxLines, 5)
  assert.equal(reloaded.get().inputForCompleted, false)
  assert.equal(reloaded.get().infoTimeoutMs, 18000)
  assert.equal(reloaded.isSessionMuted('session-muted'), true)
  assert.deepEqual(reloaded.get().autoApproveTools, ['read_file'])
  // Session rules are intentionally temporary in-memory only.
  assert.equal(reloaded.shouldAutoApprove({ sessionId: 'session-a', toolName: 'pwsh', isAutoReview: false }), false)

  const standalone = new PreferencesStore({ baseConfig: { prefsFile: join(dir, 'review.json') } })
  standalone.addGlobalAutoApprove('pwsh', { allowAutoReview: true })
  standalone.patch({ compactMaxLines: 7 })
  assert.equal(standalone.get().compactMaxLines, 7)
  const standaloneReloaded = new PreferencesStore({ baseConfig: { prefsFile: join(dir, 'review.json') } })
  assert.deepEqual(standaloneReloaded.get().autoApproveTools, ['pwsh'])
  assert.deepEqual(standaloneReloaded.get().autoReviewAutoApproveTools, ['pwsh'])
  assert.equal(standaloneReloaded.shouldAutoApprove({ toolName: 'pwsh', isAutoReview: true }), true)
  standaloneReloaded.removeGlobalAutoApprove('pwsh')
  assert.deepEqual(standaloneReloaded.get().autoReviewAutoApproveTools, [])
  assert.equal(standaloneReloaded.shouldAutoApprove({ toolName: 'pwsh', isAutoReview: true }), false)

  reloaded.unmuteSession('session-muted')
  assert.equal(reloaded.isSessionMuted('session-muted'), false)
  reloaded.removeGlobalAutoApprove('read_file')
  assert.deepEqual(reloaded.get().autoApproveTools, [])
})

test('PopupBridge allows open, mute-session, open-settings, option:*, and set-preset:* and allocates vertical slots', async (t) => {
  const dir = scratch(t)
  const children = []
  const spawned = []
  const bridge = new PopupBridge({
    config: normalizeConfig({ popupRenderer: 'wpf' }),
    spoolPath: join(dir, 'inbox', 'results.jsonl'),
    pollMs: 100_000,
    spawnImpl: (_cmd, args) => {
      const child = new EventEmitter()
      child.kill = () => {}
      children.push(child)
      const idx = args.indexOf('-PayloadBase64')
      spawned.push(JSON.parse(Buffer.from(args[idx + 1], 'base64').toString('utf8')))
      queueMicrotask(() => child.emit('spawn'))
      return child
    },
  })
  t.after(() => bridge.dispose())

  const events = []
  bridge.onActivation(e => events.push(e))

  await bridge.showInteractive({
    id: 'n1',
    tag: 'tag-n1',
    title: '完成',
    sessionTitle: '会话 1',
    detail: '详情',
    body: '会话 1\n详情',
    actions: [{ id: 'option:0', label: 'A', style: 'option' }],
    menuActions: [
      { id: 'open', label: '打开' },
      { id: 'allow-session-tool', label: '本会话自动允许' },
      { id: 'set-preset:auto', label: '切换 Auto' },
    ],
  })
  await bridge.showInteractive({
    id: 'n2',
    tag: 'tag-n2',
    title: '完成 2',
    body: '会话 2\n详情 2',
    actions: [],
  })

  assert.equal(spawned[0].slotIndex, 0)
  assert.equal(spawned[1].slotIndex, 1)

  const inbox1 = bridge.receipts.get('n1').path
  const { nonce, tag } = spawned[0]
  appendFileSync(inbox1, JSON.stringify({ schema: 2, type: 'popup-action', id: 'n1', tag, nonce, action: 'open' }) + '\n')
  bridge.poll()
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'open')
  assert.equal(existsSync(inbox1), false)

  // Slot 0 should now be freed for the next notification.
  await bridge.showInteractive({ id: 'n3', tag: 'tag-n3', title: '完成 3', body: '会话 3\n详情 3', actions: [] })
  assert.equal(spawned[2].slotIndex, 0)
})

test('dual-signal foreground detection falls back to recent clientFocus when helper fails', async (t) => {
  const dir = scratch(t)
  const bridge = new PopupBridge({
    config: normalizeConfig(),
    spoolPath: join(dir, 'inbox', 'results.jsonl'),
    foregroundHelperPath: 'D:\\missing\\dsh-window.exe',
  })
  t.after(() => bridge.dispose())

  // No helper and no client focus yet -> conservative true (foreground)
  assert.equal(await bridge.isDshForeground(), true)

  // Client reports user switched away -> accurate false!
  assert.equal(bridge.reportClientFocus(false), null)
  assert.equal(bridge.reportClientFocus(false), false)
  assert.equal(await bridge.isDshForeground(), false)

  // Client reports user switched back -> true
  assert.equal(bridge.reportClientFocus(true), false)
  assert.equal(bridge.reportClientFocus(true), true, 'heartbeat while already focused is not a new focus transition')
  assert.equal(await bridge.isDshForeground(), true)
})

test('AlertCenter respects inputForCompleted / inputForErrors, handles open/mute/settings, and suppresses inside foreground', async (t) => {
  const dir = scratch(t)
  const store = new PreferencesStore({ baseConfig: { prefsFile: join(dir, 'p.json'), inputForCompleted: false, inputForErrors: true } })
  const shown = []
  const dismissed = []
  let listener
  const bridge = {
    available: () => true,
    onActivation: fn => { listener = fn; return () => {} },
    async showInteractive(p) { shown.push(p); return true },
    async dismissInteractive(tag) { dismissed.push(tag) },
    async focusDsh() { focusCount += 1; return true },
  }
  let focusCount = 0
  let settingsOpened = 0
  const nav = new NavigationQueue({ epoch: 'e1' })
  const alerts = new AlertCenter({
    bridge,
    getConfig: () => store.get(),
    canReply: () => true,
    navigate: sid => nav.request(sid),
    focus: () => bridge.focusDsh(),
    onMuteSession: sid => store.muteSession(sid),
    onOpenSettings: () => { settingsOpened += 1; nav.requestSettings() },
    randomId: (() => { let i = 0; return () => `a-${++i}` })(),
  })

  await alerts.show({ kind: 'completed', title: '任务已完成', sessionTitle: '会话', detail: 'ok', body: '会话\nok', sessionId: 's1' })
  assert.equal('input' in shown[0], false, 'inputForCompleted=false omits reply box')

  await alerts.show({ kind: 'error', title: '任务出错', sessionTitle: '会话', detail: 'err', body: '会话\nerr', sessionId: 's1' })
  assert.ok(shown[1].input, 'inputForErrors=true keeps reply box')

  await alerts.onActivation({ id: 'a-1', action: 'mute-session' })
  assert.equal(store.isSessionMuted('s1'), true)

  await alerts.onActivation({ id: 'a-2', action: 'open-settings' })
  assert.equal(settingsOpened, 1)
  assert.equal(nav.poll(0).action, 'open-settings')

  await alerts.show({ kind: 'completed', title: '任务已完成', sessionTitle: '会话 2', detail: 'done', body: '会话 2\ndone', sessionId: 's2' })
  alerts.dismissAll()
  await flush()
  assert.equal(dismissed.length, 1)
  assert.equal(alerts.pending.size, 0)

  // Foreground suppression in NotificationCenter + transport
  let nativeCalled = 0
  const center = new NotificationCenter({
    config: store.get(),
    getConfig: () => store.get(),
    shouldSuppress: toast => !store.get().enabled || store.isSessionMuted(toast?.sessionId),
    transport: {
      async show(toast) {
        if (store.get().onlyWhenUnfocused) return true
        nativeCalled += 1
        return true
      },
    },
  })
  center.onSessionEvent({ id: 's1', header: {} }, { type: 'tool/result', data: { error: { code: 'AUTO_REVIEW_FAILED' } } })
  await flush()
  assert.equal(nativeCalled, 0)
})

test('single-select questions with 1-4 options render option buttons and resolve exact labels', async () => {
  const req = {
    agent: { id: 's-q' },
    questions: [{
      id: 'env',
      question: '选择目标环境',
      options: [
        { label: 'Staging', description: '预发布环境' },
        { label: 'Production', description: '生产环境' },
      ],
    }],
  }
  const plan = planQuestionInteraction(req, { id: 'q-opt', sessionTitle: '部署', inputForQuestions: true })
  assert.equal(plan.payload.actions.length, 2)
  assert.equal(plan.payload.actions[0].id, 'option:0')
  assert.equal(plan.payload.actions[0].style, 'option')
  assert.ok(plan.payload.input)
  assert.deepEqual(plan.outcomes['option:1'], { answers: [{ id: 'env', selected: ['Production'] }] })

  const noInput = planQuestionInteraction(req, { id: 'q-opt2', sessionTitle: '部署', inputForQuestions: false })
  assert.equal('input' in noInput.payload, false, 'disabling inputForQuestions hides custom box when options exist')
})

test('InteractiveCoordinator handles allow-session-tool, allow-always-tool, and open-settings cleanly', async () => {
  const sessionAdded = []
  const globalAdded = []
  let settingsOpened = 0
  let listener
  const helper = {
    available: () => true,
    isDshForeground: async () => false,
    showInteractive: async () => true,
    dismissInteractive: async () => {},
    focusDsh: async () => true,
    onActivation: fn => { listener = fn; return () => {} },
  }
  const coord = new InteractiveCoordinator({
    config: normalizeConfig(),
    helper,
    onAllowSessionTool: (sid, tool) => sessionAdded.push({ sid, tool }),
    onAllowAlwaysTool: tool => globalAdded.push(tool),
    onOpenSettings: () => { settingsOpened += 1 },
    randomId: (() => { let i = 0; return () => `c-${++i}` })(),
  })

  const p1 = coord.tryApproval({ agent: { id: 's1' }, toolName: 'pwsh', reason: 'run' }, () => Promise.resolve('rejected'), { titleOf: () => 't' })
  await flush()
  assert.equal(listener({ id: 'c-1', action: 'allow-session-tool' }), true)
  assert.equal(await p1, 'allowed-once')
  assert.deepEqual(sessionAdded, [{ sid: 's1', tool: 'pwsh' }])

  const p2 = coord.tryApproval({ agent: { id: 's1' }, toolName: 'bash', reason: 'run' }, () => Promise.resolve('rejected'), { titleOf: () => 't' })
  await flush()
  assert.equal(listener({ id: 'c-2', action: 'allow-always-tool' }), true)
  assert.equal(await p2, 'allowed-once')
  assert.deepEqual(globalAdded, ['bash'])

  let delegated = 0
  const p3 = coord.tryApproval({ agent: { id: 's1' }, toolName: 'write', reason: 'run' }, () => { delegated += 1; return Promise.resolve('rejected') }, { titleOf: () => 't' })
  await flush()
  assert.equal(listener({ id: 'c-3', action: 'open-settings' }), true)
  assert.equal(settingsOpened, 1)
  assert.equal(delegated, 1)
  assert.equal(await p3, 'rejected')
})

test('a write error is visible and clears after a successful save', t=>{
  const dir=scratch(t)
  const blocked=join(dir,'file')
  writeFileSync(blocked,'not a directory')
  const store=new PreferencesStore({filePath:join(blocked,'prefs.json')})
  assert.equal(store.patch({enabled:false}).saveFailed,true)
  assert.equal(store.get().enabled,false)
  store.filePath=join(dir,'good.json')
  assert.equal(store.patch({enabled:false}).saveFailed,false)
  assert.equal(new PreferencesStore({filePath:store.filePath}).get().enabled,false)
})
