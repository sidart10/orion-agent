/**
 * useProjectActivity — recent activity events for a project's Home feed.
 *
 * Thin fetch wrapper over getProjectActivity (session_index + para_task_runs +
 * cron_jobs). Returns flat, time-sorted rows; the consuming .tsx groups them by
 * day and maps them to JSX. Pass `null` to skip fetching (e.g. when the Home tab
 * is not active).
 */

"use client";

import { useState, useEffect } from "react";
import {
  getProjectActivity,
  type ProjectActivityRow,
} from "@/lib/para/queries/activity-feed";
import { logger } from "@/lib/logger";

export interface ProjectActivityData {
  rows: ProjectActivityRow[];
  isLoading: boolean;
}

export function useProjectActivity(
  projectId: string | null,
): ProjectActivityData {
  const [rows, setRows] = useState<ProjectActivityRow[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    if (!projectId) {
      setRows([]);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);

    getProjectActivity(projectId)
      .then((r) => {
        if (!cancelled) setRows(r);
      })
      .catch((err) => {
        if (!cancelled) logger.error("[useProjectActivity] Failed:", err);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  return { rows, isLoading };
}
