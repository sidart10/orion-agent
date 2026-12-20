/**
 * Web Search Opt-In Checkbox
 * Smart Permission System - Phase 1
 *
 * Shows "Enable web search by default" checkbox when
 * the permission request is for WebSearch or WebFetch.
 */

'use client';

import { useState, useCallback } from 'react';

export interface WebSearchOptInProps {
  /** Whether this permission is for a web search tool */
  isWebSearchTool: boolean;
  /** Callback when opt-in state changes */
  onOptInChange?: (enabled: boolean) => void;
}

export function WebSearchOptIn({
  isWebSearchTool,
  onOptInChange,
}: WebSearchOptInProps) {
  const [enableByDefault, setEnableByDefault] = useState(false);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const checked = e.target.checked;
      setEnableByDefault(checked);
      onOptInChange?.(checked);
    },
    [onOptInChange]
  );

  // Only show for web search tools
  if (!isWebSearchTool) {
    return null;
  }

  return (
    <label className="flex items-center gap-2 text-sm text-orion-fg-muted mt-3 cursor-pointer">
      <input
        type="checkbox"
        checked={enableByDefault}
        onChange={handleChange}
        className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
      />
      <span>Enable web search by default (won't ask again)</span>
    </label>
  );
}
