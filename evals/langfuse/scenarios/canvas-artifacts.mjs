/**
 * Canvas artifact scenarios — generated visuals use the unified Canvas HTML
 * action; existing files use the same Canvas tool's open_file action.
 */

const htmlScenario = (id, name, prompt) => ({
  id,
  name,
  category: 'canvas-artifacts',
  prompt,
  options: {},
  expectations: {
    minGenerationSpans: 1,
    maxGenerationSpans: 50,
    hasOutput: true,
    maxDurationMs: 300000,
    expectedTools: ['mcp__canvas__canvas'],
    tolerateToolErrors: true,
  },
});

export const canvasArtifactScenarios = [
  htmlScenario(
    'canvas-artifact-bar-chart',
    'Canvas HTML: Bar Chart',
    'Show Q1-Q4 revenue as a polished bar chart: Q1=$120k, Q2=$145k, Q3=$132k, Q4=$168k',
  ),
  htmlScenario(
    'canvas-artifact-pie-chart',
    'Canvas HTML: Pie Chart',
    'Create a polished pie chart showing market share: Company A 40%, Company B 35%, Company C 25%',
  ),
  htmlScenario(
    'canvas-artifact-line-chart',
    'Canvas HTML: Line Chart',
    'Plot daily step count as a responsive line chart: Mon 8k, Tue 6k, Wed 10k, Thu 7k, Fri 9k, Sat 12k, Sun 5k',
  ),
  htmlScenario(
    'canvas-artifact-data-table',
    'Canvas HTML: Data Table',
    'Display this data in a polished table: Alice Engineer, Bob Designer, Carol PM',
  ),
  htmlScenario(
    'canvas-artifact-comparison',
    'Canvas HTML: Comparison',
    'Create a visual comparison of AWS vs GCP vs Azure for compute, storage, and pricing',
  ),
  htmlScenario(
    'canvas-artifact-image-gallery',
    'Canvas HTML: Image Gallery',
    'Show all four generated images in a responsive gallery in Canvas',
  ),
  htmlScenario(
    'canvas-artifact-code',
    'Canvas HTML: Code Presentation',
    "Present this Python code clearly in Canvas: def hello(): print('world')",
  ),
  htmlScenario(
    'canvas-artifact-single-image',
    'Canvas File: Single Image',
    'Show the image at ~/Orion/Resources/media/images/logo.png in Canvas',
  ),
  htmlScenario(
    'canvas-artifact-video',
    'Canvas File: Video',
    'Play the video at ~/Orion/Resources/media/videos/demo.mp4 in Canvas',
  ),
  htmlScenario(
    'canvas-artifact-dashboard',
    'Canvas HTML: Dashboard',
    'Create a responsive dashboard with a chart on top and a data table below it',
  ),
  htmlScenario(
    'canvas-artifact-report',
    'Canvas HTML: Report',
    'Create a polished project status report in Canvas: Phase 1 complete, Phase 2 in progress',
  ),
  htmlScenario(
    'canvas-artifact-html',
    'Canvas HTML: Provided Markup',
    'Put this HTML in Canvas and polish it: <h1>Hello World</h1><p>This is a test page</p>',
  ),
];
