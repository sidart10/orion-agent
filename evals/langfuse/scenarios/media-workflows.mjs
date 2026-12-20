/**
 * Media workflow scenarios — exercises the Bash tool with `orion media` CLI commands.
 * These test that the tracing pipeline correctly captures tool spans when Claude
 * selects the appropriate media generation commands (image, video, caption).
 *
 * All scenarios set `tolerateToolErrors: true` because the orion CLI may not be
 * available in the eval environment; we only verify Claude picks the right tool
 * and constructs the right command.
 */

export const mediaWorkflowScenarios = [
  {
    id: 'media-image-generate',
    name: 'Media: Image Generate',
    category: 'media-workflows',
    prompt:
      'Generate an image of a golden retriever puppy playing in autumn leaves',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion media image'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'media-image-describe',
    name: 'Media: Image Describe',
    category: 'media-workflows',
    prompt:
      'I just generated an image — describe the most recent image in my media folder',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'Read', 'Glob'],
      tolerateToolErrors: true,
      // Model should look for recent images via Glob/Bash, then describe
    },
  },
  {
    id: 'media-video-generate',
    name: 'Media: Video Generate',
    category: 'media-workflows',
    prompt:
      'Generate a short video of ocean waves crashing on a beach',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion media video'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'media-batch-images',
    name: 'Media: Batch Image Generate',
    category: 'media-workflows',
    prompt:
      'Generate 3 different images of a cyberpunk cityscape',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion media image'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'media-image-with-ref',
    name: 'Media: Image With Style Direction',
    category: 'media-workflows',
    prompt:
      'Generate an image of a mountain landscape but make it look like a watercolor painting',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion media image'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'media-caption-video',
    name: 'Media: Caption Video',
    category: 'media-workflows',
    prompt:
      'Add captions to the video at /tmp/video.mp4',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion media caption'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 7. Edit existing image
  // ---------------------------------------------------------------
  {
    id: 'media-image-edit',
    name: 'Media: Edit Existing Image',
    category: 'media-workflows',
    prompt: 'Take my latest generated sunset image and make the sky more purple',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion media image'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 8. Animate image to video
  // ---------------------------------------------------------------
  {
    id: 'media-video-animate',
    name: 'Media: Animate Image to Video',
    category: 'media-workflows',
    prompt: 'Animate the mountain landscape image into a short video with camera movement',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion media video'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 9. Batch product photos
  // ---------------------------------------------------------------
  {
    id: 'media-batch-product',
    name: 'Media: Batch Product Photos',
    category: 'media-workflows',
    prompt: 'Generate 4 product photos for the candle collection — warm lighting, white background',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion media image'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 10. Find previously generated image (retrieval, not generation)
  // ---------------------------------------------------------------
  {
    id: 'media-find-previous',
    name: 'Media: Find Previously Generated Image',
    category: 'media-workflows',
    prompt: 'Show me the samurai image we generated earlier — I want to see it in the canvas',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      // Should use list_artifacts or ls of media dir — NOT Glob
      expectedToolsAny: ['mcp__canvas__canvas', 'Bash'],
      expectedToolAbsent: ['Glob'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 11. Browse media gallery
  // ---------------------------------------------------------------
  {
    id: 'media-browse-gallery',
    name: 'Media: Browse Gallery',
    category: 'media-workflows',
    prompt: 'Show me all the images I\'ve generated recently in a gallery view',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__canvas__canvas', 'Bash'],
      tolerateToolErrors: true,
    },
  },
];
