import { describe, expect, it, vi } from 'vitest'
import { AgentLoop } from '@main/bridge/loop'
import type { AppSettings, ChatTurn, Session } from '@shared/types'
import type { ToolRegistry } from '@main/tools/registry'
import type { ToolContext } from '@main/tools/types'

const TOOL_REPLY = '继续处理。\n\n```lidow\n{"tool":"read","input":{"path":"a.txt"}}\n```'

function makeSettings(): AppSettings {
  return {
    theme: 'graphite',
    accent: '#4f6bed',
    desktopPet: false,
    language: 'zh-CN',
    pureMode: false,
    dangerConfirm: false,
    deleteProtection: true,
    batchDeleteThreshold: 200,
    webSendIntervalMs: 0,
    apiServer: { enabled: false, host: '127.0.0.1', port: 6080, token: '' },
    permissionMode: 'full',
    ssrfProtection: true,
    commandTimeoutMs: 30_000,
    sandboxTimeoutMs: 60_000,
    outputBufferLimit: 1024 * 1024,
    compactThreshold: 600_000,
    autoCompact: false,
    injectSystemPromptEveryTurn: false,
    watchdog: { enabled: false, idleMs: 90_000, maxRetries: 3, prompt: '请继续' },
    retry: {
      enabled: false,
      delayMinMs: 1,
      delayMaxMs: 1,
      maxRetries: 1,
      delay429Ms: 1,
      maxRetries429: 1,
      prompt: '重试'
    },
    autoContinue: { enabled: false, handoffPrompt: '' },
    globalHotkeys: {},
    securityMod: { enabled: false, ctfInject: false, refusalRewrite: 'off', maxRewrites: 0 },
    sync: {}
  }
}

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

type PendingReply = {
  sessionId: string
  onChunk: (partial: string, tps: number) => void
  resolve: (text: string) => void
  reject: (error: Error) => void
}

