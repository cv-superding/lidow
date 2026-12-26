import { join } from 'node:path'
import { mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { nanoid } from 'nanoid'
import type { ChatTurn, Session, SessionMeta } from '@shared/types'

/** index.json 的元数据条目：turnCount 等只存在于索引；旧索引缺少计数时不能当作 0。 */
export type SessionIndexEntry = SessionMeta & {
  turnCount?: number
  fileSize?: number
  fileMtimeMs?: number
}
type IndexEntry = SessionIndexEntry

/**
 * 会话存储：每项目 sessions/<id>.json 单文件 + index.json 元数据索引。
 * 单文件粒度避免大 JSON 全量重写；血缘与压缩标记在 meta 上。
 */
export class SessionStore {
  private dir: string
  private index = new Map<string, IndexEntry>()
  private pendingRepair = false
  // 失败的候选不反复占用自动回收配额；手动清理、重写会话后仍能重试。
  private readonly skipped = new WeakSet<IndexEntry>()
  private cleanup?: { guards: ((id: string) => boolean)[]; done: Promise<string[]> }

  /** 移除后重新添加目录，只尝试恢复来源唯一的本地项目 id，不扫描会话正文。 */
  static previousProjectId(projectDir: string): string | undefined {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(projectDir, 'sessions', 'index.json'), 'utf8'))
      if (!Array.isArray(raw) || raw.length === 0) return undefined
      const entries = raw as { projectId?: unknown }[]
      const id = entries[0]?.projectId
      if (typeof id === 'string' && /^proj_[\w-]+$/.test(id) && entries.every((m) => m?.projectId === id)) {
        return id
      }
    } catch {
      // 新项目或索引不可读，不能猜测它属于哪个项目。
    }
    return undefined
  }

  constructor(projectDir: string, private readonly projectId?: string) {
    this.dir = join(projectDir, 'sessions')
    mkdirSync(this.dir, { recursive: true })
    this.loadIndex()
  }

  private get indexPath(): string {
    return join(this.dir, 'index.json')
  }

  private loadIndex(): void {
    try {
      const raw: unknown = JSON.parse(readFileSync(this.indexPath, 'utf-8'))
      if (!Array.isArray(raw)) throw new Error('index.json 不是数组')
      const arr = raw as IndexEntry[]
      this.index = new Map(arr.filter((m) => m && typeof m.id === 'string').map((m) => [m.id, m]))
      // 早期新建的空会话连 providerUrl 都没有。等实际打开或查询会话时再补齐。
      for (const meta of this.index.values()) {
        if (!Number.isSafeInteger(meta.turnCount) || (meta.turnCount ?? 0) < 0) delete meta.turnCount
      }
    } catch (e) {
      // index.json 缺失可能只是新项目，也可能是索引被误删；扫描会话文件
      // 能兼容两种情况，且不会为没有会话的新项目写出多余文件。
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        this.index = new Map()
        this.rebuildIndexFromFiles()
        return
      }
      // 索引损坏时绝不能直接清空：会话文件还在，必须重建索引，
      // 否则下次 saveIndex 会把只含新会话的索引写回去，旧会话永久消失。
      try {
        renameSync(this.indexPath, `${this.indexPath}.corrupt-${Date.now()}`)
      } catch {
        /* 文件不可移动 */
      }
      this.index = new Map()
      this.rebuildIndexFromFiles()
      console.warn('[lidow:session] index.json 损坏，已从会话文件重建:', String(e))
    }
  }

  /** 文件指纹只用于跳过未改变的正文；清理不能仅凭指纹删除。 */
  private stamp(id: string) {
    const file = statSync(this.fileOf(id), { throwIfNoEntry: false })
    return { fileSize: file?.size, fileMtimeMs: file?.mtimeMs }
  }

  private unchanged(m: IndexEntry): boolean {
    if (m.fileSize === undefined || m.fileMtimeMs === undefined) return false
    try {
      const file = this.stamp(m.id)
      return file.fileSize === m.fileSize && file.fileMtimeMs === m.fileMtimeMs
    } catch {
      return false
    }
  }

  /** 从已写入的会话计算索引，计数不写回正文。 */
  private metaOf(s: Session): IndexEntry {
    return {
      id: s.id,
      projectId: s.projectId,
      title: s.title,
      providerId: s.providerId,
      accountId: s.accountId,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      parentSessionId: s.parentSessionId,
      compactedTurns: s.compactedTurns,
      systemPromptSent: s.systemPromptSent,
      systemPromptVersion: s.systemPromptVersion,
      archived: s.archived,
      // 写空串而不是 undefined：JSON 会丢 undefined，启动回填逻辑会为每个
      // 没有网页地址的会话重读整份历史文件（大会话启动明显变慢）
      providerUrl: s.providerUrl ?? '',
      titleLocked: s.titleLocked,
      turnCount: s.turns.length,
      ...this.stamp(s.id)
    }
  }

  /** 从 sessions/*.json 重建内存索引（跳过 index.json 自身） */
  private rebuildIndexFromFiles(): void {
    let files: string[]
    try {
      files = readdirSync(this.dir)
    } catch {
      return
    }
    for (const file of files) {
      if (!file.endsWith('.json') || file === 'index.json') continue
      try {
        const s = JSON.parse(readFileSync(join(this.dir, file), 'utf-8')) as Session
        if (!s || `${s.id}.json` !== file || typeof s.id !== 'string' || !Array.isArray(s.turns)) continue
        this.index.set(s.id, this.metaOf(s))
      } catch {
        /* 损坏的会话文件跳过 */
      }
    }
    if (this.index.size > 0) this.saveIndex()
  }

  private saveIndex(): void {
    const tmp = `${this.indexPath}.tmp`
    writeFileSync(tmp, JSON.stringify([...this.index.values()], null, 2), 'utf-8')
    renameSync(tmp, this.indexPath)
    this.pendingRepair = false
  }

  private fileOf(sessionId: string): string {
    return join(this.dir, `${sessionId}.json`)
  }

  // 复制来的目录可能同时含有其他项目的历史；原样保留，但不参与本项目操作。
  private owns(m: IndexEntry): boolean {
    return !this.projectId || m.projectId === this.projectId
  }

  list(providerId?: string): SessionMeta[] {
    return [...this.index.values()]
      .filter((m) => this.owns(m) && !m.archived && (!providerId || m.providerId === providerId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  create(
    projectId: string,
    providerId: string,
    parentSessionId?: string,
    accountId?: string,
    protect?: (id: string) => boolean
  ): Session {
    if (this.projectId && projectId !== this.projectId) throw new Error('会话项目不匹配')
    const now = Date.now()
    const session: Session = {
      id: `sess_${nanoid(10)}`,
      projectId,
      title: '新会话',
      providerId,
      accountId,
      createdAt: now,
      updatedAt: now,
      parentSessionId,
      compactedTurns: 0,
      systemPromptSent: false,
      turns: []
    }
    // 先落会话文件再写索引：写文件失败时不要留下指向空会话的索引项
    this.writeSession(session)
    // 新文件成功后再回收；此时新会话还不在候选中，索引合并提交。
    if (protect && !parentSessionId) this.cleanupEmpty(protect, providerId, false)
    this.index.set(session.id, this.metaOf(session))
    this.saveIndex()
    return session
  }

  private matches(m: IndexEntry, s: Session): boolean {
    return Boolean(s && this.owns(m) && s.id === m.id && s.projectId === m.projectId &&
      s.providerId === m.providerId && Array.isArray(s.turns))
  }

  get(sessionId: string): Session | null {
    const m = this.index.get(sessionId)
    if (!m || !this.owns(m)) return null
    try {
      const s = JSON.parse(readFileSync(this.fileOf(sessionId), 'utf-8')) as Session
      if (!this.matches(m, s)) return null
      // 利用已读快照恢复旧记录；多条补读共用查询结束或下一次写操作的提交。
      if (!s.archived && (m.turnCount !== s.turns.length || m.providerUrl !== (s.providerUrl ?? '') ||
          m.systemPromptSent !== s.systemPromptSent || m.fileSize === undefined)) {
        this.syncActivity(m, s)
      }
      return s
    } catch {
      return null
    }
  }

  /** 索引里的会话元数据（不读整份会话文件，供按会话解析所属项目等热路径） */
  meta(sessionId: string): SessionIndexEntry | undefined {
    const m = this.index.get(sessionId)
    return m && this.owns(m) ? m : undefined
  }

  /** 同名残留索引不能抢走后续项目的路由；文件未变时不解析长正文。 */
  hasSession(id: string): boolean {
    const m = this.index.get(id)
    return Boolean(m && this.owns(m) && (this.unchanged(m) || this.get(id)))
  }

  private writeSession(session: Session): void {
    const tmp = `${this.fileOf(session.id)}.tmp`
    writeFileSync(tmp, JSON.stringify(session, null, 2), 'utf-8')
    renameSync(tmp, this.fileOf(session.id))
  }

  /** 回填、延续或清理时复核所属项目和平台。错配、损坏和已归档的文件一律保留。 */
  private readCandidate(m: IndexEntry): Session | null {
    const s = this.get(m.id)
    return s && !s.archived ? s : null
  }

  /** 升级旧记录只补活动标记，保留索引中的排序时间和标题。 */
  private syncActivity(meta: IndexEntry, session: Session): void {
    meta.turnCount = session.turns.length
    meta.providerUrl = session.providerUrl ?? ''
    meta.systemPromptSent = session.systemPromptSent
    Object.assign(meta, this.stamp(meta.id))
    this.pendingRepair = true
  }

  /** 已知有活动的记录优先，只有无法信任的候选才需要读取正文。 */
  hasConversation(): boolean {
    let found = false
    for (const active of [true, false]) {
      for (const m of this.index.values()) {
        if (!this.owns(m) || m.archived || Boolean(m.turnCount || m.providerUrl || m.systemPromptSent) !== active) continue
        if ((active || m.turnCount === 0) && this.unchanged(m)) {
          found = active
        } else {
          const s = this.readCandidate(m)
          found = Boolean(s && (s.turns.length || s.providerUrl || s.systemPromptSent))
        }
        if (found) break
      }
      if (found) break
    }
    if (this.pendingRepair) this.saveIndex()
    return found
  }

  /** 延续需要可读的本地正文。当前会话优先，命中即停，不读取其余历史。 */
  findWithTurns(currentId?: string, providerId?: string): SessionMeta | undefined {
    const usable = (m: IndexEntry): boolean => {
      if (!this.owns(m) || m.archived || (providerId && m.providerId !== providerId)) return false
      if (m.turnCount === 0 && this.unchanged(m)) return false
      return Boolean(this.readCandidate(m)?.turns.length)
    }
    const current = currentId ? this.index.get(currentId) : undefined
    const found = current && usable(current) ? current :
      this.list(providerId).find((m) => m.id !== currentId && usable(m))
    if (this.pendingRepair) this.saveIndex()
    return found
  }

  private possiblyEmpty(m: IndexEntry): boolean {
    return this.owns(m) && !m.archived && !m.titleLocked && !m.compactedTurns &&
      !m.turnCount && !m.providerUrl && !m.systemPromptSent
  }

  /** 索引只能排除有内容的会话。复核正文和删除之间不能让出事件循环。 */
  private recycle(m: IndexEntry): 'removed' | 'repaired' | 'kept' {
    const s = this.readCandidate(m)
    if (!s) {
      this.skipped.add(m)
      return 'kept'
    }
    if (s.turns.length || s.providerUrl || s.systemPromptSent || s.titleLocked || s.compactedTurns) {
      this.syncActivity(m, s)
      m.titleLocked = s.titleLocked
      m.compactedTurns = s.compactedTurns
      if (s.titleLocked) m.title = s.title
      return 'repaired'
    }
    try {
      unlinkSync(this.fileOf(m.id))
    } catch {
      // 文件不可写时保留索引，不能把清理失败当作成功。
      this.skipped.add(m)
      return 'kept'
    }
    this.index.delete(m.id)
    return 'removed'
  }

  /** 已知空壳和旧索引共享读取上限，优先处理上次新建后弃用的会话。 */
  cleanupEmpty(protectedSession: (id: string) => boolean, providerId: string, save = true): void {
    if (this.cleanup) return
    let dirty = false
    let budget = 4
    for (const legacy of [false, true]) {
      for (const m of this.index.values()) {
        if (!budget) break
        if (m.providerId !== providerId || (m.turnCount === undefined) !== legacy) continue
        if (!this.possiblyEmpty(m) || this.skipped.has(m) || protectedSession(m.id)) continue
        budget--
        if (this.recycle(m) !== 'kept') dirty = true
      }
    }
    if (dirty && save) this.saveIndex()
  }

  /** 并发清理共用一份快照，合并各窗口的保护条件；只由发起方计数和解绑。 */
  async cleanupEmptyBatched(
    protectedSession: (id: string) => boolean,
    isCurrent: () => boolean = () => true,
    batchSize = 4
  ): Promise<string[]> {
    if (this.cleanup) {
      this.cleanup.guards.push(protectedSession)
      await this.cleanup.done
      return []
    }
    const guards = [protectedSession]
    const done = this.cleanupBatches(id => guards.some(guard => guard(id)), isCurrent, batchSize)
    this.cleanup = { guards, done }
    try {
      return await done
    } finally {
      this.cleanup = undefined
    }
  }

  /** 每批前让出事件循环，首批也需复核同期到达的保护条件和项目状态。 */
  private async cleanupBatches(
    protectedSession: (id: string) => boolean,
    isCurrent: () => boolean,
    batchSize: number
  ): Promise<string[]> {
    const candidates = [...this.index.values()].filter(
      (m) => this.possiblyEmpty(m) && !protectedSession(m.id)
    )
    const removed: string[] = []
    let repaired = false
    let indexedRemovals = 0
    for (let i = 0; i < candidates.length; i++) {
      if (i % batchSize === 0) {
        // 重开项目会从磁盘加载索引。先提交本批删除，纯计数回填则可合并到下一次写入。
        if (removed.length !== indexedRemovals) {
          this.saveIndex()
          indexedRemovals = removed.length
          repaired = false
        }
        await new Promise<void>((resolve) => setImmediate(resolve))
        if (!isCurrent()) return removed
      }
      const m = candidates[i]!
      // 更新会替换索引对象，跳过清理期间写入、变为活动或已被另一轮清理移除的记录。
      if (this.index.get(m.id) !== m || !this.possiblyEmpty(m) || protectedSession(m.id)) continue
      const result = this.recycle(m)
      if (result === 'removed') removed.push(m.id)
      if (result === 'repaired') repaired = true
    }
    if (repaired || removed.length !== indexedRemovals) this.saveIndex()
    return removed
  }

  /** 原子更新：带血缘检查——并发窗口只能写自己的会话（修复上游 #24 会话串扰） */
  update(sessionId: string, fn: (s: Session) => Session): Session {
    const current = this.get(sessionId)
    if (!current) throw new Error(`会话不存在: ${sessionId}`)
    // get 每次解析独立快照，回调抛错也不会改动文件或索引，无需再次深拷贝。
    const meta = this.index.get(sessionId)!
    const next = fn(current)
    if (!this.matches(meta, next) || this.index.get(sessionId) !== meta) {
      throw new Error(`会话归属或版本已变更: ${sessionId}`)
    }
    next.updatedAt = Date.now()
    // 先写会话文件，再整体同步索引：漏字段（如 accountId）会让网页监听/分区
    // 在重启后按旧账号去错位置；写文件失败时索引也保持旧值。
    this.writeSession(next)
    this.index.set(sessionId, this.metaOf(next))
    this.saveIndex()
    return next
  }

  appendTurn(sessionId: string, turn: ChatTurn): Session {
    return this.update(sessionId, (s) => ({ ...s, turns: [...s.turns, turn] }))
  }

  patchTurn(sessionId: string, turnId: string, patch: Partial<ChatTurn>): Session {
    return this.update(sessionId, (s) => ({
      ...s,
      turns: s.turns.map((t) => (t.id === turnId ? { ...t, ...patch } : t))
    }))
  }

  rename(sessionId: string, title: string): void {
    this.update(sessionId, (s) => ({ ...s, title, titleLocked: true }))
  }

  delete(sessionId: string): void {
    this.index.delete(sessionId)
    this.saveIndex()
    try {
      unlinkSync(this.fileOf(sessionId))
    } catch {
      /* ignore */
    }
  }

  /** 派生新会话（复制末尾 N 轮），用于"从此处分叉" */
  fork(sessionId: string, keepTurns: number): Session | null {
    const src = this.get(sessionId)
    if (!src) return null
    const child = this.create(src.projectId, src.providerId, sessionId, src.accountId)
    this.update(child.id, (s) => ({
      ...s,
      title: `${src.title}（分叉）`,
      turns: src.turns.slice(-keepTurns).map((t) => ({ ...t, id: `turn_${nanoid(8)}` }))
    }))
    return this.get(child.id)
  }
}
