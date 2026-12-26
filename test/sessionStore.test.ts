import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionStore } from '@main/session/store'

describe('SessionStore', () => {
  const dirs: string[] = []
  const tmp = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'lidow-session-'))
    dirs.push(d)
    return d
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('更新回调修改嵌套轮次后抛错不污染原文件，返回对象也不与后续读取共享', () => {
    const store = new SessionStore(tmp())
    const id = store.create('proj_x', 'deepseek').id
    const session = store.appendTurn(id, { id: 't', role: 'user', text: '原文', ts: 1, status: 'done' })
    session.turns[0]!.text = '外部修改'
    expect(() => store.update(id, current => {
      expect(current.turns[0]?.text).toBe('原文')
      current.turns.pop()
      throw new Error('取消更新')
    })).toThrow('取消更新')
    expect(store.get(id)?.turns[0]?.text).toBe('原文')
  })

  it('索引记录实际轮次数，正文快照不保存可能过期的索引计数', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const id = store.create('proj_x', 'deepseek').id
    store.appendTurn(id, { id: 't', role: 'user', text: '原文', ts: 1, status: 'done' })
    const reopened = new SessionStore(dir)
    expect(reopened.meta(id)).toMatchObject({ turnCount: 1 })
    expect(reopened.get(id)).not.toHaveProperty('turnCount')
  })

  it('只有过期的有轮次索引时，缺失、损坏或实际为空的正文不能让项目保持初始化', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    for (const content of ['missing', 'broken', 'empty']) {
      const s = store.create('p', 'local')
      store.appendTurn(s.id, { id: 't', role: 'user', text: '旧历史', ts: 1, status: 'done' })
      const path = join(dir, 'sessions', `${s.id}.json`)
      if (content === 'missing') rmSync(path)
      else writeFileSync(path, content === 'broken' ? '{bad' : JSON.stringify(s))
    }
    const loaded = new SessionStore(dir)
    expect(loaded.hasConversation()).toBe(false)
    expect(loaded.list()).toHaveLength(3)
    expect(loaded.findWithTurns()).toBeUndefined()
  })

  it('正文先于索引落盘：重开时过期的零计数不能隐藏可延续记录或初始化标记', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const s = store.create('p', 'local')
    const path = join(dir, 'sessions', 'index.json')
    const old = readFileSync(path)
    store.appendTurn(s.id, { id: 't', role: 'user', text: '刚发出的消息', ts: 1, status: 'done' })
    writeFileSync(path, old)
    expect.soft(new SessionStore(dir).findWithTurns(s.id)?.id).toBe(s.id)
    writeFileSync(path, old)
    expect(new SessionStore(dir).hasConversation()).toBe(true)
    expect(new SessionStore(dir).meta(s.id)).toMatchObject({ turnCount: 1 })
  })

  it('早期新建的空会话没有网址和计数：打开不全读，查询一次后复用补齐的索引', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const old = Array.from({ length: 12 }, () => store.create('p', 'local'))
    const index = join(dir, 'sessions', 'index.json')
    const entries = old.map(s => ({ ...s, turns: undefined }))
    writeFileSync(index, JSON.stringify(entries))
    const reads = vi.spyOn(SessionStore.prototype, 'get')
    try {
      const loaded = new SessionStore(dir)
      expect.soft(reads.mock.calls.length).toBeLessThan(old.length)
      expect(loaded.findWithTurns()).toBeUndefined()
      reads.mockClear()
      expect(new SessionStore(dir).findWithTurns()).toBeUndefined()
      expect(reads).not.toHaveBeenCalled()
    } finally {
      reads.mockRestore()
    }
  })

  it('查询旧会话后列表能恢复导航，不必重复解析全部历史', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const old = Array.from({ length: 10 }, () => store.create('p', 'local'))
    const id = old.at(-1)!.id
    store.update(id, s => ({ ...s, providerUrl: 'local:chat' }))
    writeFileSync(join(dir, 'sessions', 'index.json'), JSON.stringify(old.map(s => ({ ...s, turns: undefined }))))
    const loaded = new SessionStore(dir)
    expect(loaded.get(id)?.providerUrl).toBe('local:chat')
    expect(loaded.list().find(m => m.id === id)?.providerUrl).toBe('local:chat')
  })

  it('兼容无效计数，延续补读旧记录只写一次索引，再次打开无需反复读取空正文', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const s = store.create('p', 'local')
    for (let i = 0; i < 6; i++) store.create('p', 'local')
    const path = join(dir, 'sessions', 'index.json')
    const old = JSON.parse(readFileSync(path, 'utf8'))
    for (const m of old) delete m.turnCount
    old[0].turnCount = '0'
    writeFileSync(path, JSON.stringify(old))
    const loaded = new SessionStore(dir)
    const writes = vi.spyOn(loaded as unknown as { saveIndex(): void }, 'saveIndex')
    expect(loaded.findWithTurns(s.id)).toBeUndefined()
    expect.soft(writes).toHaveBeenCalledTimes(1)
    const reopened = new SessionStore(dir)
    const reads = vi.spyOn(reopened, 'get')
    expect(reopened.hasConversation()).toBe(false)
    expect(reopened.findWithTurns()).toBeUndefined()
    expect(reads).not.toHaveBeenCalled()
  })

  it('读到错配的正文或更新回调改变身份时不能覆盖其他会话', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const s = store.create('p', 'local'), other = store.create('p', 'local')
    expect(() => store.update(s.id, current => ({ ...current, id: other.id }))).toThrow()
    expect(() => store.update(s.id, current => ({ ...current, projectId: 'other' }))).toThrow()
    writeFileSync(join(dir, 'sessions', `${s.id}.json`), JSON.stringify(other))
    expect(store.get(s.id)).toBeNull()
    expect(() => store.rename(s.id, '新标题')).toThrow()
    expect(store.get(other.id)).toEqual(other)
  })

  it('手动重命名会锁定标题并同步到索引', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const created = store.create('proj_x', 'deepseek')
    store.rename(created.id, '修复登录问题')

    expect(store.get(created.id)?.title).toBe('修复登录问题')
    expect(store.get(created.id)?.titleLocked).toBe(true)
    expect(store.meta(created.id)?.titleLocked).toBe(true)

    store.update(created.id, (s) => ({ ...s, systemPromptSent: true }))
    expect(store.meta(created.id)?.systemPromptSent).toBe(true)

    const reloaded = new SessionStore(dir)
    expect(reloaded.meta(created.id)?.title).toBe('修复登录问题')
    expect(reloaded.meta(created.id)?.titleLocked).toBe(true)
    expect(reloaded.meta(created.id)?.systemPromptSent).toBe(true)
  })

  it('update 会把 accountId 等字段同步进索引', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const created = store.create('proj_x', 'deepseek', undefined, 'acc_a')
    store.update(created.id, (s) => ({ ...s, accountId: '__default__' }))
    expect(store.meta(created.id)?.accountId).toBe('__default__')
    const reloaded = new SessionStore(dir)
    expect(reloaded.meta(created.id)?.accountId).toBe('__default__')
  })

  it('index.json 缺失时从会话文件重建，不隐藏历史会话', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const created = store.create('proj_x', 'deepseek')
    const indexPath = join(dir, 'sessions', 'index.json')
    rmSync(indexPath)

    const reloaded = new SessionStore(dir)
    expect(reloaded.list()).toHaveLength(1)
    expect(reloaded.get(created.id)?.id).toBe(created.id)

    const next = reloaded.create('proj_x', 'deepseek')
    const final = new SessionStore(dir)
    expect(final.list().map((s) => s.id)).toEqual(expect.arrayContaining([created.id, next.id]))
  })

  it('index.json 损坏时从会话文件重建，不丢历史会话', () => {
    const dir = tmp()
    const store = new SessionStore(dir)
    const created = store.create('proj_x', 'deepseek')
    store.appendTurn(created.id, { id: 'turn_1', role: 'user', text: 'hi', ts: Date.now(), status: 'done' })
    writeFileSync(join(dir, 'sessions', 'index.json'), '{ broken', 'utf-8')

    const reloaded = new SessionStore(dir)
    expect(reloaded.list().map((m) => m.id)).toContain(created.id)
    expect(reloaded.get(created.id)?.turns).toHaveLength(1)
    expect(reloaded.meta(created.id)?.providerId).toBe('deepseek')
  })
})