function makeHarness(opts: {
  hang?: boolean
  intervalMs?: number
  replies?: string[]
  waitPageIdle?: () => Promise<void>
  sendAck?: Promise<void>
  onTool?: (signal?: AbortSignal) => Promise<void>
  contextExhausted?: boolean
  createSessionId?: string
  hangContinuation?: boolean
} = {}): {
  loop: AgentLoop
  settings: AppSettings
  replyWaiting: Promise<PendingReply>
  continuationWaiting: Promise<PendingReply>
  session: (sid?: string) => Session
  addTurn: (turn: ChatTurn, sid?: string) => void
  patchTurn: (sid: string, turnId: string, patch: Partial<ChatTurn>) => Session
  prompts: string[]
  notifyDone: ReturnType<typeof vi.fn>
  runs: string[]
  stopState: () => { aborted: boolean; suppressed: boolean }
  abortedSessions: string[]
  suppressedSessions: string[]
  interrupts: { sessionId: string; force: boolean }[]
  events: { type: string; sessionId: string; running?: boolean }[]
} {
  const sessions: Record<string, Session> = {
    sess_1: {
      id: 'sess_1',
      projectId: 'proj_1',
      title: '长任务',
      providerId: 'deepseek',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      compactedTurns: 0,
      systemPromptSent: true,
      turns: []
    }
  }
  const sessionOf = (sid = 'sess_1'): Session => {
    const found = sessions[sid]
    if (!found) throw new Error(`未知会话: ${sid}`)
    return found
  }
  const updateSession = (sid: string, fn: (s: Session) => Session): Session => {
    const next = fn(sessionOf(sid))
    sessions[sid] = next
    return next
  }
  const prompts: string[] = []
  const notifyDone = vi.fn()
  const runs: string[] = []
  const stopState = { aborted: false, suppressed: false }
  const abortedSessions: string[] = []
  const suppressedSessions: string[] = []
  const interrupts: { sessionId: string; force: boolean }[] = []
  const events: { type: string; sessionId: string; running?: boolean }[] = []
  const replyWaiting = deferred<PendingReply>()
  const continuationWaiting = deferred<PendingReply>()
  const pendingRejects = new Map<string, (error: Error) => void>()
  let contextExhaustedUsed = false
  let continuationHung = false
  const settings = { ...makeSettings(), webSendIntervalMs: opts.intervalMs ?? 0 }
  const tools = {
    get: (name: string) =>
      name === 'read'
        ? {
            name: 'read',
            description: '',
            parameters: {},
            dangerLevel: 'safe' as const,
            run: async (_input: unknown, { signal }: ToolContext) => {
              runs.push(name)
              if (opts.onTool) await opts.onTool(signal)
              return { ok: true, output: 'ok' }
            }
          }
        : undefined,
    names: () => ['read']
  } as unknown as ToolRegistry
  const store = {
    get: (sid: string) => sessions[sid] ?? null,
    appendTurn: (sid: string, turn: ChatTurn) =>
      updateSession(sid, (s) => ({ ...s, turns: [...s.turns, turn], updatedAt: Date.now() })),
    patchTurn: (sid: string, turnId: string, patch: Partial<ChatTurn>) =>
      updateSession(sid, (s) => ({
        ...s,
        turns: s.turns.map((t) => (t.id === turnId ? { ...t, ...patch } : t))
      })),
    update: updateSession
  }
  const loop = new AgentLoop({
    store,
    tools,
    toolCtxBase: () =>
      ({
        projectRoot: 'C:/tmp/project',
        settings: {
          commandTimeoutMs: 30_000,
          sandboxTimeoutMs: 60_000,
          outputBufferLimit: 1024 * 1024,
          ssrfProtection: true,
          dangerConfirm: false,
          deleteProtection: true,
          batchDeleteThreshold: 200,
          permissionMode: 'full'
        }
      }) as never,
    createSession: (projectId, providerId, parentSessionId, accountId) => {
      if (!opts.createSessionId) throw new Error('not used')
      const next: Session = {
        id: opts.createSessionId,
        projectId,
        title: '新会话',
        providerId,
        accountId,
        parentSessionId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        compactedTurns: 0,
        turns: []
      }
      sessions[next.id] = next
      return next
    },
    confirm: async () => true,
    sendToPage: async (_sid, text) => {
      prompts.push(text)
      if (opts.sendAck) await opts.sendAck
    },
    waitPageIdle: opts.waitPageIdle,
    awaitReply: async (sid, onChunk) => {
      // awaitReply 在 sendToPage 之前注册：让出一个微任务再读取本轮提示
      await Promise.resolve()
      if (opts.contextExhausted && !contextExhaustedUsed) {
        contextExhaustedUsed = true
        throw new Error('context_exhausted')
      }
      if (
        (opts.hang && prompts.length === 1) ||
        (opts.hangContinuation && sid === opts.createSessionId && !continuationHung)
      ) {
        if (sid === opts.createSessionId) continuationHung = true
        return new Promise<string>((resolve, reject) => {
          const done = (text: string): void => {
            pendingRejects.delete(sid)
            resolve(text)
          }
          const fail = (error: Error): void => {
            pendingRejects.delete(sid)
            reject(error)
          }
          const pending: PendingReply = { sessionId: sid, onChunk, resolve: done, reject: fail }
          pendingRejects.set(sid, fail)
          replyWaiting.resolve(pending)
          if (sid === opts.createSessionId) continuationWaiting.resolve(pending)
        })
      }
      const planned = opts.replies?.[prompts.length - 1]
      if (planned !== undefined) return planned
      const last = prompts[prompts.length - 1] ?? ''
      if (last.includes('收尾摘要') || last.includes('自动循环上限')) {
        return '## 已完成\n- 完成了测试任务\n\n## 未解决\n- 无\n\n## 说明\n- 测试'
      }
      return TOOL_REPLY
    },
    interruptPage: (sid, force = false) => {
      interrupts.push({ sessionId: sid, force })
    },
    abortReply: (sid) => {
      stopState.aborted = true
      abortedSessions.push(sid)
      pendingRejects.get(sid)?.(new Error('用户中止了生成'))
    },
    suppressPage: (sid) => {
      stopState.suppressed = true
      suppressedSessions.push(sid)
    },
    abandonReply: () => undefined,
    toolMask: () => undefined,
    notifyDone,
    emit: (event: { type: string; sessionId: string; running?: boolean }) => events.push(event),
    settings: () => settings,
    securityMod: () => ({
      mode: 'off',
      ctfInject: false,
      maxRewrites: 0,
      customPatterns: [],
      customNotice: ''
    }),
    captureMemory: () => undefined,
    systemPromptFor: () => '',
    takeThinking: () => '',
    rebindToSession: async () => undefined
  })
  const addTurn = (turn: ChatTurn, sid = 'sess_1'): void => {
    updateSession(sid, (s) => ({ ...s, turns: [...s.turns, turn], updatedAt: Date.now() }))
  }
  return {
    loop,
    settings,
    replyWaiting: replyWaiting.promise,
    continuationWaiting: continuationWaiting.promise,
    session: sessionOf,
    addTurn,
    patchTurn: store.patchTurn,
    prompts,
    notifyDone,
    runs,
    stopState: () => stopState,
    abortedSessions,
    suppressedSessions,
    interrupts,
    events
  }
}

