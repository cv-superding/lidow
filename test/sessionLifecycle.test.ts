import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTick } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppContext } from '@main/app/context'
import { registerHandlers } from '@main/app/handlers'
import { SessionStore } from '@main/session/store'

// 只用本地项目/会话方法，不调用 init，不创建 Electron 服务或项目文档。
vi.mock('electron', () => ({ nativeTheme: { themeSource: 'dark' } }))
vi.mock('@main/app/platform', () => ({ HotkeyManager: { defaults: () => ({}) } }))
vi.mock('@main/bridge/overlayManager', () => ({ OverlayManager: class {} }))
vi.mock('@main/infra/vault', () => ({}))

const dirs: string[] = []
function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'lidow-lifecycle-'))
  dirs.push(root)
  return root
}
afterEach(() => {
  for (const root of dirs.splice(0)) rmSync(root, { recursive: true, force: true })
})
const turn = { id: 't', role: 'user', text: '本地历史', ts: 1, status: 'done' } as const

function fixture() {
  const ctx = new AppContext()
  const state = { activeProjectId: null as string | null }
  const bindings = new Map<number, string>()
  const running = new Set<string>()
  const send = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const compact = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined)
  const overlay = {
    boundSessionIds: () => [...bindings.values()],
    sessionOfWebContents: (wc: number) => bindings.get(wc),
    wcIdOfSession: (id: string) => [...bindings].find(([, sid]) => id === sid)?.[0],
    bindSession: (id: string, wc: number) => bindings.set(wc, id),
    unbindSession: (id: string) => {
      for (const [wc, sid] of bindings) if (sid === id) bindings.delete(wc)
    },
    suppressPage: vi.fn(), abortReply: vi.fn(), sendToPage: send
  }
  Object.assign(ctx, {
    projectStore: { get: () => state, set: (patch: object) => Object.assign(state, patch) },
    settings: { get: () => ({ theme: 'dark', autoContinue: { handoffPrompt: '继续' } }) },
    overlay,
    projectChats: { removeProject: vi.fn() },
    loop: {
      isRunning: (id: string) => running.has(id), runningSessionIds: () => [...running],
      stop: (id: string) => running.delete(id), compactNow: compact
    },
    initProjectScaffold: vi.fn(), systemPromptFor: () => '本地提示',
    configureOverlay: vi.fn(), landSession: vi.fn(), emit: vi.fn()
  })
  const ipc = new Map<string, (...args: never[]) => unknown>()
  registerHandlers((name, fn) => ipc.set(name, fn), ctx)
  const project = ctx.openProject(tempRoot())
  const store = ctx.sessionStoreOf(project.id)
  const create = (provider = 'local') => store.create(project.id, provider).id
  return {
    ctx, project, store, create, bindings, running, send, compact,
    bind: ipc.get('bindSession') as (id: string, wc: number) => void,
    rename: ipc.get('renameSession') as (id: string, title: string) => void,
    cleanup: ipc.get('cleanupEmptySessions') as (id: string) => Promise<number>,
    resume: () => ctx['continueProjectInNewChat'](7)
  }
}

