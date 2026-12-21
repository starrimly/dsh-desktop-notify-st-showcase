/**
 * Clickable WinUI informational alerts (completion, errors, review failures)
 * with optional quick reply / retry. Native PowerShell toasts are used only
 * when this surface is unavailable or for session-less notices.
 */

import { randomUUID } from 'node:crypto'
import { DEFAULT_CONFIG } from './core.js'

export const ALERT_KINDS = new Set(['completed', 'error', 'reconnect', 'stopped', 'auto-review-failed', 'auto-review-denied', 'test'])
export const RETRY_PROMPT = '请重试刚才因自动审查失败而未执行的操作。'
export const RECONNECT_PROMPT = '连接已中断，请重新连接并继续刚才未完成的任务。'
export const ERROR_RETRY_PROMPT = '刚才的任务执行出错，请排查原因并重试继续。'

export class AlertCenter {
  constructor({
    bridge,
    log = () => {},
    navigate = () => {},
    focus = () => {},
    canReply = () => false,
    reply = async () => {},
    getConfig = () => DEFAULT_CONFIG,
    onMuteSession = () => {},
    onOpenSettings = () => {},
    randomId = () => randomUUID(),
  }) {
    this.bridge = bridge
    this.log = log
    this.navigate = navigate
    this.focus = focus
    this.canReply = canReply
    this.reply = reply
    this.getConfig = typeof getConfig === 'function' ? getConfig : () => DEFAULT_CONFIG
    this.onMuteSession = typeof onMuteSession === 'function' ? onMuteSession : () => {}
    this.onOpenSettings = typeof onOpenSettings === 'function' ? onOpenSettings : () => {}
    this.randomId = randomId
    this.pending = new Map()
    this.stop = typeof bridge?.onActivation === 'function' ? bridge.onActivation((event, ack) => { void this.onActivation(event, ack) }) : () => {}
  }

  handles(toast) {
    return toast !== null && typeof toast === 'object'
      && ALERT_KINDS.has(toast.kind)
      && typeof toast.sessionId === 'string' && toast.sessionId !== ''
  }

  async show(toast) {
    if (!this.handles(toast) || typeof this.bridge?.showInteractive !== 'function' || this.bridge.available?.() !== true) return false
    const cfg = this.getConfig()
    const id = this.randomId()
    const tag = `dsh-notify-${id}`
    const isTest = toast.kind === 'test' || toast.sessionId === '__test__'
    let live = isTest
    if (!isTest) {
      try { live = await Promise.resolve(this.canReply(toast.sessionId)) === true } catch { live = false }
    }
    const allowInput = isTest
      ? false
      : (toast.kind === 'completed' ? cfg.inputForCompleted === true : cfg.inputForErrors === true)
    let actions = []
    if (toast.kind === 'auto-review-failed') {
      actions = live
        ? [{ id: 'open', label: '打开对话', style: 'default' }, { id: 'retry', label: '重试审查', style: 'primary' }]
        : [{ id: 'open', label: '打开对话', style: 'default' }]
    } else if (toast.kind === 'reconnect') {
      actions = live
        ? [{ id: 'open', label: '打开对话', style: 'default' }, { id: 'reconnect', label: '重连并继续', style: 'primary' }]
        : [{ id: 'open', label: '打开对话', style: 'default' }]
    } else if (toast.kind === 'error' || toast.kind === 'stopped') {
      actions = live
        ? [{ id: 'open', label: '打开对话', style: 'default' }, { id: 'retry-error', label: '让 DSH 重试', style: 'primary' }]
        : [{ id: 'open', label: '打开对话', style: 'default' }]
    } else if (toast.kind === 'auto-review-denied') {
      actions = [{ id: 'open', label: '打开对话', style: 'default' }]
    }
    const menuActions = isTest
      ? [{ id: 'open-settings', label: '通知与审批设置…' }]
      : [
          { id: 'open', label: '打开对话' },
          { id: 'mute-session', label: '静音此会话' },
          { id: 'open-settings', label: '通知与审批设置…' },
        ]
    const entry = { id, tag, sessionId: toast.sessionId, kind: toast.kind, live, isTest }
    this.pending.set(id, entry)
    const payload = {
      id,
      tag,
      kind: toast.kind,
      title: toast.title,
      body: toast.body,
      ...(typeof toast.sessionTitle === 'string' && toast.sessionTitle !== '' ? { sessionTitle: toast.sessionTitle } : {}),
      ...(typeof toast.detail === 'string' && toast.detail !== '' ? { detail: toast.detail } : {}),
      compactMaxLines: cfg.compactMaxLines ?? DEFAULT_CONFIG.compactMaxLines,
      timeoutMs: cfg.infoTimeoutMs ?? DEFAULT_CONFIG.infoTimeoutMs,
      actions,
      menuActions,
      ...(live && allowInput ? { input: { placeholder: '回复这条会话…', button: '发送' } } : {}),
    }
    let shown = false
    try { shown = await this.bridge.showInteractive(payload) } catch (error) { this.log(`alert show failed: ${error?.message ?? String(error)}`) }
    if (!shown) this.pending.delete(id)
    return shown
  }

  bringForward(sessionId) {
    if (typeof sessionId === 'string' && sessionId !== '' && sessionId !== '__test__') {
      try { this.navigate(sessionId) } catch (error) { this.log(`navigate failed: ${error?.message ?? String(error)}`) }
    }
    Promise.resolve().then(() => this.focus()).catch(error => this.log(`focus failed: ${error?.message ?? String(error)}`))
  }