describe('重启后的最终回答恢复', () => {
  it('页面快照补齐最终回答，并替换只落了思考片段的轮次', () => {
    const { loop, session, addTurn } = makeHarness()
    addTurn({ id: 'u1', role: 'user', text: '郑州的', ts: Date.now(), status: 'done' })
    addTurn({
      id: 'a1',
      role: 'assistant',
      text: '用户问郑州的天气，我需要搜索',
      ts: Date.now(),
      status: 'done',
      think: '用户问郑州的天气，我需要搜索郑州今天的天气并获取未来几天的预报'
    })
    const answer = '郑州今天晴，25/9℃。\n\n## 提示\n明天有雨，记得带伞。'
    loop.syncExternalReply('sess_1', answer)
    expect(session().turns).toHaveLength(2)
    expect(session().turns[1]!.text).toBe(answer)
    expect(session().turns[1]!.think).toContain('未来几天的预报')

    // 同一快照重复到达不重复落盘
    loop.syncExternalReply('sess_1', answer)
    expect(session().turns).toHaveLength(2)
  })

  it('网页侧直接发的最终回答也替换思考片段，而不是再插一条', async () => {
    const { loop, session, addTurn } = makeHarness()
    addTurn({ id: 'u1', role: 'user', text: '郑州的', ts: Date.now(), status: 'done' })
    addTurn({
      id: 'a1',
      role: 'assistant',
      text: '用户问郑州的天气',
      ts: Date.now(),
      status: 'done',
      think: '用户问郑州的天气，需要搜索后回答'
    })
    await loop.adoptExternalReply('sess_1', '郑州今天晴，25/9℃。')
    expect(session().turns).toHaveLength(2)
    expect(session().turns[1]!.text).toBe('郑州今天晴，25/9℃。')
  })

  it('不同用户轮次可连续收到同文回复，每轮的双渠道上报只落盘一次', async () => {
    const { loop, session, addTurn } = makeHarness()
    for (const id of ['u1', 'u2']) {
      addTurn({ id, role: 'user', text: '再确认一次', ts: Date.now(), status: 'done' })
      await loop.adoptExternalReply('sess_1', '已确认。')
      await loop.adoptExternalReply('sess_1', '已确认')
    }
    expect(session().turns.map((t) => [t.role, t.text])).toEqual([
      ['user', '再确认一次'], ['assistant', '已确认。'],
      ['user', '再确认一次'], ['assistant', '已确认。']
    ])
  })

  it('第二个问题的扩展答案只替换本轮前缀，不回写上一轮', async () => {
    const { loop, session, addTurn } = makeHarness()
    addTurn({ id: 'u1', role: 'user', text: '第一问', ts: Date.now(), status: 'done' })
    await loop.adoptExternalReply('sess_1', '今天晴')
    addTurn({ id: 'u2', role: 'user', text: '第二问', ts: Date.now(), status: 'done' })
    await loop.adoptExternalReply('sess_1', '今天晴，明天雨')
    await loop.adoptExternalReply('sess_1', '今天晴，明天雨，记得带伞。')
    expect(session().turns.map((t) => t.text)).toEqual([
      '第一问', '今天晴', '第二问', '今天晴，明天雨，记得带伞。'
    ])
  })

  it('新问题后的过期快照不补成新回复或改写旧思考，新快照只补当前轮', () => {
    const { loop, session, addTurn } = makeHarness()
    addTurn({ id: 'u1', role: 'user', text: '第一问', ts: Date.now(), status: 'done' })
    addTurn({ id: 'a1', role: 'assistant', text: '今天晴。', ts: Date.now(), status: 'done' })
    addTurn({ id: 'u2', role: 'user', text: '第二问', ts: Date.now(), status: 'done' })
    loop.syncExternalReply('sess_1', '已思考（用时 1 秒）今天晴', '过期的思考')
    expect(session().turns).toHaveLength(3)
    expect(session().turns[1]?.think).toBeUndefined()
    loop.syncExternalReply('sess_1', '今天晴。明天雨。')
    expect(session().turns.map((t) => t.text)).toEqual(['第一问', '今天晴。', '第二问', '今天晴。明天雨。'])
  })

  it('快照是用户消息时不会误记成 AI 回答', () => {
    const { loop, session, addTurn } = makeHarness()
    addTurn({ id: 'u1', role: 'user', text: '郑州的', ts: Date.now(), status: 'done' })
    loop.syncExternalReply('sess_1', '郑州的')
    expect(session().turns).toHaveLength(1)
  })

  it('停止生成会立即中止等待并压制网页后续事件', async () => {
    const { loop, session, stopState, events, replyWaiting } = makeHarness({ hang: true })
    const runPromise = loop.run('sess_1', '长任务')
    await replyWaiting
    expect(loop.isRunning('sess_1')).toBe(true)
    loop.stop('sess_1', 'generate')
    await runPromise
    expect(stopState().aborted).toBe(true)
    expect(stopState().suppressed).toBe(true)
    expect(loop.isRunning('sess_1')).toBe(false)
    const last = session().turns[session().turns.length - 1]
    expect(last?.role).toBe('system')
    expect(last?.text).toContain('中止')
    // UI 的“停止生成”依赖 loop-state：开始时 true，停止/收尾时 false
    expect(events.some((e) => e.type === 'loop-state' && e.running === true)).toBe(true)
    expect(events.filter((e) => e.type === 'loop-state').at(-1)?.running).toBe(false)
  })

  it('循环已落盘的带工具回复被网页侧重复上报时不会二次执行工具', async () => {
    const { loop, session, addTurn, runs } = makeHarness()
    addTurn({ id: 'u1', role: 'user', text: '写个贪吃蛇', ts: Date.now(), status: 'done' })
    addTurn({
      id: 'a1',
      role: 'assistant',
      text: '继续处理。',
      ts: Date.now(),
      status: 'done',
      toolResults: [{ callId: 'c1', name: 'read', ok: true, output: 'ok', durationMs: 1 }]
    })
    // 循环的最终摘要已经追加在后面：只看最后一条会漏掉这次重复上报
    addTurn({ id: 'a2', role: 'assistant', text: '已完成摘要', ts: Date.now() + 1, status: 'done' })
    await loop.adoptExternalReply('sess_1', TOOL_REPLY)
    expect(session().turns).toHaveLength(3)
    expect(runs).toHaveLength(0)
  })

  it('工具结果发送前会实际等待网页发送间隔', async () => {
    const { loop, prompts } = makeHarness({ intervalMs: 300, replies: ['已完成'] })
    const started = Date.now()
    await loop.adoptExternalReply('sess_1', TOOL_REPLY)
    const elapsed = Date.now() - started
    expect(prompts).toHaveLength(1) // 只发送了工具观察结果
    expect(elapsed).toBeGreaterThanOrEqual(250)
  })

  it('网页快照带思考/搜索前缀且去掉了引用角标时，不重复追加整段回答', () => {
    const { loop, session, addTurn } = makeHarness()
    addTurn({ id: 'u1', role: 'user', text: '今天济南的天气咋样', ts: Date.now(), status: 'done' })
    const answer =
      '济南今天（10月30日，周五）：晴，11~23℃，北风3~4级，空气质量良。\n\n' +
      '- 天气：晴到晴间多云，白天回暖尚可，夜间降温快[reference:0]\n' +
      '- 气温：市区最低约 12℃，最高 22~23℃[reference:4]\n' +
      '- 风力：南风转北风 3~4 级，阵风稍大[reference:5]'
    addTurn({ id: 'a1', role: 'assistant', text: answer, ts: Date.now(), status: 'done' })
    const snapshot =
      '已思考（用时 10 秒）搜索到 12 个网页' + answer.replace(/\[reference:\d+\]/g, '')
    loop.syncExternalReply('sess_1', snapshot)
    expect(session().turns).toHaveLength(2)
    expect(session().turns[1]!.text).toBe(answer)
  })

  it('页面快照带来更完整的思考块时更新 think，不新增轮次', () => {
    const { loop, session, addTurn } = makeHarness()
    addTurn({ id: 'u1', role: 'user', text: '今天济南的天气咋样', ts: Date.now(), status: 'done' })
    const answer = '济南今天晴，11~23℃。'
    addTurn({
      id: 'a1',
      role: 'assistant',
      text: answer,
      ts: Date.now(),
      status: 'done',
      think: '用户问天气'
    })
    loop.syncExternalReply(
      'sess_1',
      answer,
      '已思考（用时 10 秒）用户问济南天气。搜索到 12 个网页。信息足够，总结天气。'
    )
    expect(session().turns).toHaveLength(2)
    expect(session().turns[1]!.think).toContain('信息足够')
  })
})

