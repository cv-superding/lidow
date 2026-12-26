import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTick } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerHandlers } from '@main/app/handlers'
import type { AppContext } from '@main/app/context'
import { SessionStore } from '@main/session/store'
import type { Session } from '@shared/types'

vi.mock('electron', () => ({ nativeTheme: { themeSource: 'dark' } }))

const dirs: string[] = []
function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lidow-cleanup-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function handlers(store: SessionStore, lastSessionId = '', running: string[] = [], bound = '') {
  const ipc = new Map<string, (...args: never[]) => unknown>()
  const unbind = vi.fn()
  const context = {
    settings: { get: () => ({ theme: 'dark' }) },
    lastSessionId,
    projectAvailable: () => true,
    sessionStoreOf: () => store,
    sessionOf: (id: string) => store.get(id),
    loop: { isRunning: (id: string) => running.includes(id), compactNow: vi.fn<(id: string) => Promise<void>>() },
    overlay: { wcIdOfSession: (id: string) => id === bound ? 7 : undefined, unbindSession: unbind }
  }
  registerHandlers((name, fn) => ipc.set(name, fn), context as unknown as AppContext)
  return {
    create: ipc.get('createSession') as (project: string, provider: string, parent?: string) => Session,
    compact: ipc.get('compactSession') as (id: string) => Promise<Session>,
    cleanup: ipc.get('cleanupEmptySessions') as (project: string, keep?: string) => Promise<number>,
    context,
    unbind
  }
}

const turn = { id: 'turn_a', role: 'user', text: '正文不能丢', ts: 1, status: 'done' } as const

describe('手动压缩返回值', () => {
  function pendingCompact() {
    const store = new SessionStore(project())
    const { id } = store.create('p', 'local')
    const actions = handlers(store)
    let finish!: () => void, fail!: (reason: Error) => void
    const work = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject })
    void work.catch(() => {}) // 即使被测 handler 丢弃 Promise，测试也不会产生未处理的拒绝。
    actions.context.loop.compactNow.mockReturnValue(work)
    return { id, store, finish, fail, result: Promise.resolve(actions.compact(id)) }
  }

  it('等压缩落盘后才返回新快照', async () => {
    const { id, store, result, finish } = pendingCompact()
    await nextTick()
    store.update(id, s => ({ ...s, compactedTurns: 5 }))
    finish()
    await expect(result).resolves.toMatchObject({ id, compactedTurns: 5 })
  })

  it('压缩失败原样拒绝，不把旧快照当成功', async () => {
    const { result, fail } = pendingCompact()
    const error = new Error('压缩写入失败')
    fail(error)
    await expect(result).rejects.toBe(error)
  })

  it('压缩期间删除会话时拒绝，不能返回旧快照或 null', async () => {
    const { id, store, result, finish } = pendingCompact()
    store.delete(id)
    finish()
    await expect(result).rejects.toThrow('会话不存在')
  })
})

