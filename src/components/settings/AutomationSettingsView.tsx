"use client";

/**
 * AutomationSettingsView
 *
 * Full-page detail for a single automation, modeled on the v3
 * automations-cron-detail mock-up. READ-FOCUSED — editing is chat-based
 * (via "Edit in Chat"), so there is no in-app schedule/prompt editor or Save.
 *
 * Layout (top → bottom):
 *   [Full-width health bar]
 *   [Topbar: back/breadcrumb + action bar (Edit · Test run · Pause/Resume · Delete)]
 *   [Cron hero: gold icon tile + name + description + meta line]
 *   [Schedule: CronScheduleDisplay — resolved sentence + cron chip + next run]
 *   [Agent: model/engine card + "Change agent" → chat-edit]
 *   [Prompt: read-only markdown of payload.message]
 *   [Recent runs: compact list + "View all runs →" seam → onViewAllRuns]
 *   [Health summary mini-card]
 */

import { useEffect, useMemo, useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Play,
  Pause,
  Pencil,
  Clock,
  Trash2,
  Bot,
  ArrowRight,
} from "lucide-react";
import { useCronStore } from "@/stores/cronStore";
import { useAuthStore } from "@/stores/authStore";
import { useConnectionStore } from "@/stores/connectionStore";
import { useCronEvents } from "@/hooks/useCronEvents";
import { useCronRunEventsListener } from "@/hooks/useCronRunEventsListener";
import { usePendingPromptStore } from "@/stores/pendingPromptStore";
import { createSession } from "@/lib/ipc/conversation";
import { useSessionStore } from "@/stores/sessionStore";
import { RECENT_SESSIONS_LIMIT } from "@/hooks/useSessionLoader";
import { useJobHealthStats } from "@/hooks/useJobHealthStats";
import { listCronRuns, type CronRunRecord } from "@/lib/ipc/cron";
import { MarkdownView } from "@/components/markdown/MarkdownView";
import { Button } from "@/components/ui";
import { Badge } from "@/components/ui/badge";
import {
  formatDateTime,
  formatRelativeTime,
  formatDuration,
  getScheduleDescription,
  getJobHealthStatus,
  getServiceSlugs,
  HEALTH_BAR_COLORS,
  formatCreatedBy,
} from "@/lib/cron-helpers";
import { getModelLabel } from "@/lib/models";
import { logger } from "@/lib/logger";
import { cn } from "@/lib/utils";
import { AppLogo } from "./AppLogo";
import { getAccountLabel } from "./connected-services/helpers";
import { CronScheduleDisplay } from "./CronScheduleDisplay";

interface AutomationSettingsViewProps {
  jobId: string;
  /** Optional callback to go back to list (overrides hash-based routing) */
  onBack?: () => void;
  /**
   * Optional callback to open the full Runs viewer for this job (TASK-003).
   * When provided, the "View all runs →" link invokes it; when omitted, the
   * link scrolls to the inline recent-runs section instead (no broken nav).
   */
  onViewAllRuns?: (jobId: string) => void;
}

// =============================================================================
// Section heading — uppercase label, whitespace separation (no hairline rule)
// =============================================================================

function SectionHeading({
  children,
  hint,
}: {
  children: React.ReactNode;
  hint?: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-3 mb-3">
      <span className="text-[10px] uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
        {children}
      </span>
      {hint && (
        <span className="text-[11px] text-orion-fg-subtle ml-auto">{hint}</span>
      )}
    </div>
  );
}

function formatSignedInAccount(
  user: { uid: string; email: string | null; displayName: string | null } | null,
) {
  if (!user) return "Signed out";
  return user.email || user.displayName || `User ${user.uid.slice(0, 8)}...`;
}

/**
 * Derive a single-line preview for a recent run row.
 * Prefers the run summary; falls back to the error message for failures.
 */
