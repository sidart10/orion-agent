/**
 * @module media-extensions
 * @description Shared media extension Sets used by canvasStore.openFile(),
 * file routing, and useCanvasToolInterceptor for media artifact tabs.
 *
 * These MUST stay in sync with the Extension Routing Rules in
 * Canvas file-routing guidance.
 */

/** Image extensions that open in the image artifact canvas surface. */
export const IMAGE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg',
])

/** Video extensions that open in the video artifact canvas surface. */
export const VIDEO_EXTENSIONS = new Set([
  'mp4', 'mov', 'webm', 'avi', 'mkv',
])

/** Audio extensions that open in the audio artifact canvas surface. */
export const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'aac', 'flac', 'ogg', 'm4a',
])
