/**
 * Cron Notifications
 *
 * Emits structured events to Rust via stdout JSON protocol when cron jobs
 * start, complete, fail, get auto-disabled, or when the service is ready.
 */

// =============================================================================
// createCronNotifier
// =============================================================================

/**
 * Create a notifier that emits structured cron events.
 *
 * @param {object} deps
 * @param {function} deps.emit - Function to emit events (writes JSON to stdout)
 * @param {function} deps.log - Logging function
 * @returns {object} Notifier with jobStarted, jobCompleted, jobFailed, jobAutoDisabled, serviceReady
 */
export function createCronNotifier({ emit, log }) {
  return {
    /**
     * Emit when a job starts execution.
     */
    jobStarted(job, runId) {
      emit({
        type: 'cronJobStarted',
        jobId: job.id,
        jobName: job.name,
        runId,
      });
    },

    /**
     * Emit when a job completes successfully.
     */
    jobCompleted(job, runId, result) {
      emit({
        type: 'cronJobCompleted',
        jobId: job.id,
        jobName: job.name,
        runId,
        durationMs: result.durationMs,
        summary: result.summary || `Completed in ${Math.round(result.durationMs / 1000)}s`,
        inputTokens: result.inputTokens || 0,
        outputTokens: result.outputTokens || 0,
        costUsd: result.costUsd || null,
      });
    },

    /**
     * Emit when a job fails.
     */
    jobFailed(job, runId, error, consecutiveErrors) {
      emit({
        type: 'cronJobFailed',
        jobId: job.id,
        jobName: job.name,
        runId,
        error,
        consecutiveErrors,
      });
    },

    /**
     * Emit when a job is auto-disabled due to consecutive errors.
     */
    jobAutoDisabled(job, reason) {
      emit({
        type: 'cronJobAutoDisabled',
        jobId: job.id,
        jobName: job.name,
        reason,
      });
    },

    /**
     * Emit when the cron service is ready.
     */
    serviceReady(jobCount) {
      emit({
        type: 'cronServiceReady',
        jobCount,
      });
    },
  };
}
