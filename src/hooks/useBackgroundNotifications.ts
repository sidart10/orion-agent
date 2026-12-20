'use client';

/**
 * useBackgroundNotifications
 *
 * Watches the streaming machine's subAgents context for background agent
 * status transitions. When a background agent completes (or errors), fires
 * a Sonner toast and plays a subtle completion sound.
 *
 * Phase 1 of the Unified Delegation Pipeline.
 */

import { useRef, useEffect } from 'react';
import { toast } from 'sonner';
import { useStreamingSelector, shallowArrayEqual } from '@/components/providers/StreamingProvider';
import type { SubAgentInfo } from '@/components/chat/activity-types';

/**
 * Play a subtle completion chime using the Web Audio API.
 * Two-tone ascending — short and non-intrusive.
 */
function playCompletionSound(isError: boolean) {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;

    // First tone
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.value = isError ? 440 : 523.25; // A4 for error, C5 for success
    gain1.gain.setValueAtTime(0.08, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc1.connect(gain1).connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.15);

    // Second tone (higher for success, lower for error)
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.value = isError ? 349.23 : 659.25; // F4 for error, E5 for success
    gain2.gain.setValueAtTime(0.08, now + 0.1);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc2.connect(gain2).connect(ctx.destination);
    osc2.start(now + 0.1);
    osc2.stop(now + 0.3);

    // Cleanup
    setTimeout(() => ctx.close(), 500);
  } catch {
    // Web Audio not available — silently skip
  }
}

/**
 * Hook that monitors background subagent status transitions and fires
 * toast notifications + completion sounds.
 */
export function useBackgroundNotifications() {
  // Selector subscription (not the per-frame legacy context): re-renders this
  // hook's host only when the subAgents array actually changes.
  const subAgents = useStreamingSelector((s) => s.subAgents, shallowArrayEqual);
  const prevSubAgentsRef = useRef<SubAgentInfo[]>([]);

  useEffect(() => {
    const prev = prevSubAgentsRef.current;

    for (const agent of subAgents) {
      if (!agent.isBackground) continue;

      const prevAgent = prev.find((a) => a.id === agent.id);

      // Detect running → terminal transition
      if (prevAgent?.status === 'running' && agent.status !== 'running') {
        const isError = agent.status === 'error';
        const isCancelled = agent.status === 'cancelled';

        const statusLabel = isError ? 'failed' : isCancelled ? 'cancelled' : 'completed';

        toast(`${agent.agentType} ${statusLabel}`, {
          description: agent.progressSummary || agent.description,
          duration: 5000,
        });

        playCompletionSound(isError);
      }
    }

    prevSubAgentsRef.current = subAgents;
  }, [subAgents]);
}