function runPreview(run: CronRunRecord): string {
  if (run.summary && run.summary.trim()) return run.summary.trim();
  if (run.status === "error" && run.error) return run.error.trim();
  if (run.status === "timeout") return "Timed out";
  if (run.status === "skipped") return "Skipped";
  if (run.status === "running") return "Running…";
  return run.status === "ok" ? "Completed" : "—";
}

/** ok / running → gold; error / timeout → red; skipped → muted. */
function runDotClass(status: string): string {
  if (status === "error" || status === "timeout") return "bg-orion-error";
  if (status === "skipped") return "bg-orion-fg-muted/50";
  return "bg-orion-gold";
}

export function AutomationSettingsView({
  jobId,
  onBack: onBackProp,
  onViewAllRuns,
}: AutomationSettingsViewProps) {
  // ---------------------------------------------------------------------------
  // Hooks — ALL hooks MUST be above any early return (Tiger #1)
  // ---------------------------------------------------------------------------
  const allJobs = useCronStore((s) => s.jobs);
  const loadJobs = useCronStore((s) => s.loadJobs);
  const toggleJob = useCronStore((s) => s.toggleJob);
  const runJobNow = useCronStore((s) => s.runJobNow);
  const deleteJob = useCronStore((s) => s.deleteJob);
  const authUser = useAuthStore((s) => s.user);
  const connectedAccounts = useConnectionStore((s) => s.accounts);
  const connectionCacheLoaded = useConnectionStore((s) => s.cacheLoaded);
  const loadConnectionCache = useConnectionStore((s) => s.loadFromCache);
  const router = useRouter();
  const setPendingPrompt = usePendingPromptStore((s) => s.setPending);

  useCronEvents();
  // IMPL-4: subscribe to cronRunEvent IPC so live tool/text/thinking events
  // from running Pi cron jobs are tracked while this detail view is open.
  useCronRunEventsListener();

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  const job = useMemo(
    () => allJobs.find((j) => j.id === jobId),
    [allJobs, jobId],
  );

  // Tiger #1: useMemo BEFORE early return. Handle job being undefined.
  const toolkitSlugs = useMemo(() => (job ? getServiceSlugs(job) : []), [job]);
  const toolkitSlugSet = useMemo(() => new Set(toolkitSlugs), [toolkitSlugs]);
  const jobConnectedAccounts = useMemo(
    () =>
      connectedAccounts.filter(
        (account) => toolkitSlugSet.has(account.toolkit) && !account.isDisabled,
      ),
    [connectedAccounts, toolkitSlugSet],
  );
  const signedInAccountLabel = useMemo(
    () => formatSignedInAccount(authUser),
    [authUser],
  );

  // useJobHealthStats uses jobId prop (always defined), safe before early return
  const stats = useJobHealthStats(jobId);

  // Recent runs (last 6) for the compact strip — read-only.
  const [recentRuns, setRecentRuns] = useState<CronRunRecord[]>([]);
  // Sticky-true after the first fetch resolves, so the hero "N successful of M
  // recent" shows "—" until real data arrives instead of flashing "0 of 0".
  const [recentRunsLoaded, setRecentRunsLoaded] = useState(false);
  const lastRunAt = job?.lastRunAt ?? null;
  const runningAtMs = job?.runningAtMs ?? null;
  useEffect(() => {
    let cancelled = false;
    listCronRuns(jobId, { limit: 6 })
      .then((runs) => {
        if (!cancelled) {
          setRecentRuns(runs);
          setRecentRunsLoaded(true);
        }
      })
      .catch((err) => {
        logger.error("Failed to load recent cron runs:", err);
        if (!cancelled) setRecentRunsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
    // Re-fetch when the job finishes a run or starts one (lastRunAt/runningAtMs change).
  }, [jobId, lastRunAt, runningAtMs]);

  useEffect(() => {
    if (toolkitSlugs.length > 0 && !connectionCacheLoaded) {
      void loadConnectionCache();
    }
  }, [connectionCacheLoaded, loadConnectionCache, toolkitSlugs.length]);

  const handleBack = useCallback(() => {
    if (onBackProp) {
      onBackProp();
    } else {
      window.history.replaceState(null, "", "#automations");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
  }, [onBackProp]);

  const handleEditInChat = useCallback(async () => {
    if (!job) return;
    setPendingPrompt({
      message: `I want to update my automation "${job.name}". Here is its current configuration. What would you like to change?`,
      automationContext: {
        jobId: job.id,
        name: job.name,
        config: JSON.stringify(job, null, 2),
      },
    });

    try {
      const { sessionId: newSessionId, conversationId } =
        await createSession("adhoc");
      const newSession = {
        id: newSessionId,
        displayName: `Edit: ${job.name}`,
        type: "adhoc" as const,
        lastActive: new Date().toISOString(),
        messageCount: 0,
        conversationId,
        messages: [],
      };
      const store = useSessionStore.getState();
      store.setActiveSession(newSession);

      const { messages: _messages, ...metadataOnly } = newSession;
      store.setRecentSessions([
        metadataOnly,
        ...(store.recentSessions || [])
          .filter((s) => s.id !== newSessionId)
          .slice(0, RECENT_SESSIONS_LIMIT - 1),
      ]);
    } catch (err) {
      logger.error("Failed to create session for automation edit:", err);
    }

    router.push("/");
  }, [job, setPendingPrompt, router]);

  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const handleDelete = useCallback(async () => {
    if (!job) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      setTimeout(() => setConfirmingDelete(false), 3000);
      return;
    }
    await deleteJob(job.id);
    handleBack();
  }, [job, confirmingDelete, deleteJob, handleBack]);

  const handleScrollToRuns = useCallback(() => {
    document
      .getElementById("recent-runs-section")
      ?.scrollIntoView({ behavior: "smooth" });
  }, []);

  const handleViewAllRuns = useCallback(() => {
    if (onViewAllRuns) {
      onViewAllRuns(jobId);
    } else {
      // TASK-003: full Runs viewer not wired yet. Until the orchestrator
      // supplies onViewAllRuns, scroll to the inline recent-runs strip so the
      // link is never a dead end.
      handleScrollToRuns();
    }
  }, [onViewAllRuns, jobId, handleScrollToRuns]);

  // ---------------------------------------------------------------------------
  // Early return — loading / not found
  // ---------------------------------------------------------------------------
  if (!job) {
    return (
      <div className="max-w-3xl mx-auto px-12 py-16">
        <button
          onClick={handleBack}
          className="flex items-center gap-1.5 text-sm text-orion-fg-muted hover:text-orion-fg mb-8 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Automations
        </button>
        <p className="text-orion-fg-muted">Automation not found.</p>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Derived (non-hook) computations — safe AFTER early return
  // ---------------------------------------------------------------------------
  const health = getJobHealthStatus(job);

  let promptMessage = "";
  let modelId: string | null = null;
  try {
    const payload = JSON.parse(job.payload);
    promptMessage = typeof payload.message === "string" ? payload.message : "";
    modelId = payload.model ?? null;
  } catch {
    /* ignore malformed payload */
  }
  const modelLabel = modelId ? getModelLabel(modelId) : null;

  // Hero meta line values
  const ageLabel = job.createdAt
    ? formatRelativeTime(job.createdAt).replace(/ ago$/, "")
    : null;
  // No total-run-count IPC exists; the hero reports the recent-run sample
  // (last 6) rather than fabricating an all-time total.
  const successfulSampleRuns = recentRuns.filter((r) => r.status === "ok").length;
  const lastRunDuration =
    job.lastDurationMs != null ? formatDuration(job.lastDurationMs) : null;

  const statusLabel = job.enabled
    ? health === "error"
      ? "Erroring"
      : "Active"
    : "Paused";

  // Agent (model/engine) card description — cron jobs have no agent slug;
  // the "agent" is the engine/model that runs the prompt.
  const engineLabel = "Agent";

  return (
    <>
      {/* Health progress bar — full width, outside the centered column */}
      <div
        className={cn("h-0.5 w-full", HEALTH_BAR_COLORS[health])}
        data-testid="health-bar"
      />

      {/* Sticky topbar: back / breadcrumb + action bar */}
      <div
        className="sticky top-0 z-10 flex items-center gap-3 px-8 h-14 bg-orion-bg border-b border-orion-border"
        data-testid="action-bar"
      >
        <button
          onClick={handleBack}
          className="flex items-center gap-1.5 text-[12.5px] text-orion-fg-subtle hover:text-orion-fg-muted transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Automations
        </button>
        <span className="text-orion-fg-faint">/</span>
        <span className="text-[12.5px] font-medium text-orion-fg truncate">
          {job.name}
        </span>

        <div className="flex-1" />

        <div className="flex items-center gap-2 shrink-0">
          <Button variant="secondary" size="sm" onClick={handleEditInChat}>
            <Pencil className="w-3 h-3 mr-1.5" />
            Edit in Chat
          </Button>
          <Button variant="secondary" size="sm" onClick={() => runJobNow(job.id)}>
            <Play className="w-3 h-3 mr-1.5" />
            Test run
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => toggleJob(job.id, !job.enabled)}
          >
            <Pause className="w-3 h-3 mr-1.5" />
            {job.enabled ? "Pause" : "Resume"}
          </Button>
          <Button variant="destructive" size="sm" onClick={handleDelete}>
            <Trash2 className="w-3 h-3 mr-1.5" />
            {confirmingDelete ? "Confirm delete" : "Delete"}
          </Button>
        </div>
      </div>

      {/* Main content */}
      <div
        className="max-w-3xl mx-auto px-10 pt-9 pb-20"
        data-testid="automation-settings-view"
      >
        {/* Cron hero */}
        <section className="flex items-start gap-5 pb-7 mb-7 border-b border-orion-border">
          <div className="w-14 h-14 shrink-0 flex items-center justify-center bg-orion-gold/[0.12] border border-orion-gold/25 text-orion-gold rounded-card">
            <Clock className="w-6 h-6" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="font-serif text-3xl leading-tight text-orion-fg">
              {job.name}
            </h1>
            {job.description && (
              <p className="text-[13.5px] text-orion-fg-muted mt-1.5 max-w-xl">
                {job.description}
              </p>
            )}
            <div className="flex items-center gap-2.5 flex-wrap text-[11.5px] text-orion-fg-subtle mt-3">
              <Badge variant="gold" size="sm">
                Cron
              </Badge>
              {ageLabel && (
                <>
                  <span className="text-orion-fg-faint">·</span>
                  <span>
                    {job.enabled ? "Running" : "Paused"}{" "}
                    <strong className="font-medium text-orion-fg">
                      {ageLabel}
                    </strong>
                  </span>
                </>
              )}
              <span className="text-orion-fg-faint">·</span>
              <span>
                {stats.loading || !recentRunsLoaded
                  ? "—"
                  : `${successfulSampleRuns} successful`}{" "}
                of{" "}
                {stats.loading || !recentRunsLoaded ? "—" : recentRuns.length}{" "}
                recent
              </span>
              <span className="text-orion-fg-faint">·</span>
              <span>
                Last run{" "}
                <strong className="font-medium text-orion-fg">
                  {formatRelativeTime(job.lastRunAt)}
                </strong>
                {lastRunDuration ? ` · ${lastRunDuration}` : ""}
              </span>
            </div>
          </div>
        </section>

        {/* Schedule */}
        <section className="mb-8">
          <SectionHeading hint="Editing is chat-based">Schedule</SectionHeading>
          <CronScheduleDisplay job={job} />
        </section>

        {/* Agent (engine / model) */}
        <section className="mb-8">
          <SectionHeading>Agent</SectionHeading>
          <button
            type="button"
            onClick={handleEditInChat}
            className="w-full flex items-center gap-3.5 text-left bg-orion-surface border border-orion-border hover:border-orion-border-strong px-4 py-3.5 rounded-card transition-colors"
          >
            <div className="w-10 h-10 shrink-0 flex items-center justify-center bg-orion-gold/[0.12] border border-orion-gold/25 text-orion-gold rounded-2">
              <Bot className="w-[18px] h-[18px]" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[13.5px] font-medium text-orion-fg">
                {engineLabel}
              </div>
              <div className="text-[11.5px] text-orion-fg-subtle truncate">
                Runs the prompt below on this automation&apos;s schedule
                {modelLabel ? ` · ${modelLabel}` : ""}
              </div>
            </div>
            <span className="shrink-0 text-[11px] text-orion-gold bg-orion-gold/[0.12] border border-orion-gold/30 px-2.5 py-1 rounded-2">
              Change agent
            </span>
          </button>
        </section>

        {/* Prompt — read-only markdown of payload.message */}
        <section className="mb-8">
          <SectionHeading hint="Used verbatim on every run">Prompt</SectionHeading>
          <div className="bg-orion-surface border border-orion-border rounded-card overflow-hidden">
            <div className="flex items-center gap-2 px-4 py-2.5 bg-orion-bg-tertiary border-b border-orion-border text-[10.5px] text-orion-fg-subtle">
              <span className="text-orion-fg-muted">Prompt</span>
              <span className="text-orion-fg-faint">·</span>
              <span>Markdown</span>
              {modelLabel && (
                <span className="ml-auto text-orion-fg-faint">{modelLabel}</span>
              )}
            </div>
            <div className="px-5 py-4">
              {promptMessage ? (
                <MarkdownView source={promptMessage} />
              ) : (
                <p className="text-sm text-orion-fg-muted">
                  No prompt configured.
                </p>
              )}
            </div>
          </div>
        </section>

        {/* Recent runs */}
        <section className="mb-8" id="recent-runs-section">
          <SectionHeading
            hint={
              <button
                type="button"
                onClick={handleViewAllRuns}
                className="inline-flex items-center gap-1 text-orion-gold hover:underline"
              >
                View all runs
                <ArrowRight className="w-3 h-3" />
              </button>
            }
          >
            Recent runs
          </SectionHeading>

          {recentRuns.length === 0 ? (
            <div className="bg-orion-surface border border-orion-border rounded-card px-4 py-6 text-center text-sm text-orion-fg-muted">
              No runs yet.
            </div>
          ) : (
            <div className="space-y-1">
              {recentRuns.map((run) => (
                <div
                  key={run.id}
                  className="grid items-center gap-3.5 bg-orion-surface border border-orion-border px-4 py-2.5 rounded-card text-[12px]"
                  style={{ gridTemplateColumns: "auto minmax(0, 1fr) auto" }}
                  data-testid="recent-run-row"
                >
                  <span
                    className={cn(
                      "w-2 h-2 rounded-dot shrink-0",
                      runDotClass(run.status),
                    )}
                  />
                  <div className="flex items-baseline gap-3 min-w-0">
                    <span className="shrink-0 tabular-nums text-orion-fg-muted">
                      {formatDateTime(run.startedAt)}
                    </span>
                    <span className="truncate text-orion-fg-muted">
                      {runPreview(run)}
                    </span>
                  </div>
                  <span className="shrink-0 tabular-nums text-orion-fg-subtle">
                    {run.durationMs != null
                      ? formatDuration(run.durationMs)
                      : "—"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Health summary + status / account / created (mapped config) */}
        <section>
          <SectionHeading>Health</SectionHeading>
          <div
            className="bg-orion-surface border border-orion-border rounded-card p-6"
            data-testid="health-summary"
          >
            <div className="grid grid-cols-3 gap-6">
              {/* Success Rate */}
              <div>
                <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint font-semibold small-caps">
                  Success rate
                </span>
                <p
                  className={cn(
                    "font-serif text-3xl mt-1",
                    stats.successRate >= 90
                      ? "text-orion-gold"
                      : stats.successRate >= 70
                        ? "text-orion-warning"
                        : "text-orion-error",
                  )}
                >
                  {stats.loading ? "--" : `${stats.successRate}%`}
                </p>
              </div>

              {/* Consecutive Errors */}
              <div>
                <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint font-semibold small-caps">
                  Consecutive errors
                </span>
                <p
                  className={cn(
                    "font-serif text-3xl mt-1",
                    job.consecutiveErrors > 0
                      ? "text-orion-error"
                      : "text-orion-fg",
                  )}
                >
                  {job.consecutiveErrors}
                </p>
              </div>

              {/* Last Error */}
              <div>
                <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint font-semibold small-caps">
                  Last error
                </span>
                <p className="text-sm text-orion-fg-muted mt-1 line-clamp-2">
                  {stats.lastErrorMessage
                    ? stats.lastErrorMessage.slice(0, 80) +
                      (stats.lastErrorMessage.length > 80 ? "..." : "")
                    : stats.loading
                      ? job.lastError || "—"
                      : "None"}
                </p>
                {(stats.lastErrorMessage ||
                  (stats.loading && job.lastError)) && (
                  <button
                    onClick={handleScrollToRuns}
                    className="text-[10px] text-orion-gold mt-1 hover:underline"
                  >
                    View runs
                  </button>
                )}
              </div>
            </div>

            {/* Status / account / created / connected apps — compact meta */}
            <div className="mt-6 pt-5 border-t border-orion-border grid grid-cols-2 gap-x-8 gap-y-3 text-[12px]">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint font-semibold small-caps">
                  Status
                </span>
                <Badge variant={job.enabled ? "gold" : "muted"} size="sm">
                  {statusLabel}
                </Badge>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint font-semibold small-caps">
                  Schedule
                </span>
                <span className="text-orion-fg text-right truncate">
                  {getScheduleDescription(job)}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint font-semibold small-caps">
                  Created
                </span>
                <span className="text-orion-fg text-right">
                  {formatCreatedBy(job.createdBy)} · {formatDateTime(job.createdAt)}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint font-semibold small-caps">
                  Orion account
                </span>
                <span className="text-orion-fg text-right truncate">
                  {signedInAccountLabel}
                </span>
              </div>

              {toolkitSlugs.length > 0 && (
                <div className="col-span-2 flex items-center justify-between gap-3">
                  <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint font-semibold small-caps shrink-0">
                    Connected apps
                  </span>
                  <div className="flex items-center gap-2 flex-wrap justify-end">
                    {toolkitSlugs.slice(0, 6).map((slug) => (
                      <span
                        key={slug}
                        className="flex items-center gap-1.5 bg-orion-bg border border-orion-border px-2 py-1 rounded-2"
                      >
                        <AppLogo slug={slug} size="sm" />
                        <span className="text-[10px] uppercase tracking-wider font-medium text-orion-fg">
                          {slug}
                        </span>
                      </span>
                    ))}
                    {toolkitSlugs.length > 6 && (
                      <span className="text-xs text-orion-fg-muted">
                        +{toolkitSlugs.length - 6} more
                      </span>
                    )}
                  </div>
                </div>
              )}

              {jobConnectedAccounts.length > 0 && (
                <div className="col-span-2 flex items-center justify-between gap-3">
                  <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint font-semibold small-caps shrink-0">
                    App accounts
                  </span>
                  <div className="flex items-center gap-2 flex-wrap justify-end">
                    {jobConnectedAccounts.slice(0, 6).map((account) => (
                      <span
                        key={account.id}
                        className="flex items-center gap-1.5 bg-orion-bg border border-orion-border px-2 py-1 rounded-2"
                      >
                        <AppLogo slug={account.toolkit} size="sm" />
                        <span className="text-xs text-orion-fg">
                          {getAccountLabel(account)}
                        </span>
                      </span>
                    ))}
                    {jobConnectedAccounts.length > 6 && (
                      <span className="text-xs text-orion-fg-muted">
                        +{jobConnectedAccounts.length - 6} more
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
