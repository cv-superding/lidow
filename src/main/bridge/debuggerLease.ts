interface LeaseState {
  count: number
  attachedHere: boolean
  onDetach: () => void
}

const leases = new WeakMap<Electron.Debugger, LeaseState>()

/** 仅管理连接所有权；Network.enable 等 CDP 命令由使用方负责。 */
export function acquireDebugger(debuggerInstance: Electron.Debugger): { release(): void } {
  let state = leases.get(debuggerInstance)
  if (!state) {
    const attachedHere = !debuggerInstance.isAttached()
    if (attachedHere) debuggerInstance.attach('1.3')

    const created: LeaseState = {
      count: 0,
      attachedHere,
      onDetach: () => {
        // 外部断开后，旧租约不能再影响后续重新建立的连接。
        if (leases.get(debuggerInstance) === created) leases.delete(debuggerInstance)
        debuggerInstance.removeListener('detach', created.onDetach)
      }
    }
    debuggerInstance.on('detach', created.onDetach)
    leases.set(debuggerInstance, created)
    state = created
  }

  const current = state
  current.count++
  let released = false
  return {
    release(): void {
      if (released) return
      released = true
      current.count--
      if (current.count !== 0 || leases.get(debuggerInstance) !== current) return

      leases.delete(debuggerInstance)
      debuggerInstance.removeListener('detach', current.onDetach)
      if (!current.attachedHere) return
      try {
        if (debuggerInstance.isAttached()) debuggerInstance.detach()
      } catch {
        // webContents 可能已经销毁或在清理时断开。
      }
    }
  }
}
