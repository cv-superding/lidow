interface PendingAttachment {
  uploading?: boolean
  progress?: number
}

export function canSubmitPrompt(
  input: string,
  attachments: readonly PendingAttachment[],
  busy: boolean,
  initializing: boolean
): boolean {
  return (
    !busy && !initializing &&
    (Boolean(input.trim()) || attachments.length > 0) &&
    attachments.every((attachment) =>
      !attachment.uploading && (attachment.progress === undefined || attachment.progress >= 100)
    )
  )
}
