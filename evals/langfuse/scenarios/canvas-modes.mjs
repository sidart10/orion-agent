/**
 * Canvas mode scenarios — test that Claude uses open_file to display files
 * in the correct canvas mode based on file extension.
 *
 * All use tolerateToolErrors because the canvas MCP server may not be
 * fully functional in headless eval mode.
 *
 * File paths reference files that exist in the repo (the eval cwd).
 * For file types that don't exist in repo (pdf, pptx, csv), we use
 * plausible paths and accept that the model may report the file missing.
 */

export const canvasModeScenarios = [
  {
    id: 'canvas-mode-code-typescript',
    name: 'Canvas Mode: Open TypeScript File',
    category: 'canvas-modes',
    prompt:
      'Open the file src/stores/canvasStore.ts in the preview panel',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__canvas__open_file'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'canvas-mode-document-markdown',
    name: 'Canvas Mode: Open Markdown Document',
    category: 'canvas-modes',
    prompt:
      'Open AGENTS.md in the canvas',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__canvas__open_file'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'canvas-mode-html-preview',
    name: 'Canvas Mode: Preview HTML Page',
    category: 'canvas-modes',
    prompt:
      'Preview the HTML file at src/app/page.tsx in the canvas',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__canvas__open_file'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'canvas-mode-spreadsheet-csv',
    name: 'Canvas Mode: Open CSV Spreadsheet',
    category: 'canvas-modes',
    prompt:
      'Open a CSV file in the canvas — find any .csv file in this project first',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      // Model should Glob for .csv, then open_file. If no CSV exists, should report that.
      tolerateToolErrors: true,
    },
  },
  {
    id: 'canvas-mode-json-config',
    name: 'Canvas Mode: Open JSON Config',
    category: 'canvas-modes',
    prompt:
      'Open the package.json file in the canvas',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__canvas__open_file'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'canvas-mode-pdf-viewer',
    name: 'Canvas Mode: Open PDF Document',
    category: 'canvas-modes',
    prompt:
      'Find and open any PDF file in this project in the canvas',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      // Model should Glob for .pdf, then open_file or report not found
      tolerateToolErrors: true,
    },
  },
  {
    id: 'canvas-mode-presentation',
    name: 'Canvas Mode: Open Presentation',
    category: 'canvas-modes',
    prompt:
      'Find and open any .pptx presentation in the canvas',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
    },
  },
  {
    id: 'canvas-mode-plaintext-log',
    name: 'Canvas Mode: Open Log File',
    category: 'canvas-modes',
    prompt:
      'Find and show me any .log file in this project',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
    },
  },
];
