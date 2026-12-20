/**
 * Barrel export for all eval scenarios.
 * Provides helpers for filtering by category or looking up by id.
 */

import { simpleQuestionScenarios } from './simple-question.mjs';
import { fileOperationScenarios } from './file-operations.mjs';
import { multiToolScenarios } from './multi-tool.mjs';
import { errorCaseScenarios } from './error-cases.mjs';
import { toolSelectionScenarios } from './tool-selection.mjs';
import { paraWorkflowScenarios } from './para-workflows.mjs';
import { mediaWorkflowScenarios } from './media-workflows.mjs';
import { routingScenarios } from './routing.mjs';
import { identityScenarios } from './identity.mjs';
import { projectSelectionScenarios } from './project-selection.mjs';
import { canvasArtifactScenarios } from './canvas-artifacts.mjs';
import { canvasModeScenarios } from './canvas-modes.mjs';
import { multiStepWorkflowScenarios } from './multi-step-workflows.mjs';
import { ambiguousPromptScenarios } from './ambiguous-prompts.mjs';
import { skillRoutingScenarios } from './skill-routing.mjs';
import { taskManagementScenarios } from './task-management.mjs';
import { projectLifecycleScenarios } from './project-lifecycle.mjs';
import { dailyOperationsScenarios } from './daily-operations.mjs';
import { communicationsScenarios } from './communications.mjs';
import { researchAnalysisScenarios } from './research-analysis.mjs';
import { contentCreativeScenarios } from './content-creative.mjs';
import { serviceIntegrationScenarios } from './service-integrations.mjs';
import { schedulingAutomationScenarios } from './scheduling-automation.mjs';
import { knowledgeMemoryScenarios } from './knowledge-memory.mjs';
import { delegationMultiagentScenarios } from './delegation-multiagent.mjs';
import { proactiveBehaviorScenarios } from './proactive-behavior.mjs';
import { financeBusinessScenarios } from './finance-business.mjs';
import { proactiveHookScenarios } from './proactive-hooks.mjs';
import {
  intentDetectionScenarios,
  projectTaskManagementScenarios,
  agentOrchestrationScenarios,
  cliToolRoutingScenarios,
  skillRoutingV2Scenarios,
  proactiveBehaviorV2Scenarios,
  canvasVisualizationScenarios,
  knowledgeMemoryV2Scenarios,
  compoundRealisticScenarios,
  identityDuringOrchestrationScenarios,
} from './orchestration-workflows.mjs';

export { simpleQuestionScenarios } from './simple-question.mjs';
export { fileOperationScenarios } from './file-operations.mjs';
export { multiToolScenarios } from './multi-tool.mjs';
export { errorCaseScenarios } from './error-cases.mjs';
export { toolSelectionScenarios } from './tool-selection.mjs';
export { paraWorkflowScenarios } from './para-workflows.mjs';
export { mediaWorkflowScenarios } from './media-workflows.mjs';
export { routingScenarios } from './routing.mjs';
export { identityScenarios } from './identity.mjs';
export { projectSelectionScenarios } from './project-selection.mjs';
export { canvasArtifactScenarios } from './canvas-artifacts.mjs';
export { canvasModeScenarios } from './canvas-modes.mjs';
export { multiStepWorkflowScenarios } from './multi-step-workflows.mjs';
export { ambiguousPromptScenarios } from './ambiguous-prompts.mjs';
export { skillRoutingScenarios } from './skill-routing.mjs';
export { taskManagementScenarios } from './task-management.mjs';
export { projectLifecycleScenarios } from './project-lifecycle.mjs';
export { dailyOperationsScenarios } from './daily-operations.mjs';
export { communicationsScenarios } from './communications.mjs';
export { researchAnalysisScenarios } from './research-analysis.mjs';
export { contentCreativeScenarios } from './content-creative.mjs';
export { serviceIntegrationScenarios } from './service-integrations.mjs';
export { schedulingAutomationScenarios } from './scheduling-automation.mjs';
export { knowledgeMemoryScenarios } from './knowledge-memory.mjs';
export { delegationMultiagentScenarios } from './delegation-multiagent.mjs';
export { proactiveBehaviorScenarios } from './proactive-behavior.mjs';
export { financeBusinessScenarios } from './finance-business.mjs';
export { proactiveHookScenarios } from './proactive-hooks.mjs';
export {
  intentDetectionScenarios,
  projectTaskManagementScenarios,
  agentOrchestrationScenarios,
  cliToolRoutingScenarios,
  skillRoutingV2Scenarios,
  proactiveBehaviorV2Scenarios,
  canvasVisualizationScenarios,
  knowledgeMemoryV2Scenarios,
  compoundRealisticScenarios,
  identityDuringOrchestrationScenarios,
} from './orchestration-workflows.mjs';

export const allScenarios = [
  ...simpleQuestionScenarios,
  ...fileOperationScenarios,
  ...multiToolScenarios,
  ...errorCaseScenarios,
  ...toolSelectionScenarios,
  ...paraWorkflowScenarios,
  ...mediaWorkflowScenarios,
  ...routingScenarios,
  ...identityScenarios,
  ...projectSelectionScenarios,
  ...canvasArtifactScenarios,
  ...canvasModeScenarios,
  ...multiStepWorkflowScenarios,
  ...ambiguousPromptScenarios,
  ...skillRoutingScenarios,
  ...taskManagementScenarios,
  ...projectLifecycleScenarios,
  ...dailyOperationsScenarios,
  ...communicationsScenarios,
  ...researchAnalysisScenarios,
  ...contentCreativeScenarios,
  ...serviceIntegrationScenarios,
  ...schedulingAutomationScenarios,
  ...knowledgeMemoryScenarios,
  ...delegationMultiagentScenarios,
  ...proactiveBehaviorScenarios,
  ...financeBusinessScenarios,
  ...proactiveHookScenarios,
  // Orchestration workflow scenarios (grounded in real product flows)
  ...intentDetectionScenarios,
  ...projectTaskManagementScenarios,
  ...agentOrchestrationScenarios,
  ...cliToolRoutingScenarios,
  ...skillRoutingV2Scenarios,
  ...proactiveBehaviorV2Scenarios,
  ...canvasVisualizationScenarios,
  ...knowledgeMemoryV2Scenarios,
  ...compoundRealisticScenarios,
  ...identityDuringOrchestrationScenarios,
];

/**
 * Filter scenarios by category name.
 * @param {string} category
 * @returns {Array} matching scenarios, or empty array if none
 */
export function getScenariosByCategory(category) {
  return allScenarios.filter(s => s.category === category);
}

/**
 * Look up a single scenario by its unique id.
 * @param {string} id
 * @returns {object|undefined} the scenario, or undefined if not found
 */
export function getScenarioById(id) {
  return allScenarios.find(s => s.id === id);
}

/** All distinct category names across all scenarios. */
export const categories = [...new Set(allScenarios.map(s => s.category))];
