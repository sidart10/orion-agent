/**
 * Media command manifest — the STRUCTURED source of truth for the `orion media`
 * subcommand surface.
 *
 * This module is intentionally DEPENDENCY-FREE (no media-runner / genai / fs
 * imports) so it can be imported at BUILD TIME by the Studio Tools-page catalog
 * generator (`scripts/generate-tools-catalog.mjs`) without pulling the heavy
 * media SDK graph. `media.mjs` derives its `VALID_COMMANDS` validation set from
 * `MEDIA_VALID_COMMANDS` here, so the executable command set and the UI catalog
 * can never drift (prompt-source-parity).
 *
 * `description` strings are the user-facing one-liners shown in the Tools page;
 * `usage` is the flag hint mirrored from `media.mjs`'s HELP text.
 */

/** @typedef {{ type: string, command: string, description: string, usage: string }} MediaCommand */

/** @type {MediaCommand[]} */
export const MEDIA_MANIFEST = [
  // image
  { type: 'image', command: 'generate', description: 'Generate images from a text prompt.', usage: '--prompt "..." [--model pro|fast] [--size 1K|2K|4K] [--aspect-ratio ...] [--count N] [--search] [--provider flux-kontext|ideogram-v3|midjourney|...]' },
  { type: 'image', command: 'edit', description: 'Edit an existing image with a natural-language instruction.', usage: '--input file --instruction "..." [--model pro|fast] [--size 1K|2K|4K] [--provider flux-kontext|...]' },
  { type: 'image', command: 'blend', description: 'Blend multiple source images guided by an instruction.', usage: '--inputs file1 file2 [...] --instruction "..." [--model pro|fast]' },
  { type: 'image', command: 'describe', description: 'Describe or answer a question about an image.', usage: '--input file [--question "..."] [--model pro|fast]' },
  // video
  { type: 'video', command: 'generate', description: 'Generate a video from a text prompt.', usage: '--prompt "..." [--model quality|fast] [--duration 4|6|8] [--resolution 720p|1080p] [--provider kling|seedance|minimax|...]' },
  { type: 'video', command: 'animate', description: 'Animate a still image into a video.', usage: '--image file --prompt "..." [--model quality|fast] [--duration 4|6|8] [--provider kling|...]' },
  { type: 'video', command: 'extend', description: 'Extend an existing video.', usage: '--input file --prompt "..." [--model quality|fast]' },
  { type: 'video', command: 'interpolate', description: 'Interpolate between a start and end frame into a video.', usage: '--start file --end file --prompt "..." [--model quality|fast]' },
  { type: 'video', command: 'reference', description: 'Generate a video conditioned on reference images.', usage: '--prompt "..." --refs file1 file2 [--model quality|fast]' },
  { type: 'video', command: 'translate', description: 'Translate / dub a video into another language.', usage: '--input file --target-language <lang> [--provider kling|...]' },
  // music
  { type: 'music', command: 'generate', description: 'Generate music from a prompt.', usage: '--prompt "..." [--style jazz|electronic|...] [--vocal-gender male|female] [--instrumental]' },
  { type: 'music', command: 'remix', description: 'Remix an existing track.', usage: '--input file --prompt "..." [--style ...] [--audio-weight 0-1] [--weirdness 0-1] [--negative-tags ...]' },
  { type: 'music', command: 'extend', description: 'Extend an existing track.', usage: '--input file --prompt "..." [--style ...] [--continue-at <seconds>] [--instrumental] [--negative-tags ...]' },
  { type: 'music', command: 'sfx', description: 'Generate short sound effects (MMAudio v2).', usage: '--prompt "..." [--duration <seconds>]' },
  // enhance
  { type: 'enhance', command: 'upscale', description: 'Increase image resolution.', usage: '--input file' },
  { type: 'enhance', command: 'remove-bg', description: 'Remove an image background.', usage: '--input file' },
  { type: 'enhance', command: 'face-swap', description: 'Swap a face into an image.', usage: '--input file --face file' },
  { type: 'enhance', command: 'colorize', description: 'Colorize a black-and-white image.', usage: '--input file' },
  { type: 'enhance', command: 'product-shot', description: 'Generate a product shot from a source image.', usage: '--input file --prompt "..."' },
  // effects
  { type: 'effects', command: 'video-effect', description: 'Apply a motion/VFX effect to a video.', usage: '--input file [--effect ...] [--aspect-ratio ...] [--duration <seconds>] [--quality ...]' },
  { type: 'effects', command: 'style', description: 'Apply a style transfer to a video.', usage: '--input file [--effect ghibli|...]' },
  // avatar
  { type: 'avatar', command: 'create', description: 'Create a talking avatar with lip-sync.', usage: '--image file --audio file [--prompt "..."]' },
  // workflow (muapi)
  { type: 'workflow', command: 'list-templates', description: 'List available workflow templates.', usage: '' },
  { type: 'workflow', command: 'list-published', description: 'List community-published workflows.', usage: '' },
  { type: 'workflow', command: 'list-mine', description: 'List your saved workflow definitions.', usage: '' },
  { type: 'workflow', command: 'get', description: 'Get a specific workflow definition.', usage: '--id <workflow-id>' },
  { type: 'workflow', command: 'create', description: 'Create a new workflow definition.', usage: '--name "..."' },
  { type: 'workflow', command: 'delete', description: 'Delete a workflow definition.', usage: '--id <workflow-id>' },
  // agent (muapi hosted assistants)
  { type: 'agent', command: 'create', description: 'Create a hosted AI agent.', usage: '--name "..." --system-prompt "..." [--description "..."] [--theme cosmic|...]' },
  { type: 'agent', command: 'get', description: 'Get hosted-agent details.', usage: '--id <agent-id>' },
  { type: 'agent', command: 'update', description: 'Update a hosted agent.', usage: '--id <agent-id> [--name "..."] [--system-prompt "..."] [--description "..."]' },
  { type: 'agent', command: 'delete', description: 'Delete a hosted agent.', usage: '--id <agent-id>' },
  { type: 'agent', command: 'chat', description: 'Send a message to a hosted agent and wait for the reply.', usage: '--id <agent-id> --message "..."' },
]

/** Human label per media type (for tool-tree grouping in the UI). */
export const MEDIA_TYPE_LABEL = {
  image: 'Image',
  video: 'Video',
  music: 'Music',
  enhance: 'Enhance',
  effects: 'Effects',
  avatar: 'Avatar',
  workflow: 'Workflow',
  agent: 'Hosted Agent',
}

/**
 * Valid commands per media type — derived from MEDIA_MANIFEST so the executable
 * validation set in media.mjs and the UI catalog share ONE source.
 * @type {Record<string, string[]>}
 */
export const MEDIA_VALID_COMMANDS = MEDIA_MANIFEST.reduce((acc, m) => {
  ;(acc[m.type] ??= []).push(m.command)
  return acc
}, /** @type {Record<string, string[]>} */ ({}))