describe('新建和清理会话', () => {
  it('重开项目后，新建和清理不读取有轮次、仅网页对话或仅已初始化的历史正文', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const create = (): string => store.create('p', 'deepseek').id
    const local = create()
    store.appendTurn(local, turn)
    store.update(create(), s => ({ ...s, providerUrl: 'https://example.org/chat/1' }))
    store.update(create(), s => ({ ...s, systemPromptSent: true }))
    const reopened = new SessionStore(dir)
    const read = vi.spyOn(reopened, 'get')
    const actions = handlers(reopened)
    const next = actions.create('p', 'deepseek')
    expect(await actions.cleanup('p', next.id)).toBe(0)
    expect(read).not.toHaveBeenCalled()
    expect(reopened.list()).toHaveLength(4)
    expect(reopened.get(local)?.turns).toEqual([turn])
  })

  it('兼容旧索引：无轮次统计的本地历史只补读一次，下次启动仍能跳过', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const id = store.create('p', 'deepseek').id
    store.appendTurn(id, turn)
    const path = join(dir, 'sessions', 'index.json')
    const legacy = JSON.parse(readFileSync(path, 'utf8'))
    delete legacy[0].turnCount
    writeFileSync(path, JSON.stringify(legacy))
    const loaded = new SessionStore(dir)
    // 打开项目不应把升级成本前移到启动阶段。
    expect(readFileSync(path, 'utf8')).toBe(JSON.stringify(legacy))
    const firstRead = vi.spyOn(loaded, 'get')
    const next = handlers(loaded).create('p', 'deepseek')
    expect(firstRead).toHaveBeenCalledExactlyOnceWith(id)
    const reopened = new SessionStore(dir)
    const read = vi.spyOn(reopened, 'get')
    expect(await handlers(reopened).cleanup('p', next.id)).toBe(0)
    expect(read).not.toHaveBeenCalled()
    expect(reopened.get(id)?.turns).toEqual([turn])
  })

  it('自动回收分批补读旧历史，跳过损坏文件仍有进展；显式清理一次处理剩余空壳', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const old = Array.from({ length: 24 }, () => store.create('p', 'deepseek').id)
    for (const id of old.slice(6, 20)) store.appendTurn(id, turn)
    for (const id of old.slice(0, 6)) writeFileSync(join(dir, 'sessions', `${id}.json`), '{broken')
    const path = join(dir, 'sessions', 'index.json')
    const legacy = JSON.parse(readFileSync(path, 'utf8'))
    for (const m of legacy) delete m.turnCount
    writeFileSync(path, JSON.stringify(legacy))

    const loaded = new SessionStore(dir)
    const read = vi.spyOn(loaded, 'get')
    const actions = handlers(loaded)
    let active = actions.create('p', 'deepseek')
    expect(read.mock.calls.length).toBeLessThan(old.length)
    expect(loaded.list().length).toBeGreaterThan(21)
    for (let i = 0; i < 2; i++) active = actions.create('p', 'deepseek')
    expect(read.mock.calls.some(([id]) => old.slice(6, 20).includes(id))).toBe(true)
    const left = old.slice(20).filter((id) => loaded.meta(id))
    expect(left.length).toBeGreaterThan(0)
    expect(await actions.cleanup('p', active.id)).toBe(left.length)
    const reopened = new SessionStore(dir)
    expect(reopened.list()).toHaveLength(21)
    for (const id of old.slice(6, 20)) expect(reopened.get(id)?.turns).toEqual([turn])
    for (const id of old.slice(0, 6)) expect(reopened.meta(id)).toBeDefined()
  })

  it('大量已知空壳也不能阻塞新建；反复新建会绕过损坏文件继续回收，创建与回收共写一次索引', () => {
    const dir = project()
    const store = new SessionStore(dir)
    const ids = Array.from({ length: 20 }, () => store.create('p', 'deepseek').id)
    for (const id of ids.slice(0, 6)) writeFileSync(join(dir, 'sessions', `${id}.json`), '{broken')
    const loaded = new SessionStore(dir)
    const read = vi.spyOn(loaded, 'get')
    const writes = vi.spyOn(loaded as unknown as { saveIndex(): void }, 'saveIndex')
    const actions = handlers(loaded)
    for (let i = 0; i < 3; i++) {
      const created = actions.create('p', 'deepseek')
      expect.soft(read.mock.calls.length).toBeLessThanOrEqual(4)
      expect.soft(writes).toHaveBeenCalledTimes(1)
      read.mockClear()
      writes.mockClear()
      const disk = new SessionStore(dir)
      expect(disk.get(created.id)).toEqual(created)
      expect(disk.list()).toEqual(loaded.list())
    }
    expect(ids.slice(6).some(id => !loaded.meta(id))).toBe(true)
    for (const id of ids.slice(0, 6)) expect(loaded.meta(id)).toBeDefined()
  })

  it('自动和手动清理保留手动命名、压缩历史及正文中才有的保护标记', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const named = store.create('p', 'deepseek')
    store.rename(named.id, '准备写的方案')
    const compacted = store.create('p', 'deepseek')
    store.update(compacted.id, s => ({ ...s, compactedTurns: 3 }))
    const external = store.create('p', 'deepseek')
    writeFileSync(join(dir, 'sessions', `${external.id}.json`), JSON.stringify({
      ...external, titleLocked: true, title: '下次继续'
    }))
    const actions = handlers(store)
    const next = actions.create('p', 'deepseek')
    expect(await actions.cleanup('p', next.id)).toBe(0)
    const disk = new SessionStore(dir)
    expect(disk.get(named.id)?.title).toBe('准备写的方案')
    expect(disk.get(compacted.id)?.compactedTurns).toBe(3)
    expect(disk.get(external.id)?.title).toBe('下次继续')
  })

  it('两个窗口同时清理并在中途新建：不重复计数、互不删除对方保留的会话', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const ids = Array.from({ length: 16 }, () => store.create('p', 'deepseek').id)
    const actions = handlers(store)
    const first = actions.cleanup('p', ids[0])
    const second = actions.cleanup('p', ids[1])
    const created = actions.create('p', 'deepseek')
    const counts = await Promise.all([first, second])
    const disk = new SessionStore(dir)
    expect(disk.list().map(m => m.id).sort()).toEqual([ids[0], ids[1], created.id].sort())
    expect(counts[0]! + counts[1]!).toBe(14)
    expect(actions.unbind).toHaveBeenCalledTimes(14)
  })

  it('更早的索引缺少网址和初始化标记时，恢复导航不能把已初始化会话判为空', () => {
    const dir = project()
    const store = new SessionStore(dir)
    const id = store.create('p', 'deepseek').id
    store.update(id, (s) => ({ ...s, systemPromptSent: true }))
    const path = join(dir, 'sessions', 'index.json')
    const legacy = JSON.parse(readFileSync(path, 'utf8'))
    delete legacy[0].systemPromptSent
    delete legacy[0].providerUrl
    delete legacy[0].turnCount
    writeFileSync(path, JSON.stringify(legacy))
    expect(new SessionStore(dir).hasConversation()).toBe(true)
    expect(new SessionStore(dir).hasConversation()).toBe(true)
  })

  it('旧索引已有网页地址或初始化标记，无需读取正文也能辨认项目状态', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    store.update(store.create('p', 'deepseek').id, s => ({ ...s, providerUrl: 'https://example.org/chat/1' }))
    store.update(store.create('p', 'deepseek').id, s => ({ ...s, systemPromptSent: true }))
    const path = join(dir, 'sessions', 'index.json')
    const legacy = JSON.parse(readFileSync(path, 'utf8'))
    for (const meta of legacy) delete meta.turnCount
    writeFileSync(path, JSON.stringify(legacy))
    const loaded = new SessionStore(dir)
    const read = vi.spyOn(loaded, 'get')
    expect(loaded.hasConversation()).toBe(true)
    expect(await handlers(loaded).cleanup('p')).toBe(0)
    expect(read).not.toHaveBeenCalled()
    expect(loaded.list()).toHaveLength(2)
  })

  it('文件和索引的修改时间一致也不能跳过删除前的内容核对', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const local = store.create('p', 'deepseek')
    const file = join(dir, 'sessions', `${local.id}.json`)
    writeFileSync(file, JSON.stringify({ ...local, turns: [turn] }))
    const path = join(dir, 'sessions', 'index.json')
    const stale = JSON.parse(readFileSync(path, 'utf8'))
    stale[0].fileMtimeMs = statSync(file).mtimeMs
    writeFileSync(path, JSON.stringify(stale))
    const reopened = new SessionStore(dir)
    expect(await handlers(reopened).cleanup('p')).toBe(0)
    expect(reopened.get(local.id)?.turns).toEqual([turn])
    expect(new SessionStore(dir).meta(local.id)).toMatchObject({ turnCount: 1 })
  })

  it('清理跳过缺轮次、错配 ID、已归档的正文，避免把异常数据当空壳', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    for (const change of [{ turns: null }, { id: 'other' }, { archived: true }]) {
      const record = store.create('p', 'deepseek')
      writeFileSync(join(dir, 'sessions', `${record.id}.json`), JSON.stringify({ ...record, ...change }))
    }
    expect(await handlers(store).cleanup('p')).toBe(0)
    expect(store.list()).toHaveLength(3)
  })

  it('旧索引缺少初始化状态时，补读后多次检查的结论一致', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const id = store.create('p', 'deepseek').id
    store.update(id, (s) => ({ ...s, systemPromptSent: true }))
    const path = join(dir, 'sessions', 'index.json')
    const legacy = JSON.parse(readFileSync(path, 'utf8'))
    delete legacy[0].systemPromptSent
    delete legacy[0].turnCount
    writeFileSync(path, JSON.stringify(legacy))
    const loaded = new SessionStore(dir)
    const read = vi.spyOn(loaded, 'get')
    expect(loaded.hasConversation()).toBe(true)
    expect(loaded.hasConversation()).toBe(true)
    expect(read).toHaveBeenCalledExactlyOnceWith(id)
    expect(await handlers(loaded).cleanup('p')).toBe(0)
  })

  it('会话文件与索引的平台或项目不符时不能作为延续来源', () => {
    const dir = project()
    const store = new SessionStore(dir)
    const current = store.create('p', 'deepseek')
    const s = store.appendTurn(current.id, turn)
    const path = join(dir, 'sessions', `${s.id}.json`)
    for (const change of [{ providerId: 'other' }, { projectId: 'other' }]) {
      writeFileSync(path, JSON.stringify({ ...s, ...change }))
      expect(store.findWithTurns(current.id, 'deepseek')).toBeUndefined()
    }
  })

  it('索引从正文重建后仍能跳过历史；清空轮次后可以回收', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const id = store.create('p', 'deepseek').id
    store.appendTurn(id, turn)
    rmSync(join(dir, 'sessions', 'index.json'))
    const reopened = new SessionStore(dir)
    const read = vi.spyOn(reopened, 'get')
    const actions = handlers(reopened)
    expect(await actions.cleanup('p')).toBe(0)
    expect(read).not.toHaveBeenCalled()
    reopened.update(id, s => ({ ...s, turns: [] }))
    expect(await actions.cleanup('p')).toBe(1)
    expect(new SessionStore(dir).list()).toEqual([])
  })

  it('延续优先用当前对话，否则只检查同平台最近的可读历史，兼容无计数的旧索引', () => {
    const dir = project()
    const store = new SessionStore(dir)
    const first = store.create('p', 'deepseek').id
    const recent = store.create('p', 'deepseek').id
    const other = store.create('p', 'claude').id
    const empty = store.create('p', 'deepseek').id
    for (const id of [first, recent, other]) store.appendTurn(id, turn)
    const path = join(dir, 'sessions', 'index.json')
    const legacy = JSON.parse(readFileSync(path, 'utf8'))
    for (const [i, meta] of legacy.entries()) {
      meta.updatedAt = i
      if (meta.id !== empty) delete meta.turnCount
    }
    writeFileSync(path, JSON.stringify(legacy))
    const loaded = new SessionStore(dir)
    expect(loaded.hasConversation()).toBe(true)
    const read = vi.spyOn(loaded, 'get')
    expect(loaded.findWithTurns(first, 'deepseek')?.id).toBe(first)
    expect(loaded.findWithTurns(empty, 'deepseek')?.id).toBe(recent)
    expect(read).not.toHaveBeenCalledWith(other)
    expect(read).not.toHaveBeenCalledWith(empty)
    rmSync(join(dir, 'sessions', `${recent}.json`))
    expect(loaded.findWithTurns(recent, 'deepseek')?.id).toBe(first)
    expect(loaded.findWithTurns(first, 'missing')).toBeUndefined()
  })

  it('手动清理时保护中途选中、开始运行、写入或新建的会话', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const ids = Array.from({ length: 12 }, () => store.create('p', 'deepseek').id)
    const running: string[] = []
    const actions = handlers(store, '', running)
    const selected = ids[9]!, busy = ids[10]!, edited = ids[11]!
    const changed = nextTick().then(() => {
      actions.context.lastSessionId = selected
      running.push(busy)
      store.appendTurn(edited, turn)
      return store.create('p', 'deepseek').id
    })
    const [removed, created] = await Promise.all([actions.cleanup('p'), changed])
    expect(removed).toBe(9)
    const reopened = new SessionStore(dir)
    expect(reopened.list().map((m) => m.id).sort()).toEqual([selected, busy, edited, created].sort())
    expect(reopened.get(edited)?.turns).toEqual([turn])
  })

  it('清理期间项目被重开时，旧清理不能改写重开后的索引', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const ids = Array.from({ length: 12 }, () => store.create('p', 'deepseek').id)
    const actions = handlers(store)
    const changed = nextTick().then(() => {
      const replacement = new SessionStore(dir)
      actions.context.sessionStoreOf = () => replacement
      return replacement.create('p', 'deepseek').id
    })
    const [removed, created] = await Promise.all([actions.cleanup('p'), changed])
    expect(removed).toBeLessThan(ids.length)
    const reopened = new SessionStore(dir)
    expect(reopened.get(created)?.id).toBe(created)
    expect(reopened.list()).toHaveLength(ids.length - removed + 1)
    for (const m of reopened.list()) expect(reopened.get(m.id)?.id).toBe(m.id)
  })

  it('清理失效时首批也不能动文件；异常退出后可重试', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const session = store.create('p', 'deepseek')
    expect(await store.cleanupEmptyBatched(() => false, () => false)).toEqual([])
    expect(new SessionStore(dir).get(session.id)).toEqual(session)
    expect(await store.cleanupEmptyBatched(() => false)).toEqual([session.id])
  })

  it('手动清理开始后即使中途自动新建，仍按原快照保护刚编辑的空会话', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const ids = Array.from({ length: 10 }, () => store.create('p', 'deepseek').id)
    const actions = handlers(store)
    const pending = actions.cleanup('p', ids[9])
    store.update(ids[8]!, s => ({ ...s, title: '编辑中' }))
    const next = actions.create('p', 'deepseek')
    expect(await pending).toBe(8)
    expect(new SessionStore(dir).list().map(m => m.id).sort()).toEqual([ids[8], ids[9], next.id].sort())
  })

  it('分批清理让出事件循环，并在每批重新检查保护条件', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const ids = Array.from({ length: 12 }, () => store.create('p', 'deepseek').id)
    const protectedId = ids.at(-1)!
    let yielded = false
    let checks = 0
    setImmediate(() => {
      yielded = true
    })
    const removed = await store.cleanupEmptyBatched(
      (id) => {
        checks++
        return yielded && id === protectedId
      },
      undefined,
      3
    )
    expect(yielded).toBe(true)
    expect(checks).toBeGreaterThan(ids.length)
    expect(removed).toHaveLength(ids.length - 1)
    expect(store.meta(protectedId)).toBeDefined()
  })

  it('只回收同平台未使用的空会话，跳过当前、承载中、执行中、归档和分叉时的会话', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const create = (): string => store.create('p', 'deepseek').id
    const last = create(), running = create(), bound = create(), archived = create()
    const empty = create(), other = store.create('p', 'claude').id
    store.update(archived, s => ({ ...s, archived: true }))
    const actions = handlers(store, last, [running], bound)
    const fork = actions.create('p', 'deepseek', last)
    expect(store.get(empty)).not.toBeNull()
    const next = actions.create('p', 'deepseek')
    expect(store.get(empty)).toBeNull()
    expect(store.get(fork.id)).toBeNull()
    expect(store.get(other)).not.toBeNull()
    expect(await actions.cleanup('p', last)).toBe(2)
    expect(actions.unbind.mock.calls.flat().sort()).toEqual([other, next.id].sort())
    const reopened = new SessionStore(dir)
    for (const id of [last, running, bound, archived]) expect(reopened.get(id)?.id).toBe(id)
    for (const id of [empty, fork.id, next.id, other]) {
      expect(reopened.meta(id)).toBeUndefined()
      expect(existsSync(join(dir, 'sessions', `${id}.json`))).toBe(false)
    }
  })

  it('索引中的空记录不能作为删除依据，保留外部更新的历史、网页对话和损坏文件', async () => {
    const dir = project()
    const store = new SessionStore(dir)
    const local = store.create('p', 'deepseek'), web = store.create('p', 'deepseek')
    const bad = store.create('p', 'deepseek')
    const file = (s: Session): string => join(dir, 'sessions', `${s.id}.json`)
    writeFileSync(file(local), JSON.stringify({ ...local, turns: [turn] }))
    writeFileSync(file(web), JSON.stringify({ ...web, providerUrl: 'https://example.org/chat/2' }))
    writeFileSync(file(bad), '{broken')
    expect(await handlers(store).cleanup('p')).toBe(0)
    expect(store.get(local.id)?.turns).toEqual([turn])
    expect(store.get(web.id)?.providerUrl).toBe('https://example.org/chat/2')
    expect(readFileSync(file(bad), 'utf8')).toBe('{broken')
  })
})