describe('本地会话生命周期', () => {
  it('清理首批后切项目并切回，同一路径的旧清理不能继续删文件或覆盖新索引', async () => {
    const { ctx, project, create, cleanup } = fixture()
    const ids = Array.from({ length: 12 }, () => create())
    const pending = cleanup(project.id)
    await nextTick()
    ctx.openProject(tempRoot())
    ctx.openProject(project.root)
    const added = ctx.sessionStoreOf(project.id).create(project.id, 'local')
    const count = await pending
    expect(count).toBeGreaterThan(0)
    expect(count).toBeLessThan(ids.length)
    const disk = new SessionStore(join(project.root, '.lidow'))
    expect(disk.list()).toHaveLength(ids.length - count + 1)
    expect(disk.get(added.id)).toEqual(added)
    for (const m of disk.list()) expect(disk.get(m.id)?.id).toBe(m.id)
  })

  it('关闭项目解绑并清除初始化缓存，重开重新加载磁盘而非覆盖新会话', () => {
    const { ctx, project, store, create, bindings, running } = fixture()
    const prior = create()
    store.appendTurn(prior, turn)
    expect(ctx.projectInitialized(project.id)).toBe(true)
    bindings.set(7, prior)
    running.add(prior)
    ctx.lastSessionId = prior
    ctx.closeProject(project.id)
    expect.soft([bindings.size, running.size, ctx.lastSessionId]).toEqual([0, 0, ''])
    const external = new SessionStore(join(project.root, '.lidow'))
    external.delete(prior)
    const next = external.create(project.id, 'local')
    ctx.openProject(project.root)
    expect.soft(ctx.projectInitialized(project.id)).toBe(false)
    expect(ctx.sessionOf(next.id)).toEqual(next)
  })

  it('从列表移除但保留文件，再次打开目录后原会话仍归属该项目', () => {
    const { ctx, project, store, create } = fixture()
    const prior = create()
    store.appendTurn(prior, turn)
    ctx.openProject(tempRoot())
    ctx.removeProject(project.id)
    const reopened = ctx.openProject(project.root)
    expect(ctx.sessionOf(prior)?.projectId).toBe(reopened.id)
    expect(ctx.sessionStoreOf(reopened.id).get(prior)?.turns).toEqual([turn])
  })

  it('拷贝项目里的异属索引不参加回收、初始化或延续，写入新会话也保留原文件和索引', async () => {
    const { ctx, project, store, create } = fixture()
    const empty = create(), used = create()
    store.appendTurn(used, turn)
    const copyRoot = tempRoot()
    const path = (root: string, id: string) => join(root, '.lidow', 'sessions', `${id}.json`)
    mkdirSync(join(copyRoot, '.lidow', 'sessions'), { recursive: true })
    for (const id of [empty, used, 'index']) {
      writeFileSync(path(copyRoot, id), readFileSync(path(project.root, id)))
    }
    const other = ctx.openProject(copyRoot)
    const local = ctx.sessionStoreOf(other.id)
    expect(local.list()).toHaveLength(0)
    expect.soft(ctx.projectInitialized(other.id)).toBe(false)
    expect.soft(local.findWithTurns()).toBeUndefined()
    expect.soft(await local.cleanupEmptyBatched(() => false)).toEqual([])
    local.create(other.id, 'local')
    expect(local.list()).toHaveLength(1)
    expect(existsSync(path(copyRoot, empty))).toBe(true)
    const kept = JSON.parse(readFileSync(path(copyRoot, 'index'), 'utf8'))
    expect(kept).toHaveLength(3)
  })

  it('先命中的索引只有同名残留项，重命名和工具目录必须指向真实会话', () => {
    const { ctx, project, rename } = fixture()
    const other = ctx.openProject(tempRoot())
    const owner = ctx.sessionStoreOf(other.id)
    const s = owner.create(other.id, 'local')
    const index = join(project.root, '.lidow', 'sessions', 'index.json')
    writeFileSync(index, JSON.stringify([{ ...owner.meta(s.id), projectId: project.id }]))
    ctx['sessionStores'].delete(project.id)
    ctx.openProject(project.root)
    const read = vi.spyOn(owner, 'get')
    expect.soft(ctx.toolCtx(s.id).projectRoot).toBe(other.root)
    expect(read).not.toHaveBeenCalled()
    ctx.sessionStoreOf(other.id).appendTurn(s.id, turn)
    expect(ctx.sessionOf(s.id)?.projectId).toBe(other.id)
    rename(s.id, '正确项目')
    expect(owner.get(s.id)?.title).toBe('正确项目')
  })

  it('换绑只回收确认废弃的同项目空壳，不重读非空正文，不删受保护记录', () => {
    const { ctx, store, create, bind, bindings, running } = fixture()
    const next = create(), prior = create(), named = create(), busy = create(), last = create()
    const abandoned = create(), archived = create()
    store.appendTurn(prior, turn)
    store.rename(named, '保留标题')
    store.update(archived, s => ({ ...s, archived: true }))
    running.add(busy)
    ctx.lastSessionId = last
    const read = vi.spyOn(store, 'get')
    for (const id of [prior, named, busy, last, archived, abandoned]) {
      bindings.set(7, id)
      bind(next, 7)
      expect(bindings.get(7)).toBe(next)
    }
    expect.soft(read).not.toHaveBeenCalledWith(prior)
    for (const id of [prior, named, busy, last, archived]) expect.soft(store.meta(id), id).toBeDefined()
    expect(store.meta(abandoned)).toBeUndefined()
  })

  it('旧绑定请求迟到时，不能停掉新项目任务或把它的会话换走', () => {
    const { ctx, create, bind, bindings, running } = fixture()
    const oldId = create()
    const other = ctx.openProject(tempRoot())
    const current = ctx.sessionStoreOf(other.id).create(other.id, 'local')
    bindings.set(7, current.id)
    running.add(current.id)
    bind(oldId, 7)
    expect(bindings.get(7)).toBe(current.id)
    expect(running.has(current.id)).toBe(true)
    expect(ctx.sessionOf(current.id)).toEqual(current)
    expect(ctx.sessionOf(oldId)).not.toBeNull()
  })

  it('延续压缩过程中切走再回来，不能创建或发送过时的延续消息', async () => {
    const { ctx, project, store, create, bindings, send, compact, resume } = fixture()
    const prior = create()
    store.appendTurn(prior, turn)
    bindings.set(7, prior)
    const pending = resume()
    expect(compact).toHaveBeenCalledWith(prior, false)
    ctx.openProject(tempRoot())
    ctx.openProject(project.root)
    await pending
    expect(send).not.toHaveBeenCalled()
    expect(ctx.sessionStoreOf(project.id).list()).toHaveLength(1)
    expect(ctx.lastSessionId).toBe('')
  })

  it('无绑定时按当前载体平台延续，不被其他平台的 lastSessionId 带走', async () => {
    const { ctx, store, create, send, compact, resume } = fixture()
    const desired = create(), last = create('elsewhere')
    store.appendTurn(desired, turn)
    store.appendTurn(last, turn)
    ctx.registerWebviewProvider(7, 'local')
    ctx.lastSessionId = last
    await resume()
    expect(compact).toHaveBeenCalledWith(desired, false)
    expect(send).toHaveBeenCalledOnce()
    expect(store.get(ctx.lastSessionId)).toMatchObject({ providerId: 'local', systemPromptSent: true })
  })

  it('初始化完成前已切换项目，不再写旧会话或通知新项目初始化成功', async () => {
    const { ctx, project, create, bindings, send } = fixture()
    const id = create()
    bindings.set(7, id)
    const pending = ctx.startProjectSession(id)
    expect(send).toHaveBeenCalledOnce()
    ctx.openProject(tempRoot())
    expect(await pending).toBe(false)
    expect(ctx.sessionStoreOf(project.id).get(id)?.turns).toEqual([])
    expect(ctx.emit).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'ui-pure-suggestion' }))
  })
})
