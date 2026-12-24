// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RightDock } from '../src/renderer/src/components/RightDock'
import { useStore } from '../src/renderer/src/store'
import type { LidowApi } from '@shared/ipc'
import type { FileNode, ProjectInfo } from '@shared/types'

const readTree = vi.fn<LidowApi['readFileTree']>()
const readContent = vi.fn<LidowApi['readFileContent']>()
const files: FileNode[] = [
  { name: 'first.ts', path: 'first.ts', type: 'file' },
  { name: 'second.ts', path: 'second.ts', type: 'file' }
]
const projects: ProjectInfo[] = [
  { id: 'a', name: 'Project A', root: '/project-a', createdAt: 1, lastOpenedAt: 1 },
  { id: 'b', name: 'Project B', root: '/project-b', createdAt: 2, lastOpenedAt: 2 }
]

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  readTree.mockReset().mockResolvedValue(files)
  readContent.mockReset().mockResolvedValue('first file content')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // Only the external IPC boundary is replaced; render the real dock, store and file nodes.
  vi.stubGlobal('lidow', {
    invoke: (method: string, args: unknown[]) => {
      if (method === 'readFileTree') return readTree(...args as Parameters<LidowApi['readFileTree']>)
      if (method === 'readFileContent') return readContent(...args as Parameters<LidowApi['readFileContent']>)
      if (method === 'terminalCwd') return Promise.resolve('/project-a')
      throw new Error(`Unexpected IPC call: ${method}`)
    }
  })
  useStore.setState({
    projects,
    activeProjectId: 'a',
    auxPanel: 'files',
    fileTree: [],
    selectedFile: null,
    todos: [],
    reviewFiles: []
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function render(): Promise<void> {
  await act(async () => root.render(createElement(RightDock)))
}

function button(name: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((el) =>
    el.getAttribute('aria-label') === name || el.title === name || el.textContent?.trim() === name
  )
  expect(found, `Missing button: ${name}`).toBeDefined()
  return found!
}

async function click(name: string): Promise<void> {
  await act(async () => button(name).click())
}

function region(name: string): HTMLElement {
  const found = container.querySelector<HTMLElement>(`[role="region"][aria-label="${name}"]`)
  expect(found, `Missing region: ${name}`).not.toBeNull()
  return found!
}

describe('RightDock FilesPanel request states', () => {
  it('announces first load instead of an empty directory, exposes the failure and retries to an actual empty result', async () => {
    const initial = deferred<FileNode[]>()
    const retry = deferred<FileNode[]>()
    readTree.mockReturnValueOnce(initial.promise).mockReturnValueOnce(retry.promise)
    await render()

    expect(container.querySelector('[role="status"]')?.textContent).toContain('正在加载文件')
    expect(container.textContent).not.toContain('目录为空')
    expect(region('项目文件').getAttribute('aria-busy')).toBe('true')
    expect(button('刷新文件树').disabled).toBe(true)

    await act(async () => initial.reject(new Error('EACCES: permission denied')))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('EACCES: permission denied')
    expect(container.textContent).not.toContain('目录为空')
    expect(button('重试加载文件列表').classList.contains('btn')).toBe(true)

    await click('重试加载文件列表')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(region('项目文件').getAttribute('aria-busy')).toBe('true')
    await act(async () => retry.resolve([]))
    expect(container.querySelector('[role="status"]')?.textContent).toContain('目录为空')
    expect(region('项目文件').getAttribute('aria-busy')).toBe('false')
    expect(readTree).toHaveBeenLastCalledWith('a', '', 3)
  })

  it('shows refresh failures rather than presenting stale data or an empty directory and can recover', async () => {
    await render()
    expect(button('first.ts')).toBeDefined()
    const refresh = deferred<FileNode[]>()
    readTree.mockReturnValueOnce(refresh.promise)
    await click('刷新文件树')
    expect(container.querySelector('[role="status"]')?.textContent).toContain('正在加载文件')
    await act(async () => refresh.reject('ENOENT: project moved'))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('ENOENT: project moved')
    expect(container.textContent).not.toContain('目录为空')
    await click('重试加载文件列表')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(button('second.ts')).toBeDefined()
  })

  it('replaces old previews with loading, an actionable read error, then the retried empty-file state', async () => {
    await render()
    await click('first.ts')
    expect(region('文件预览').textContent).toContain('first file content')
    const pending = deferred<string>()
    const retry = deferred<string>()
    readContent.mockReturnValueOnce(pending.promise).mockReturnValueOnce(retry.promise)
    await click('second.ts')
    expect(region('文件预览').getAttribute('aria-busy')).toBe('true')
    expect(region('文件预览').textContent).toContain('正在读取文件')
    expect(container.textContent).not.toContain('first file content')

    await act(async () => pending.reject(new Error('EISDIR: cannot read file')))
    expect(region('文件预览').querySelector('[role="alert"]')?.textContent).toContain('EISDIR: cannot read file')
    expect(button('重试读取文件').classList.contains('btn')).toBe(true)
    await click('重试读取文件')
    expect(region('文件预览').querySelector('[role="alert"]')).toBeNull()
    await act(async () => retry.resolve(''))
    expect(region('文件预览').querySelector('[role="status"]')?.textContent).toContain('文件为空')
    expect(region('文件预览').getAttribute('aria-busy')).toBe('false')
    expect(readContent).toHaveBeenLastCalledWith('a', 'second.ts')
  })

  it('does not let an earlier file read overwrite a newer selection', async () => {
    const first = deferred<string>()
    const second = deferred<string>()
    readContent.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await render()
    await click('first.ts')
    await click('second.ts')
    await act(async () => second.resolve('new selection'))
    await act(async () => first.resolve('obsolete selection'))
    expect(container.textContent).toContain('new selection')
    expect(container.textContent).not.toContain('obsolete selection')
    expect(useStore.getState().selectedFile?.path).toBe('second.ts')
  })

  it('keeps previews selected through the existing shared store visible', async () => {
    await render()
    await act(async () => useStore.setState({ selectedFile: { path: 'shared.ts', content: 'shared file preview' } }))
    expect(region('文件预览').textContent).toContain('shared file preview')
    expect(region('文件预览').textContent).toContain('shared.ts')
  })

  it('does not reopen a preview when a read finishes after the user closes it', async () => {
    const pending = deferred<string>()
    readContent.mockReturnValueOnce(pending.promise)
    await render()
    await click('first.ts')
    await click('关闭文件预览')
    await act(async () => pending.resolve('closed preview'))
    expect(region('文件预览').textContent).toContain('选择文件预览')
    expect(useStore.getState().selectedFile).toBeNull()
  })

  it('clears both tree and preview errors when switching projects', async () => {
    await render()
    readContent.mockRejectedValueOnce(new Error('old preview error'))
    await click('first.ts')
    readTree.mockRejectedValueOnce(new Error('old tree error'))
    await click('刷新文件树')
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(2)

    const next = deferred<FileNode[]>()
    readTree.mockReturnValueOnce(next.promise)
    await act(async () => useStore.setState({ activeProjectId: 'b' }))
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(region('文件预览').textContent).toContain('选择文件预览')
    expect(container.textContent).not.toContain('old preview error')
    expect(container.textContent).not.toContain('old tree error')
    expect(useStore.getState().selectedFile).toBeNull()
    expect(useStore.getState().fileTree).toEqual([])
    await act(async () => next.resolve([{ name: 'new.ts', path: 'new.ts', type: 'file' }]))
    expect(button('new.ts')).toBeDefined()
  })

  it.each(['initial success', 'initial failure', 'refresh success', 'refresh failure'])(
    'ignores an old project tree request (%s) even before effect cleanup', async (scenario) => {
      const old = deferred<FileNode[]>()
      if (scenario.startsWith('initial')) readTree.mockReturnValueOnce(old.promise)
      await render()
      if (scenario.startsWith('refresh')) {
        readTree.mockReturnValueOnce(old.promise)
        await click('刷新文件树')
      }
      const next = deferred<FileNode[]>()
      readTree.mockReturnValueOnce(next.promise)
      await act(async () => {
        useStore.setState({ activeProjectId: 'b' })
        if (scenario.endsWith('success')) old.resolve([{ name: 'old.ts', path: 'old.ts', type: 'file' }])
        else old.reject(new Error('obsolete tree error'))
        await Promise.resolve()
      })
      expect(container.textContent).not.toContain('old.ts')
      expect(container.textContent).not.toContain('obsolete tree error')
      expect(useStore.getState().fileTree).toEqual([])
      await act(async () => next.resolve([{ name: 'new.ts', path: 'new.ts', type: 'file' }]))
      expect(button('new.ts')).toBeDefined()
    }
  )

  it.each(['success', 'failure'])('ignores a preview %s after project root relocation with the same id', async (outcome) => {
    const old = deferred<string>()
    readContent.mockReturnValueOnce(old.promise)
    await render()
    await click('first.ts')
    const relocated = deferred<FileNode[]>()
    readTree.mockReturnValueOnce(relocated.promise)
    await act(async () => {
      useStore.setState({ projects: [{ ...projects[0]!, root: '/relocated-a' }, projects[1]!] })
      if (outcome === 'success') old.resolve('obsolete preview')
      else old.reject(new Error('obsolete preview error'))
      await Promise.resolve()
    })
    expect(region('文件预览').textContent).toContain('选择文件预览')
    expect(container.textContent).not.toContain('obsolete preview')
    expect(useStore.getState().selectedFile).toBeNull()
    expect(useStore.getState().fileTree).toEqual([])
    expect(readTree).toHaveBeenLastCalledWith('a', '', 3)
    await act(async () => relocated.resolve([]))
    expect(container.querySelector('[role="status"]')?.textContent).toContain('目录为空')
  })

  it('clears state when no project is active and ignores the pending preview', async () => {
    const pending = deferred<string>()
    readContent.mockReturnValueOnce(pending.promise)
    await render()
    await click('first.ts')
    await act(async () => useStore.setState({ activeProjectId: null }))
    await act(async () => pending.resolve('no longer selected'))
    expect(container.textContent).toContain('先打开一个项目')
    expect(container.textContent).not.toContain('no longer selected')
    expect(useStore.getState().selectedFile).toBeNull()
    expect(useStore.getState().fileTree).toEqual([])
  })
})
