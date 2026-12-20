/**
 * Attachment helpers shared by the chat surfaces.
 *
 * Single home for the add-files-with-error-toast pattern previously
 * copy-pasted across ChatColumn (drag-drop) and ChatInput (clipboard paste,
 * inline "+" file input, FilePickerButton).
 */

import { toast } from 'sonner'
import { useAttachmentStore } from '@/stores/attachmentStore'

/**
 * Add files to a conversation's attachment list, surfacing store rejections
 * (50MB total cap, 10-count cap, unsupported type) as an error toast.
 * Fire-and-forget per file — addAttachment rejects on validation refusal and
 * the rejection message is what the toast shows.
 */
export function addAttachmentsWithToast(
  conversationId: string,
  files: Iterable<File>,
): void {
  for (const file of files) {
    useAttachmentStore.getState().addAttachment(conversationId, file).catch((err: Error) => {
      toast.error(err.message || 'Could not attach file')
    })
  }
}
