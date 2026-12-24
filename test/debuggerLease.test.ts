import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { acquireDebugger } from '../src/main/bridge/debuggerLease'

class MockDebugger extends EventEmitter {
  attached = false
  destroyed = false

  readonly isAttached = vi.fn(() => {
    if (this.destroyed) throw new Error('Object has been destroyed')
    return this.attached
  })

  readonly attach = vi.fn((_version?: string) => {
    if (this.destroyed) throw new Error('Object has been destroyed')
    if (this.attached) throw new Error('Debugger is already attached')
    this.attached = true
  })

  readonly detach = vi.fn(() => {
    if (this.destroyed) throw new Error('Object has been destroyed')
    if (!this.attached) throw new Error('Debugger is not attached')
    this.attached = false
    this.emit('detach', {}, 'target closed')
  })

  readonly sendCommand = vi.fn(async () => ({}))

  get debugger(): Electron.Debugger {
    return this as unknown as Electron.Debugger
  }

  destroy(notify: boolean): void {
    this.destroyed = true
    this.attached = false
    if (notify) this.emit('detach', {}, 'target closed')
  }
}

describe('acquireDebugger', () => {
  it('只 attach，不发送 CDP 命令，最后一个租约释放时 detach', () => {
    const target = new MockDebugger()
    const lease = acquireDebugger(target.debugger)

    expect(target.attached).toBe(true)
    expect(target.attach).toHaveBeenCalledExactlyOnceWith('1.3')
    expect(target.sendCommand).not.toHaveBeenCalled()

    lease.release()
    lease.release()
    expect(target.attached).toBe(false)
    expect(target.detach).toHaveBeenCalledTimes(1)
    expect(target.listenerCount('detach')).toBe(0)
  })

  it.each([
    ['upload', 'capture'],
    ['capture', 'upload']
  ])('%s 先取得并释放租约，不会断开仍被 %s 使用的连接', () => {
    const target = new MockDebugger()
    const first = acquireDebugger(target.debugger)
    const second = acquireDebugger(target.debugger)

    first.release()
    first.release()
    expect(target.attached).toBe(true)
    expect(target.attach).toHaveBeenCalledTimes(1)
    expect(target.detach).not.toHaveBeenCalled()

    second.release()
    second.release()
    expect(target.attached).toBe(false)
    expect(target.detach).toHaveBeenCalledTimes(1)
  })

  it('不会 detach 租约建立前已由别方 attached 的连接', () => {
    const target = new MockDebugger()
    target.attach('1.3')
    const first = acquireDebugger(target.debugger)
    const second = acquireDebugger(target.debugger)

    second.release()
    first.release()
    expect(target.attached).toBe(true)
    expect(target.attach).toHaveBeenCalledTimes(1)
    expect(target.detach).not.toHaveBeenCalled()
    expect(target.listenerCount('detach')).toBe(0)
  })

  it('不同 debugger 的引用计数互不影响', () => {
    const uploadTarget = new MockDebugger()
    const captureTarget = new MockDebugger()
    const upload = acquireDebugger(uploadTarget.debugger)
    const capture = acquireDebugger(captureTarget.debugger)

    upload.release()
    expect(uploadTarget.attached).toBe(false)
    expect(captureTarget.attached).toBe(true)
    capture.release()
    expect(captureTarget.attached).toBe(false)
  })

  it('连接已被断开时 release 不会重复 detach', () => {
    const target = new MockDebugger()
    const lease = acquireDebugger(target.debugger)
    target.detach()

    expect(() => lease.release()).not.toThrow()
    expect(target.detach).toHaveBeenCalledTimes(1)
    expect(target.listenerCount('detach')).toBe(0)
  })

  it('旧连接的租约不会释放重新取得的新连接', () => {
    const target = new MockDebugger()
    const oldLease = acquireDebugger(target.debugger)
    target.detach()
    const newLease = acquireDebugger(target.debugger)

    oldLease.release()
    expect(target.attached).toBe(true)
    expect(target.attach).toHaveBeenCalledTimes(2)
    expect(target.detach).toHaveBeenCalledTimes(1)

    newLease.release()
    expect(target.attached).toBe(false)
    expect(target.detach).toHaveBeenCalledTimes(2)
    expect(target.listenerCount('detach')).toBe(0)
  })

  it('断开后由别方重新 attach 的连接不再属于旧租约', () => {
    const target = new MockDebugger()
    const oldLease = acquireDebugger(target.debugger)
    target.detach()
    target.attach('1.3')
    const borrowedLease = acquireDebugger(target.debugger)

    oldLease.release()
    borrowedLease.release()
    expect(target.attached).toBe(true)
    expect(target.detach).toHaveBeenCalledTimes(1)
    expect(target.listenerCount('detach')).toBe(0)
  })

  it.each([true, false])('对象销毁后 release 安全且幂等（detach 通知：%s）', (notify) => {
    const target = new MockDebugger()
    const lease = acquireDebugger(target.debugger)
    target.destroy(notify)

    expect(() => lease.release()).not.toThrow()
    expect(() => lease.release()).not.toThrow()
    expect(target.detach).not.toHaveBeenCalled()
    expect(target.listenerCount('detach')).toBe(0)
  })

  it('attach 失败会向调用者抛出，后续 acquire 仍可重试', () => {
    const target = new MockDebugger()
    target.attach.mockImplementationOnce(() => {
      throw new Error('attach failed')
    })

    expect(() => acquireDebugger(target.debugger)).toThrow('attach failed')
    expect(target.listenerCount('detach')).toBe(0)
    const lease = acquireDebugger(target.debugger)
    expect(target.attached).toBe(true)
    lease.release()
    expect(target.attached).toBe(false)
    expect(target.attach).toHaveBeenCalledTimes(2)
  })

  it('detach 在清理阶段抛错也不会影响调用方或重复清理', () => {
    const target = new MockDebugger()
    const lease = acquireDebugger(target.debugger)
    target.detach.mockImplementationOnce(() => {
      throw new Error('target closed')
    })

    expect(() => lease.release()).not.toThrow()
    expect(() => lease.release()).not.toThrow()
    expect(target.detach).toHaveBeenCalledTimes(1)
    expect(target.listenerCount('detach')).toBe(0)
  })
})
