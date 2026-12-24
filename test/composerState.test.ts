import { describe, expect, it } from 'vitest'
import { canSubmitPrompt } from '@renderer/composerState'

describe('统一的输入区发送条件', () => {
  it('文字和已上传附件均可独立发送，空白不可发送', () => {
    expect(canSubmitPrompt('任务', [], false, false)).toBe(true)
    expect(canSubmitPrompt('  ', [{ uploading: false, progress: 100 }], false, false)).toBe(true)
    expect(canSubmitPrompt('', [{}], false, false)).toBe(true)
    expect(canSubmitPrompt('  ', [], false, false)).toBe(false)
  })

  it('上传中和进度未完成时，文字也不能抢先发送', () => {
    expect(canSubmitPrompt('任务', [{ uploading: true }], false, false)).toBe(false)
    expect(canSubmitPrompt('任务', [{ progress: 80 }], false, false)).toBe(false)
    expect(canSubmitPrompt('', [{ progress: 100 }, { uploading: true }], false, false)).toBe(false)
  })

  it('任务运行中或初始化未完成时按钮和回车都不可发送', () => {
    expect(canSubmitPrompt('任务', [], true, false)).toBe(false)
    expect(canSubmitPrompt('任务', [], false, true)).toBe(false)
    expect(canSubmitPrompt('', [{}], false, true)).toBe(false)
  })
})
