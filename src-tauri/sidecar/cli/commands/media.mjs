/**
 * Media command group -- image, video, music, enhance, effects, avatar, workflow, agent operations.
 * Replaces the local_workbench MCP tool with structured CLI commands.
 * Claude passes arguments, never writes code. Credentials are handled internally.
 */
import { runMediaCommand } from '../lib/media-runner.mjs';
import { output } from '../output.mjs';
import { exitWithError } from '../errors.mjs';
import { MEDIA_VALID_COMMANDS } from './media-manifest.mjs';

const HELP = `Usage: orion media <type> <command> [options]

Types:
  image     Image generation, editing, blending, description
  video     Video generation, animation, extension, interpolation
  music     Music generation, remixing, extension, sound effects
  enhance   Image upscaling, background removal, face swap, colorize
  effects   Motion control, VFX, video effects, style transfer
  avatar    Talking avatar creation and lip-sync
  workflow  Workflow template management (muapi)
  agent     Hosted AI agent management and chat (muapi)

Image commands:
  generate  --prompt "..." [--model pro|fast] [--size 1K|2K|4K] [--aspect-ratio ...] [--platform ...] [--count N] [--search]
  edit      --input file --instruction "..." [--model pro|fast] [--size 1K|2K|4K]
  blend     --inputs file1 file2 [...] --instruction "..." [--model pro|fast]
  describe  --input file [--question "..."] [--model pro|fast]

  Provider routing (non-Gemini):
    generate  --prompt "..." --provider flux-kontext|ideogram-v3|midjourney|...
    edit      --input file --prompt "..." --provider flux-kontext|...

Video commands:
  generate     --prompt "..." [--model quality|fast] [--duration 4|6|8] [--resolution 720p|1080p] [--platform ...]
  animate      --image file --prompt "..." [--model quality|fast] [--duration 4|6|8]
  extend       --input file --prompt "..." [--model quality|fast]
  interpolate  --start file --end file --prompt "..." [--model quality|fast]
  reference    --prompt "..." --refs file1 file2 [--model quality|fast]
  translate    --input file --target-language <lang> [--provider kling|...]

  Provider routing (non-Veo):
    generate  --prompt "..." --provider kling|seedance|minimax|...
    animate   --image file --prompt "..." --provider kling|...

Music commands:
  generate  --prompt "..." [--style jazz|electronic|...] [--vocal-gender male|female] [--instrumental]
  remix     --input file --prompt "..." [--style ...] [--audio-weight 0-1] [--weirdness 0-1] [--negative-tags ...]
  extend    --input file --prompt "..." [--style ...] [--continue-at <seconds>] [--instrumental] [--negative-tags ...]
  sfx       --prompt "..." [--duration <seconds>]  Generate short sound effects (MMAudio v2)

Enhance commands:
  upscale      --input file  Increase resolution
  remove-bg    --input file
  face-swap    --input file --face file
  colorize     --input file
  product-shot --input file --prompt "..."

Effects commands:
  video-effect  --input file [--effect ...] [--aspect-ratio ...] [--duration <seconds>] [--quality ...]
  style         --input file [--effect ghibli|...]

Avatar commands:
  create  --image file --audio file [--prompt "..."]

Workflow commands:
  list-templates  List available workflow templates
  list-published  List community-published workflows
  list-mine       List your saved workflow definitions
  get             --id <workflow-id>  Get a specific workflow definition
  create          --name "..."  Create a new workflow definition
  delete          --id <workflow-id>  Delete a workflow definition

Agent commands (muapi hosted AI assistants):
  create  --name "..." --system-prompt "..." [--description "..."] [--theme cosmic|...]
  get     --id <agent-id>  Get agent details
  update  --id <agent-id> [--name "..."] [--system-prompt "..."] [--description "..."]
  delete  --id <agent-id>  Delete an agent
  chat    --id <agent-id> --message "..."  Send message and wait for response`;