  // A preview never has an agent, tool, session or persistent permission menu.
  // Exercise the real transport in both directions without submitting a task.
  async preview(kind) {
    if (kind !== 'approval' && kind !== 'question') throw new Error('未知预览类型')
    if (this.bridge?.available?.() !== true) return '未找到可用的卡片组件'
    if ([...this.pending.values()].some(entry => entry.preview)) return '请先处理上一张测试卡片'
    const id = this.randomId()
    const tag = 'dsh-notify-' + id
    const approval = kind === 'approval'
    const detail = approval ? '试试允许或拒绝。此卡片不会执行操作，也不会修改权限。' : '请选择一个选项或试填回复。内容不会发送到会话。'
    const payload = {
      id, tag, kind: approval ? 'auto-review-approval' : 'question',
      title: approval ? '测试审批' : '测试提问',
      sessionTitle: '通知预览 · 仅本机测试', body: detail, detail,
      compactMaxLines: this.getConfig().compactMaxLines, timeoutMs: 20000,
      actions: approval ? [
        { id: 'allow', label: '模拟允许', style: 'primary' },
        { id: 'reject', label: '模拟拒绝', style: 'default' },
      ] : [
        { id: 'option:0', label: '先看摘要', style: 'option' },
        { id: 'option:1', label: '查看详情', style: 'option' },
      ],
      ...(!approval && this.getConfig().inputForQuestions !== false
        ? { input: { placeholder: '试填一句话，不会发送', button: '测试' } } : {}),
    }
    let finish
    const result = new Promise(resolve => { finish = resolve })
    const entry = { id, tag, isTest: true, preview: finish }
    this.pending.set(id, entry)
    const timer = setTimeout(() => finish('测试未收到回执，请检查卡片组件'), 25000)
    timer.unref?.()
    try {
      Promise.resolve(this.bridge.showInteractive(payload)).then(shown => {
        if (!shown) finish('测试卡片未启动')
      }, () => finish('测试卡片未启动'))
      return await result
    } finally {
      clearTimeout(timer)
      if (this.pending.delete(id)) await this.bridge.dismissInteractive?.(tag)
    }
  }

  async onActivation(event, acknowledge) {
    if (event === null || typeof event !== 'object') return false
    const entry = this.pending.get(event.id)
    if (entry === undefined) return false
    const action = event.action
    if (entry.preview) {
      this.pending.delete(event.id)
      const labels = new Map([['allow', '允许'], ['reject', '拒绝'], ['option:0', '先看摘要'], ['option:1', '查看详情'],
        ['submit', '模拟回复'], ['reply', '模拟回复'], ['open', '点击正文'], ['dismiss', '关闭'], ['expire', '超时']])
      if (action === 'allow' || action === 'reject') acknowledge?.('accepted')
      entry.preview(event.synthetic ? '卡片提前退出，未收到操作回执' : '本机收到测试回执 · ' + (labels.get(action) ?? '其他操作'))
      return true
    }
    if (action === 'dismiss' || action === 'expire') {
      this.pending.delete(event.id)
      return true
    }
    if (action === 'open') {
      this.pending.delete(event.id)
      this.bringForward(entry.sessionId)
      return true
    }
    if (action === 'mute-session') {
      this.pending.delete(event.id)
      try { this.onMuteSession(entry.sessionId) } catch (error) { this.log(`mute session failed: ${error?.message ?? String(error)}`) }
      return true
    }
    if (action === 'open-settings') {
      this.pending.delete(event.id)
      try { this.onOpenSettings() } catch (error) { this.log(`open settings failed: ${error?.message ?? String(error)}`) }
      Promise.resolve().then(() => this.focus()).catch(() => {})
      return true
    }
    if (action === 'retry' || action === 'retry-error' || action === 'reconnect' || action === 'submit' || action === 'reply') {
      if (!entry.live) return false
      this.pending.delete(event.id)
      const text = action === 'retry'
        ? RETRY_PROMPT
        : action === 'reconnect'
          ? RECONNECT_PROMPT
          : action === 'retry-error'
            ? ERROR_RETRY_PROMPT
            : typeof event.input === 'string' ? event.input.trim() : ''
      if (text === '') return false
      if (entry.isTest) {
        this.log(`test alert action=${action} chars=${Array.from(text).length}`)
        return true
      }
      const focusAfter = this.getConfig().focusOnAction === true
      try {
        await this.reply(entry.sessionId, text)
        if (focusAfter) this.bringForward(entry.sessionId)
      } catch (error) {
        this.log(`quick reply failed: ${error?.message ?? String(error)}`)
        this.bringForward(entry.sessionId)
      }
      return true
    }
    return false
  }

  dismissAll({ includeTest = false } = {}) {
    for (const entry of [...this.pending.values()]) {
      if (entry.isTest && !includeTest) continue
      this.pending.delete(entry.id)
      entry.preview?.('已停止预览')
      Promise.resolve()
        .then(() => this.bridge?.dismissInteractive?.(entry.tag))
        .catch(() => {})
    }
  }

  dispose() {
    this.dismissAll({ includeTest: true })
    try { this.stop() } catch { /* already detached */ }
  }
}