describe('分级停止', () => {
  it('waitPageIdle 尚未返回时全部停止，页面空闲后也不发送', async () => {
    const waiting = deferred()
    const idle = deferred()
    const { loop, prompts } = makeHarness({
      waitPageIdle: () => {
        waiting.resolve()
        return idle.promise
      },
      replies: ['已完成']
    })
    const run = loop.run('sess_1', '等待页面空闲')
    await waiting.promise
    loop.stop('sess_1', 'all')
    idle.resolve()
    await run
    expect(prompts).toEqual([])
    expect(loop.isRunning('sess_1')).toBe(false)
  })

  it('全部停止取消等待中的回复，启用重试也不调度或重发', async () => {
    const { loop, settings, replyWaiting, prompts, events, stopState } = makeHarness({
      hang: true, replies: ['', '已完成']
    })
    settings.retry.enabled = true
    const run = loop.run('sess_1', '等待回复')
    await replyWaiting
    loop.stop('sess_1', 'all')
    await run
    expect(stopState()).toEqual({ aborted: true, suppressed: true })
    expect.soft(events).not.toContainEqual(expect.objectContaining({ type: 'task-status', phase: 'retry' }))
    expect(prompts).toEqual(['等待回复'])
    expect(loop.isRunning('sess_1')).toBe(false)
  })

  it.each(['all', 'generate'] as const)('等待发送确认期间停止 %s，丢弃已排队的流式片段', async (level) => {
    vi.useFakeTimers()
    try {
      const ack = deferred()
      const { loop, replyWaiting, events } = makeHarness({ hang: true, sendAck: ack.promise })
      const run = loop.run('sess_1', '等待发送确认')
      const { onChunk } = await replyWaiting
      onChunk('正常片段', 1)
      await vi.advanceTimersByTimeAsync(120)
      onChunk('停止前排队的片段', 2)
      loop.stop('sess_1', level)
      await vi.advanceTimersByTimeAsync(120)
      ack.resolve()
      await run
      const chunks = events.filter((e) => e.type === 'turn-chunk')
      expect(chunks).toHaveLength(1)
      expect(chunks[0]).toMatchObject({ sessionId: 'sess_1', text: '正常片段', tps: 1 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('全部停止后发送确认尚未返回，看门狗也不能再催继续', async () => {
    vi.useFakeTimers()
    try {
      const ack = deferred()
      const { loop, settings, replyWaiting, prompts } = makeHarness({ hang: true, sendAck: ack.promise })
      settings.watchdog.enabled = true
      const run = loop.run('sess_1', '等待发送确认')
      await replyWaiting
      loop.stop('sess_1', 'all')
      await vi.advanceTimersByTimeAsync(settings.watchdog.idleMs)
      ack.resolve()
      await run
      expect(prompts).toEqual(['等待发送确认'])
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    { level: 'all', fromPage: false, aborted: true, sends: 1 },
    { level: 'all', fromPage: true, aborted: true, sends: 0 },
    { level: 'tool', fromPage: false, aborted: true, sends: 2 },
    { level: 'auto-loop', fromPage: false, aborted: false, sends: 1 }
  ] as const)('工具批次中停止 $level（网页直发：$fromPage）：剩余调用和自动回传按级别处理', async ({ level, fromPage, aborted, sends }) => {
    const started = deferred<AbortSignal | undefined>()
    const finish = deferred()
    const batch = `${TOOL_REPLY}\n${TOOL_REPLY}`
    const { loop, runs, prompts, notifyDone, stopState } = makeHarness({
      replies: fromPage ? ['已完成'] : [batch, '已完成'],
      onTool: (signal) => {
        started.resolve(signal)
        return finish.promise
      }
    })
    const run = fromPage ? loop.adoptExternalReply('sess_1', batch) : loop.run('sess_1', '批量任务')
    const signal = await started.promise
    loop.stop('sess_1', level)
    finish.resolve()
    await run
    expect(signal?.aborted).toBe(aborted)
    expect(stopState().suppressed).toBe(level === 'all')
    expect.soft(runs).toEqual(['read'])
    expect(prompts).toHaveLength(sends)
    expect(notifyDone).toHaveBeenCalledTimes(level === 'tool' ? 1 : 0)
  })

  it.each(['run', 'adoptExternalReply'] as const)('%s 全部停止后不再发送自动压缩请求', async (entry) => {
    const { loop, settings, addTurn, replyWaiting, prompts } = makeHarness({
      hang: true, replies: ['', '摘要']
    })
    settings.autoCompact = true
    settings.compactThreshold = 1
    for (let i = 0; i < 9; i++) {
      addTurn({ id: `u${i}`, role: 'user', text: '历史轮次', ts: i, status: 'done' })
    }
    const run = entry === 'run' ? loop.run('sess_1', '长任务') : loop.adoptExternalReply('sess_1', TOOL_REPLY)
    await replyWaiting
    loop.stop('sess_1', 'all')
    await run
    expect(prompts).toHaveLength(1)
  })
})

describe('上下文耗尽续接', () => {
  it('续接后新会话等待中 stop(newId) 会中止等待且不重试', async () => {
    const { loop, settings, continuationWaiting, prompts, events, abortedSessions, suppressedSessions, interrupts, stopState } = makeHarness({
      contextExhausted: true,
      createSessionId: 'sess_2',
      hangContinuation: true,
      // 若错误地进入重试，第三次回复立即结束，避免红测试悬挂
      replies: ['未使用', '未使用', '已完成']
    })
    settings.autoContinue.enabled = true
    settings.retry.enabled = true
    const run = loop.run('sess_1', '原始任务')
    await continuationWaiting
    expect(prompts).toHaveLength(2)
    expect.soft(loop.isRunning('sess_1')).toBe(false)
    expect.soft(loop.isRunning('sess_2')).toBe(true)
    loop.stop('sess_2', 'generate')
    await run
    expect(prompts).toHaveLength(2)
    expect(events.filter((e) => e.type === 'task-status')).not.toContainEqual(
      expect.objectContaining({ phase: 'retry' })
    )
    expect(abortedSessions).toEqual(['sess_2'])
    expect(suppressedSessions).toEqual(['sess_2'])
    expect(interrupts).toEqual([{ sessionId: 'sess_2', force: true }])
    expect(stopState()).toEqual({ aborted: true, suppressed: true })
    expect(loop.isRunning('sess_1')).toBe(false)
    expect(loop.isRunning('sess_2')).toBe(false)
  })

  it('续接后旧会话 id 停止不再误伤新会话等待', async () => {
    const { loop, settings, continuationWaiting, prompts, abortedSessions, suppressedSessions, session } = makeHarness({
      contextExhausted: true,
      createSessionId: 'sess_2',
      hangContinuation: true
    })
    settings.autoContinue.enabled = true
    const run = loop.run('sess_1', '原始任务')
    const reply = await continuationWaiting
    expect(prompts).toHaveLength(2)
    expect.soft(loop.isRunning('sess_1')).toBe(false)
    expect.soft(loop.isRunning('sess_2')).toBe(true)
    loop.stop('sess_1', 'generate')
    expect.soft(loop.isRunning('sess_2')).toBe(true)
    expect.soft(abortedSessions).toEqual(['sess_1'])
    expect.soft(suppressedSessions).toEqual(['sess_1'])
    reply.resolve('新会话完成')
    await run
    expect(prompts).toHaveLength(2)
    expect(session('sess_2').turns.at(-1)).toMatchObject({ role: 'assistant', text: '新会话完成' })
    expect(abortedSessions).not.toContain('sess_2')
    expect(suppressedSessions).not.toContain('sess_2')
    expect(loop.isRunning('sess_2')).toBe(false)
  })
})

describe('上下文压缩快照', () => {
  function startCompact() {
    const h = makeHarness({ hang: true })
    for (let i = 0; i < 10; i++) {
      h.addTurn({ id: `u${i}`, role: 'user', text: `第 ${i} 条`, ts: i, status: 'done' })
    }
    const compact = h.loop.compactNow('sess_1')
    return { ...h, compact }
  }

  it('等待摘要期间追加一轮，原本保留的八轮和新增轮次都不丢失', async () => {
    const { replyWaiting, compact, session, addTurn, patchTurn, prompts } = startCompact()
    const reply = await replyWaiting
    expect(prompts[0]).toContain('第 1 条')
    expect(prompts[0]).not.toContain('第 2 条')
    patchTurn('sess_1', 'u2', { text: '保留区已更新' })
    addTurn({ id: 'new', role: 'user', text: '新消息', ts: 10, status: 'done' })
    const retained = session().turns.slice(2)
    reply.resolve('前两轮摘要')
    await compact
    expect(session().compactedTurns).toBe(2)
    expect(session().turns[0]?.text).toContain('前两轮摘要')
    expect(session().turns.slice(1)).toEqual(retained)
  })

  it('等待摘要期间同 ID 的前缀内容已更新，放弃过期摘要', async () => {
    const { replyWaiting, compact, session, patchTurn, events } = startCompact()
    const reply = await replyWaiting
    patchTurn('sess_1', 'u1', { text: '修订后的正文' })
    const current = session()
    reply.resolve('过期摘要')
    await compact
    expect(session()).toEqual(current)
    expect(events.some((e) => e.type === 'session-updated')).toBe(false)
  })
})

describe('长任务轮数上限', () => {
  it('到上限后请求收尾摘要并落盘，而不是静默停止', async () => {
    const { loop, session, prompts, notifyDone } = makeHarness()
    await loop.run('sess_1', '执行一个很长的任务')

    expect(prompts[0]).toBe('执行一个很长的任务')
    // 第 201 次发送是收尾请求
    expect(prompts.length).toBe(201)
    expect(prompts[200]).toContain('收尾摘要')

    const turns = session().turns
    const last = turns[turns.length - 1]
    expect(last?.role).toBe('assistant')
    expect(last?.text).toContain('## 已完成')
    expect(last?.text).toContain('## 未解决')
    expect(notifyDone).toHaveBeenCalled()
  })
})
