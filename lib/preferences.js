/**
 * Persistent user preferences, muted sessions, and auto-approval rules.
 *
 * Host-owned file under ~/.dsh/dsh-desktop-notify.json (atomic write via
 * temp file + rename). Temporary per-session auto-approvals live in memory.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { cleanText, errorSummary, normalizeConfig } from './core.js'

export const PERSISTABLE_KEYS = Object.freeze([
  'enabled',
  'onlyWhenUnfocused',
  'focusOnAction',
  'completion',
  'errors',
  'approvals',
  'autoReview',
  'questions',
  'interactive',
  'includeSubagents',
  'replyPreview',
  'inputForCompleted',
  'inputForErrors',
  'inputForQuestions',
  'compactMaxLines',
  'infoTimeoutMs',
  'popupTimeoutMs',
  'maxDetailChars',
  'autoApproveTools',
  'autoReviewAutoApproveTools',
  'autoApproveAutoReview',
  'mutedSessions',
])

export function defaultPrefsPath(baseConfig = {}) {
  if (typeof baseConfig.prefsFile === 'string' && baseConfig.prefsFile.trim() !== '') {
    return baseConfig.prefsFile.trim()
  }
  return join(homedir(), '.dsh', 'dsh-desktop-notify.json')
}

function normalizeToolName(toolName) {
  const cleaned = cleanText(toolName)
  if (cleaned === '' || Array.from(cleaned).length > 128) return ''
  return cleaned
}

export class PreferencesStore {
  constructor({ baseConfig = {}, filePath, log = () => {} } = {}) {
    this.baseConfig = normalizeConfig(baseConfig)
    this.filePath = typeof filePath === 'string' && filePath.trim() !== ''
      ? filePath.trim()
      : defaultPrefsPath(this.baseConfig)
    this.log = log
    this.overrides = {}
    this.effective = normalizeConfig(this.baseConfig)
    this.saveFailed = false
    this.sessionAutoApprove = new Map()
    this.load()
  }

  load() {
    if (!existsSync(this.filePath)) {
      this.overrides = {}
      this.effective = normalizeConfig(this.baseConfig)
      return
    }
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const filtered = {}
        for (const key of PERSISTABLE_KEYS) {
          if (Object.hasOwn(parsed, key)) filtered[key] = parsed[key]
        }
        this.overrides = filtered
      } else {
        this.overrides = {}
      }
    } catch (error) {
      this.log(`preferences load ignored (${errorSummary(error)})`)
      this.overrides = {}
    }
    this.recompute()
  }

  recompute() {
    this.effective = normalizeConfig({ ...this.baseConfig, ...this.overrides })
  }

  save() {
    try {
      const dir = dirname(this.filePath)
      mkdirSync(dir, { recursive: true })
      const payload = {}
      for (const key of PERSISTABLE_KEYS) {
        if (Object.hasOwn(this.overrides, key)) payload[key] = this.effective[key]
      }
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
      writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8')
      renameSync(tmp, this.filePath)
      this.saveFailed = false
    } catch (error) {
      this.saveFailed = true
      this.log(`preferences save failed: ${errorSummary(error)}`)
    }
  }

  get() {
    return this.effective
  }

  snapshot() {
    const sessionRules = {}
    for (const [sessionId, tools] of this.sessionAutoApprove.entries()) {
      if (tools.size > 0) sessionRules[sessionId] = [...tools]
    }
    const cfg = this.effective
    return {
      config: {
        enabled: cfg.enabled,
        onlyWhenUnfocused: cfg.onlyWhenUnfocused,
        focusOnAction: cfg.focusOnAction,
        completion: cfg.completion,
        errors: cfg.errors,
        approvals: cfg.approvals,
        autoReview: cfg.autoReview,
        questions: cfg.questions,
        interactive: cfg.interactive,
        includeSubagents: cfg.includeSubagents,
        replyPreview: cfg.replyPreview,
        inputForCompleted: cfg.inputForCompleted,
        inputForErrors: cfg.inputForErrors,
        inputForQuestions: cfg.inputForQuestions,
        compactMaxLines: cfg.compactMaxLines,
        infoTimeoutMs: cfg.infoTimeoutMs,
        popupTimeoutMs: cfg.popupTimeoutMs,
        maxDetailChars: cfg.maxDetailChars,
        autoApproveTools: [...cfg.autoApproveTools],
        autoReviewAutoApproveTools: [...cfg.autoReviewAutoApproveTools],
        autoApproveAutoReview: cfg.autoApproveAutoReview,
        mutedSessions: [...cfg.mutedSessions],
      },
      saveFailed: this.saveFailed,
      sessionAutoApprove: sessionRules,
      mutedSessions: [...cfg.mutedSessions],
    }
  }

  patch(partial) {
    if (partial !== null && typeof partial === 'object' && !Array.isArray(partial)) {
      const nextOverrides = { ...this.overrides }
      for (const key of PERSISTABLE_KEYS) {
        if (Object.hasOwn(partial, key)) nextOverrides[key] = partial[key]
      }
      this.overrides = nextOverrides
      this.recompute()
      this.save()
    }
    return this.snapshot()
  }

  isSessionMuted(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    return this.effective.mutedSessions.includes(sessionId)
  }

  muteSession(sessionId) {
    const id = cleanText(sessionId)
    if (id === '') return this.snapshot()
    const current = this.effective.mutedSessions
    if (!current.includes(id)) {
      return this.patch({ mutedSessions: [...current, id] })
    }
    return this.snapshot()
  }

  unmuteSession(sessionId) {
    const id = cleanText(sessionId)
    if (id === '') return this.snapshot()
    const next = this.effective.mutedSessions.filter(item => item !== id)
    if (next.length !== this.effective.mutedSessions.length) {
      return this.patch({ mutedSessions: next })
    }
    return this.snapshot()
  }

  addSessionAutoApprove(sessionId, toolName) {
    const id = cleanText(sessionId)
    const tool = normalizeToolName(toolName)
    if (id === '' || tool === '') return false
    let set = this.sessionAutoApprove.get(id)
    if (set === undefined) {
      set = new Set()
      this.sessionAutoApprove.set(id, set)
    }
    set.add(tool)
    return true
  }

  clearSessionAutoApprove(sessionId) {
    if (typeof sessionId === 'string' && sessionId !== '') {
      this.sessionAutoApprove.delete(sessionId)
    } else {
      this.sessionAutoApprove.clear()
    }
    return this.snapshot()
  }

  addGlobalAutoApprove(toolName, { allowAutoReview = false } = {}) {
    const tool = normalizeToolName(toolName)
    if (tool === '' || tool === '*') return this.snapshot()
    const lower = tool.toLowerCase()
    const current = this.effective.autoApproveTools
    const next = current.some(item => item.toLowerCase() === lower) ? current : [...current, tool]
    const reviewTools = this.effective.autoReviewAutoApproveTools
    const nextReview = allowAutoReview && !reviewTools.some(item => item.toLowerCase() === lower)
      ? [...reviewTools, tool]
      : reviewTools
    if (next !== current || nextReview !== reviewTools) {
      return this.patch({ autoApproveTools: next, autoReviewAutoApproveTools: nextReview })
    }
    return this.snapshot()
  }

  removeGlobalAutoApprove(toolName) {
    const tool = normalizeToolName(toolName)
    if (tool === '') return this.snapshot()
    const lower = tool.toLowerCase()
    const current = this.effective.autoApproveTools
    const currentReview = this.effective.autoReviewAutoApproveTools
    const next = current.filter(item => item.toLowerCase() !== lower)
    const nextReview = currentReview.filter(item => item.toLowerCase() !== lower)
    if (next.length !== current.length || nextReview.length !== currentReview.length) {
      return this.patch({ autoApproveTools: next, autoReviewAutoApproveTools: nextReview })
    }
    return this.snapshot()
  }

  shouldAutoApprove({ sessionId = '', toolName = '', isAutoReview = false } = {}) {
    const tool = normalizeToolName(toolName)
    if (tool === '') return false
    const toolLower = tool.toLowerCase()
    if (typeof sessionId === 'string' && sessionId !== '') {
      const sessionSet = this.sessionAutoApprove.get(sessionId)
      if (sessionSet !== undefined) {
        for (const item of sessionSet) {
          if (item === '*' || item.toLowerCase() === toolLower) return true
        }
      }
    }
    if (isAutoReview && this.effective.autoApproveAutoReview !== true) {
      const toolAllowed = this.effective.autoReviewAutoApproveTools.some(item => item === '*' || item.toLowerCase() === toolLower)
      if (!toolAllowed) return false
    }
    for (const item of this.effective.autoApproveTools) {
      if (item === '*' || item.toLowerCase() === toolLower) return true
    }
    return false
  }
}
