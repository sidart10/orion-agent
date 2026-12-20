/**
 * PermissionBlock Component
 *
 * Core container component for inline permission UI.
 * Manages expanded/collapsed state and response handling.
 */

'use client';

import { useState, useEffect, useCallback, useRef, useId } from 'react';
import { cn } from '@/lib/utils';
import { PermissionCollapsed } from './PermissionCollapsed';
import { PermissionExpanded } from './PermissionExpanded';
import type { PathGrantTarget, PermissionRequest, PermissionResponse } from './types';

export interface PermissionBlockProps {
  request: PermissionRequest;
  onRespond: (response: PermissionResponse) => Promise<void>;
  className?: string;
}

export function PermissionBlock({
  request,
  onRespond,
  className,
}: PermissionBlockProps) {
  const headerId = useId();
  const contentId = useId(); // eslint-disable-line @typescript-eslint/no-unused-vars -- Preserves hook call order

  // High danger should start expanded
  const [isExpanded, setIsExpanded] = useState(request.dangerLevel === 'high');
  const [hasResponded, setHasResponded] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const hasRespondedRef = useRef(false);

  const isHighDanger = request.dangerLevel === 'high';

  // Handle allow response
  const handleAllow = useCallback(async () => {
    if (hasRespondedRef.current) return;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await onRespond({ requestId: request.requestId, decision: 'allow', persistence: 'once' });
      hasRespondedRef.current = true;
      setHasResponded(true);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Could not send permission response');
    } finally {
      setIsSubmitting(false);
    }
  }, [onRespond, request.requestId]);

  // Handle deny response
  const handleDeny = useCallback(
    async (message = 'User denied') => {
      if (hasRespondedRef.current) return;
      setIsSubmitting(true);
      setSubmitError(null);
      try {
        await onRespond({ requestId: request.requestId, decision: 'deny', persistence: 'once', message });
        hasRespondedRef.current = true;
        setHasResponded(true);
      } catch (error) {
        setSubmitError(error instanceof Error ? error.message : 'Could not send permission response');
      } finally {
        setIsSubmitting(false);
      }
    },
    [onRespond, request.requestId]
  );

  // Handle expand/collapse
  const handleExpand = useCallback(() => {
    setIsExpanded(true);
  }, []);

  const handleCollapse = useCallback(() => {
    setIsExpanded(false);
  }, []);

  // Handle keyboard toggle
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setIsExpanded((prev) => !prev);
      }
    },
    []
  );

  // #587 Phase C2 (D2): a path prompt also names the grant target (file |
  // directory); Rust derives the actual path from its pending record.
  const handleAllowAlways = useCallback(async (scope: 'project' | 'global', target?: PathGrantTarget) => {
    if (hasRespondedRef.current) return;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await onRespond({
        requestId: request.requestId,
        decision: 'allow',
        persistence: 'always',
        scope: scope === 'project' && request.projectPath
          ? { kind: 'project', projectPath: request.projectPath, ...(target ? { target } : {}) }
          : { kind: 'global', ...(target ? { target } : {}) },
      });
      hasRespondedRef.current = true;
      setHasResponded(true);
    } catch (error) {
      setSubmitError(`${error instanceof Error ? error.message : 'Could not save access rule'}. Allow once instead.`);
    } finally {
      setIsSubmitting(false);
    }
  }, [onRespond, request.projectPath, request.requestId]);

  // Create focus trap ref for accessibility
  const blockRef = useRef<HTMLDivElement>(null);

  // Focus trap for expanded view
  useEffect(() => {
    if (!isExpanded || hasResponded) return;

    const block = blockRef.current;
    if (!block) return;

    const focusableElements = block.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    const firstElement = focusableElements[0];
    const lastElement = focusableElements[focusableElements.length - 1];

    const handleTabKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;

      if (e.shiftKey) {
        if (document.activeElement === firstElement) {
          e.preventDefault();
          lastElement?.focus();
        }
      } else {
        if (document.activeElement === lastElement) {
          e.preventDefault();
          firstElement?.focus();
        }
      }
    };

    block.addEventListener('keydown', handleTabKey);
    return () => block.removeEventListener('keydown', handleTabKey);
  }, [isExpanded, hasResponded]);

  return (
    <div
      ref={blockRef}
      data-testid="permission-block"
      data-expanded={isExpanded}
      data-dangerous={isHighDanger}
      role="alertdialog"
      aria-labelledby={`${headerId}-title`}
      aria-describedby={`${headerId}-content`}
      tabIndex={!isExpanded ? 0 : undefined}
      onKeyDown={!isExpanded ? handleKeyDown : undefined}
      className={cn(
        'max-w-[520px] w-full overflow-hidden bg-orion-surface',
        // Elevation + border
        isHighDanger
          ? 'border border-orion-error/40 shadow-[0_0_20px_-4px_rgba(155,44,44,0.15)]'
          : 'border border-orion-border shadow-lg shadow-black/5',
        // Reduced motion support
        'motion-reduce:transition-none motion-reduce:animate-none',
        // Disabled state after response
        hasResponded && 'opacity-60 pointer-events-none',
        className
      )}
    >
      {/* Hidden elements for aria-labelledby and aria-describedby */}
      <span id={`${headerId}-title`} className="sr-only">
        Permission request
      </span>
      <span id={`${headerId}-content`} className="sr-only">
        {request.toolName} tool needs your approval.
      </span>

      {isExpanded ? (
        <PermissionExpanded
          request={request}
          onCollapse={handleCollapse}
          onAllow={handleAllow}
          onDeny={() => handleDeny()}
          onAllowAlways={handleAllowAlways}
          isSubmitting={isSubmitting}
        />
      ) : (
        <PermissionCollapsed
          request={request}
          onExpand={handleExpand}
          onAllow={handleAllow}
          onDeny={() => handleDeny()}
        />
      )}
      {submitError && (
        <div role="alert" className="px-4 py-2 text-xs text-orion-error border-t border-orion-error/20">
          {submitError}
        </div>
      )}
    </div>
  );
}