// Valid commands per media type — single-sourced from the dependency-free
// manifest (./media-manifest.mjs) that the Studio Tools-page catalog generator
// also harvests, so the executable command set and the UI catalog never drift.
const VALID_COMMANDS = MEDIA_VALID_COMMANDS;

/**
 * Entry point. Called by orion-cli.mjs as: run(command, positional, flags, jsonMode)
 * where command = mediaType (image/video/music/etc.) and positional[0] = subcommand.
 *
 * Also supports the { args, flags } form for direct testing.
 */
export async function run(commandOrObj, positional, flags, jsonMode) {
  // Support both call conventions:
  //   run(command, positional, flags, jsonMode)  — from orion-cli.mjs
  //   run({ args, flags })                       — for testing
  let mediaType, subCommand;
  if (typeof commandOrObj === 'object' && commandOrObj !== null) {
    const obj = commandOrObj;
    flags = obj.flags || {};
    jsonMode = !!flags.json;
    const args = obj.args || [];
    mediaType = args[0];
    subCommand = args[1];
    positional = args.slice(2);
  } else {
    mediaType = commandOrObj;
    subCommand = positional?.[0];
    positional = positional?.slice(1) || [];
    jsonMode = jsonMode ?? !!flags?.json;
    flags = flags || {};
  }

  if (flags.help || !mediaType) {
    output(HELP, false);
    return;
  }

  if (!subCommand) {
    exitWithError('Usage: orion media <type> <command> [options]', jsonMode);
    return;
  }

  // Validate command
  if (!VALID_COMMANDS[mediaType]?.includes(subCommand)) {
    exitWithError(`Unknown media command: ${mediaType} ${subCommand}. Run 'orion media --help' for usage.`, jsonMode);
    return;
  }

  // Workflow commands return management data (not media files) -- skip the
  // orion_action envelope and usage reporting. Output the result directly.
  if (mediaType === 'workflow') {
    try {
      const result = await runMediaCommand(mediaType, subCommand, flags);
      output(result, true);
      if (result.success === false) process.exitCode = 1;
    } catch (err) {
      exitWithError(err.message, jsonMode);
    }
    return;
  }

  try {
    // Pass flags directly to runMediaCommand — no arg array conversion needed.
    // The media-runner dispatches to the appropriate client method with the flags object.
    const result = await runMediaCommand(mediaType, subCommand, flags);

    // Wrap with orion_action envelope for frontend interceptors
    const mediaResult = {
      orion_action: 'media',
      success: result.success !== false,
      type: mediaType,
      paths: extractPaths(result),
      metadata: result.metadata || {},
      ...(result.error ? { error: result.error } : {}),
      ...(result.description ? { description: result.description } : {}),
    };

    // ALWAYS emit the envelope as compact single-line JSON, regardless of --json flag.
    // The frontend scanner (extract-media-paths.ts:extractOrionActionFromBash) finds
    // the envelope by scanning lines for '{'-prefixed JSON.parse-able strings.
    // Pretty-printed JSON breaks this because '{' alone on a line isn't valid JSON.
    output(mediaResult, true);

    if (!mediaResult.success) {
      process.exitCode = 1;
    }
  } catch (err) {
    exitWithError(err.message, jsonMode);
  }
}

/**
 * Extract file paths from a media result object.
 */
function extractPaths(result) {
  const paths = [];
  if (result.image_path) paths.push(result.image_path);
  if (result.video_path) paths.push(result.video_path);
  if (result.output_path) paths.push(result.output_path);
  if (result.outputPath) paths.push(result.outputPath);
  if (result.images) {
    for (const img of result.images) {
      if (typeof img === 'string') paths.push(img);
    }
  }
  if (result.results) {
    for (const r of result.results) {
      if (r.image_path) paths.push(r.image_path);
      if (r.video_path) paths.push(r.video_path);
    }
  }
  if (result.paths) {
    for (const p of result.paths) {
      if (typeof p === 'string') paths.push(p);
    }
  }
  return paths;
}
