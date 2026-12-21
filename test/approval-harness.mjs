// Isolated, read-only integration with the installed DSH Cordis and approval
// service. No app profile, tools, model, or gateway. --card opens WinUI.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import * as plugin from '../index.js'
import { PopupBridge } from '../lib/popup-bridge.js'

const ai = join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai')
const load = name => import(pathToFileURL(join(ai, name, 'lib/index.js')))
const { Context } = await load('cordis')
const { ApprovalService } = await load('dsh-user-approval')
const live = process.argv.includes('--card')
const testWindow = process.argv.includes('--test-window')
const legacy = process.argv.includes('--legacy-card')
assert(live || (!testWindow && !legacy))
const fileMode = process.argv.includes('--file')
const dotnet = process.argv.includes('--dotnet')
assert(Number(live) + Number(fileMode) + Number(dotnet) <= 1, 'choose one transport')
const choices = process.argv.slice(2).filter(item => !['--card','--file','--dotnet','--test-window','--legacy-card'].includes(item))
if (!choices.length) choices.push('allow', 'reject')
for (const choice of choices) assert(['allow', 'reject', 'dismiss'].includes(choice))

const scratch = mkdtempSync(join(tmpdir(), 'dsh-notify-audit-'))
const ctx = new Context()
ctx.provide('agents', new Map())
let delegated = 0
ctx.on('approval/request', async () => { delegated++; return 'unavailable' })
const audit = []
const session = {
  id: 'offline-card-test',
  snapshotEvents: () => [{ type: 'session/title', data: { title: '仅测试 · 不执行任何操作' } }],
  append(type, data) {
    audit.push({ type, data })
    ctx.emit('session/event', session, { type, data })
  },
}
const agent = { id: session.id, session }
const service = Object.create(ApprovalService.prototype, {
  ctx: { value: ctx },
  config: { value: { policy: 'ask' } },
  approvalStateOf: { value: () => ({ turnOpen: true }) },
})
let current
let pipeExit
// This separate, headless process emulates the wire contract only. It cannot
// read a profile, perform a tool call or send a network request.
const sender = `
  const [encoded, action] = process.argv.slice(1)
  const { schema, id, tag, nonce, ack, resultChannel } = JSON.parse(Buffer.from(encoded, 'base64'))
  if (resultChannel !== 'stdio' || !ack) throw Error('Missing pipe contract')
  const data = { schema, id, tag, nonce, type: 'popup-action', action, surface: 'winui3' }
  if (action !== 'dismiss') {
    const alarm = setTimeout(() => process.exit(3), 4500)
    let text = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => { text += chunk })
    process.stdin.on('end', () => {
      clearTimeout(alarm)
      const result = JSON.parse(text)
      if (result.nonce !== nonce || result.action !== action || result.status !== 'accepted') process.exitCode = 2
    })
  }
  process.stdout.write(JSON.stringify(data) + '\\n')
`
const show = PopupBridge.prototype.showInteractive
PopupBridge.prototype.isDshForeground = async () => false
PopupBridge.prototype.focusDsh = async () => false
PopupBridge.prototype.showInteractive = async function (payload) {
  assert.equal(payload.kind, 'auto-review-approval')
  assert.equal(audit.at(-1)?.type, 'approval/asked')
  if (live) {
    this.spawnImpl = (command, args, options) => {
      const actual = process.env.DSH_TEST_WINUI || command
      const wire = JSON.parse(Buffer.from(args[1], 'base64').toString('utf8'))
      assert.equal(wire.toolName, 'demo')
      if (legacy) {
        delete wire.resultChannel
        delete wire.ack
        args[1] = Buffer.from(JSON.stringify(wire)).toString('base64')
      }
      if (testWindow) args.push('--test-window')
      const t = Date.now()
      console.log('card begin', current, 'legacy', legacy, 'timeout', wire.timeoutMs)
      const child = spawn(actual, args, {...options, cwd: dirname(actual)})
      child.stderr?.on('data', data => {
        for (const stage of String(data).split(/\r?\n/)) {
          if (/^(CARD_STAGE |DSH_NOTIFY_ERROR:)[A-Za-z0-9_.-]+$/.test(stage))
            console.log(Date.now() - t, stage)
        }
      })
      child.once('close', code => console.log('card closed', code, Date.now() - t))
      return child
    }
  }
  if (!live) {
    this.spawnImpl = (_command, args, options) => {
      if (!fileMode) {
        const peer = dotnet
          ? [join(import.meta.dirname, 'WinUiReceipt/bin/Debug/net9.0/WinUiReceipt.dll'), '--integration']
          : ['-e', sender]
        const child = spawn(dotnet ? 'dotnet' : process.execPath, [...peer, args[1], current], {
          ...options,
          cwd: scratch,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        })
        pipeExit = new Promise(resolve => child.once('close', code => resolve(code)))
        return child
      }
      const child = new EventEmitter()
      const wire = JSON.parse(Buffer.from(args[1], 'base64').toString('utf8'))
      const { schema, id, tag, nonce } = wire
      queueMicrotask(() => {
        child.emit('spawn')
        const line = { schema, id, tag, nonce, type: 'popup-action', action: current, surface: 'winui3' }
        writeFileSync(args[3], JSON.stringify(line) + '\n', { flag: 'wx' })
      })
      return child
    }
  }
  return show.call(this, payload)
}
const fiber = ctx.plugin(plugin, {
  prefsFile: join(scratch, 'prefs.json'),
  popupSpoolPath: join(scratch, 'results.jsonl'),
  popupRenderer: 'winui3',
  focusOnAction: false,
  popupTimeoutMs: 120000,
  debug: true,
})
try {
  await fiber
  for (const choice of choices) {
    current = choice
    pipeExit = null
    const name = { allow: '允许执行', reject: '拒绝', dismiss: '关闭' }[choice]
    console.log('Expecting', choice, 'realWindow', live)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), live ? 126000 : 20000)
    const before = audit.length
    const previous = delegated
    let outcome
    try {
      outcome = await service.request({
        agent, toolName: 'demo', callId: 'demo-' + before,
        reason: 'Auto review denied tool "demo": offline test',
        displayReason: { zh: '本次测试「' + name + '」。不执行真实任务，请留给自动化测试操作。' },
        signal: controller.signal,
      })
    } finally { clearTimeout(timeout) }
    console.log(JSON.stringify({ choice, outcome, delegated: delegated - previous, audit: audit.slice(before) }))
    assert.equal(audit.length, before + 2)
    assert.equal(audit[before].type, 'approval/asked')
    assert.equal(audit[before + 1].type, 'approval/decided')
    assert.equal(audit[before + 1].data.id, audit[before].data.id)
    assert.equal(audit[before + 1].data.outcome, outcome)
    assert.equal(outcome, { allow: 'allowed-once', reject: 'rejected', dismiss: 'unavailable' }[choice])
    assert.equal(delegated - previous, choice === 'dismiss' ? 1 : 0)
    if (!live && !fileMode) {
      assert.equal(await pipeExit, 0, 'the isolated child must receive the correct nonce, action and acceptance')
      console.log('isolated child exited cleanly', choice)
    }
    if (live) await sleep(3200)
  }
} finally {
  await fiber.dispose()
  for (const file of readdirSync(scratch)) unlinkSync(join(scratch, file))
  rmdirSync(scratch)
}
