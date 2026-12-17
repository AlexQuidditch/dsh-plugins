/** Attachment-reference discovery over the first-party Session event shapes. */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function collectFromContent(content, images, files) {
  if (!Array.isArray(content)) return
  for (const value of content) {
    if (!isRecord(value)) continue
    if (value.type === 'image' && isRecord(value.attachment)
      && typeof value.attachment.attachmentId === 'string') {
      images.set(value.attachment.attachmentId, value.attachment)
    }
    if (value.type === 'file' && isRecord(value.attachment)
      && typeof value.attachment.attachmentId === 'string') {
      files.set(value.attachment.attachmentId, value.attachment)
    }
  }
}

/**
 * Collect attachment references from one event, using only declared
 * first-party content fields and completed Assistant stream blocks.
 * @param {unknown} event
 * @param {Map<string, object>} images
 * @param {Map<string, object>} files
 */
export function collectAttachmentRefsFromEvent(event, images, files) {
  if (!isRecord(event) || !isRecord(event.data)) return
  const data = event.data
  switch (event.type) {
    case 'user/message':
    case 'tool/ptc-dispatch':
      collectFromContent(data.content, images, files)
      return
    case 'system/message':
    case 'developer/message':
    case 'tool/result':
    case 'team/message/queued':
      collectFromContent(data.message?.content, images, files)
      return
    case 'agent/inbox/spliced': {
      if (!Array.isArray(data.inserted)) return
      for (const message of data.inserted) {
        if (isRecord(message)) collectFromContent(message.content, images, files)
      }
      return
    }
    case 'compaction/summary':
      collectFromContent(data.summary, images, files)
      collectFromContent(data.rawOutput, images, files)
      return
    case 'assistant/message':
      collectFromContent(data.message?.content, images, files)
      break
    case 'assistant/attempt':
      break
    default:
      return
  }
  if (Array.isArray(data.stream)) {
    for (const record of data.stream) {
      if (isRecord(record) && record.type === 'chunk' && record.chunk?.type === 'block-end') {
        collectFromContent([record.chunk.block], images, files)
      }
    }
  }
}

/**
 * Collect distinct image and file attachment references from a complete event log.
 * @param {readonly unknown[]} events
 * @returns {{ images: Map<string, object>, files: Map<string, object> }}
 */
export function collectAttachmentRefs(events) {
  const images = new Map()
  const files = new Map()
  for (const event of events) collectAttachmentRefsFromEvent(event, images, files)
  return { images, files }
}
