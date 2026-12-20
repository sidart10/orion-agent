'use client';

/**
 * PlatformCard — Bot platform connection card (Telegram / Discord).
 *
 * Shows connection status, enable/disable toggle, and token configuration.
 * Follows STATUS_STYLES pattern from orion-component-standards.
 */

import { useState, useCallback } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import { ToggleSwitch } from '@/components/ui/toggle-switch';
import type { PlatformStatus } from '@/stores/botStore';

// ─── Status Styles ────────────────────────────────────────────────

const STATUS_STYLES = {
  connected: {
    bg: 'bg-orion-success/20',
    text: 'text-orion-success',
    dot: 'bg-orion-success',
    label: 'Connected',
  },
  connecting: {
    bg: 'bg-orion-gold/20',
    text: 'text-orion-gold',
    dot: 'bg-orion-gold',
    label: 'Connecting...',
  },
  disconnected: {
    bg: 'bg-orion-fg-muted/20',
    text: 'text-orion-fg-muted',
    dot: 'bg-orion-fg-muted/50',
    label: 'Not configured',
  },
  error: {
    bg: 'bg-orion-error/20',
    text: 'text-orion-error',
    dot: 'bg-orion-error',
    label: 'Error',
  },
  conflict: {
    bg: 'bg-orion-warning/20',
    text: 'text-orion-warning',
    dot: 'bg-orion-warning',
    label: 'Conflict',
  },
} as const;

// ─── Props ────────────────────────────────────────────────────────

interface PlatformCardProps {
  platform: 'telegram' | 'discord';
  status: PlatformStatus;
  error: string | null;
  hasToken: boolean;
  onSetToken: (token: string) => void;
  onToggle: (enabled: boolean) => void;
}

// ─── Platform Display Config ──────────────────────────────────────

const PLATFORM_CONFIG = {
  telegram: {
    displayName: 'Telegram',
    tokenLabel: 'Bot Token',
    tokenPlaceholder: '123456:ABC-DEF1234...',
    setupLabel: 'Set Up Telegram Bot',
    tokenHint: 'Get a token from @BotFather on Telegram',
  },
  discord: {
    displayName: 'Discord',
    tokenLabel: 'Bot Token',
    tokenPlaceholder: 'MTIzNDU2Nzg5MDEy...',
    setupLabel: 'Set Up Discord Bot',
    tokenHint: 'Get a token from the Discord Developer Portal',
  },
} as const;

// ─── Component ────────────────────────────────────────────────────

export function PlatformCard({
  platform,
  status,
  error,
  hasToken,
  onSetToken,
  onToggle,
}: PlatformCardProps) {
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [tokenValue, setTokenValue] = useState('');
  const [tokenVisible, setTokenVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const config = PLATFORM_CONFIG[platform];
  const style = STATUS_STYLES[status];
  const isConnected = status === 'connected';
  const isEnabled = status === 'connected' || status === 'connecting';

  const handleSubmitToken = useCallback(async () => {
    if (!tokenValue.trim()) return;
    setSubmitting(true);
    try {
      onSetToken(tokenValue.trim());
      setTokenValue('');
      setShowTokenInput(false);
    } finally {
      setSubmitting(false);
    }
  }, [tokenValue, onSetToken]);

  const handleToggle = useCallback(
    (checked: boolean) => {
      onToggle(checked);
    },
    [onToggle],
  );

  return (
    <div className="bg-orion-surface p-5" data-testid={`platform-card-${platform}`}>
      {/* Header row: name + status + toggle */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-3">
          <h3 className="font-sans text-sm font-semibold text-orion-fg">{config.displayName}</h3>
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-xs font-medium ${style.bg} ${style.text}`}
          >
            <span className={`w-1.5 h-1.5 ${style.dot}`} />
            {style.label}
          </span>
        </div>

        {hasToken && (
          <ToggleSwitch
            checked={isEnabled}
            onChange={handleToggle}
            disabled={status === 'connecting'}
            label={`Toggle ${config.displayName}`}
            size="sm"
          />
        )}
      </div>

      {/* Error message */}
      {status === 'error' && error && (
        <div className="bg-orion-error/10 border border-orion-error/30 px-3 py-2 mb-3">
          <p className="text-xs text-orion-error">{error}</p>
        </div>
      )}

      {/* Conflict message */}
      {status === 'conflict' && (
        <div className="bg-orion-warning/10 border border-orion-warning/30 px-3 py-2 mb-3">
          <p className="text-xs text-orion-warning">
            This bot is running on another device. Only one device can run a bot at a time.
          </p>
        </div>
      )}

      {/* Token setup / change */}
      {!hasToken && !showTokenInput && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setShowTokenInput(true)}
          data-testid={`${platform}-setup-btn`}
        >
          {config.setupLabel}
        </Button>
      )}

      {hasToken && !showTokenInput && (
        <button
          onClick={() => setShowTokenInput(true)}
          className="text-[10px] uppercase tracking-widest text-orion-fg-muted hover:text-orion-gold transition-colors duration-100"
          data-testid={`${platform}-change-token-btn`}
        >
          Change Token
        </button>
      )}

      {showTokenInput && (
        <div className="mt-3 space-y-2">
          <label className="block text-xs text-orion-fg-muted">{config.tokenLabel}</label>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Input
                type={tokenVisible ? 'text' : 'password'}
                value={tokenValue}
                onChange={(e) => setTokenValue(e.target.value)}
                placeholder={config.tokenPlaceholder}
                className="pr-8 text-sm"
                data-testid={`${platform}-token-input`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSubmitToken();
                }}
              />
              <button
                type="button"
                onClick={() => setTokenVisible(!tokenVisible)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-orion-fg-muted hover:text-orion-fg transition-colors"
                aria-label={tokenVisible ? 'Hide token' : 'Reveal token'}
              >
                {tokenVisible ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
            <Button
              variant="default"
              size="sm"
              onClick={handleSubmitToken}
              disabled={!tokenValue.trim() || submitting}
              loading={submitting}
              data-testid={`${platform}-save-token-btn`}
            >
              Save
            </Button>
            <Button
              variant="tertiary"
              size="sm"
              onClick={() => {
                setShowTokenInput(false);
                setTokenValue('');
                setTokenVisible(false);
              }}
            >
              Cancel
            </Button>
          </div>
          <p className="text-[10px] text-orion-fg-subtle">{config.tokenHint}</p>
        </div>
      )}
    </div>
  );
}
