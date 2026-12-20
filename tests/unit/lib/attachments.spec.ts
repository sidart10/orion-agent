/**
 * addAttachmentsWithToast helper tests (TASK-006 dedup)
 *
 * The single home for the add-files-with-error-toast pattern previously
 * copy-pasted across ChatColumn (drag-drop) and ChatInput (paste / "+" input /
 * FilePickerButton). Verifies the (conversationId, File) pass-through and the
 * rejection→toast contract every former call site shared.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('sonner', () => ({
  toast: { error: vi.fn() },
}))

const mockAddAttachment = vi.fn()
vi.mock('@/stores/attachmentStore', () => ({
  useAttachmentStore: {
    getState: () => ({ addAttachment: mockAddAttachment }),
  },
}))

import { toast } from 'sonner'
import { addAttachmentsWithToast } from '@/lib/attachments'

function makeFile(name: string): File {
  return new File(['data'], name, { type: 'image/png' })
}

describe('addAttachmentsWithToast', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAddAttachment.mockResolvedValue(undefined)
  })

  it('calls addAttachment(conversationId, file) for every file', () => {
    const a = makeFile('a.png')
    const b = makeFile('b.png')

    addAttachmentsWithToast('conv-1', [a, b])

    expect(mockAddAttachment).toHaveBeenCalledTimes(2)
    expect(mockAddAttachment).toHaveBeenNthCalledWith(1, 'conv-1', a)
    expect(mockAddAttachment).toHaveBeenNthCalledWith(2, 'conv-1', b)
  })

  it('does not toast when every add resolves', async () => {
    addAttachmentsWithToast('conv-1', [makeFile('ok.png')])
    await vi.waitFor(() => expect(mockAddAttachment).toHaveBeenCalled())
    await Promise.resolve()

    expect(toast.error).not.toHaveBeenCalled()
  })

  it('toasts the rejection message when addAttachment rejects', async () => {
    mockAddAttachment.mockRejectedValueOnce(new Error('File exceeds 50MB limit'))

    addAttachmentsWithToast('conv-1', [makeFile('big.png')])
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('File exceeds 50MB limit'),
    )
  })

  it("falls back to 'Could not attach file' when the rejection has no message", async () => {
    mockAddAttachment.mockRejectedValueOnce(new Error(''))

    addAttachmentsWithToast('conv-1', [makeFile('odd.png')])
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Could not attach file'),
    )
  })

  it('continues past a rejected file (per-file fire-and-forget)', async () => {
    mockAddAttachment
      .mockRejectedValueOnce(new Error('too big'))
      .mockResolvedValueOnce(undefined)

    addAttachmentsWithToast('conv-1', [makeFile('big.png'), makeFile('ok.png')])

    expect(mockAddAttachment).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
  })
})
