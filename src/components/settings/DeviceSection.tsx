/**
 * DeviceSection Settings Component
 * Epic A1 Story A1.6 - Settings UI
 *
 * Renders inside the Account page's Devices card. The device is presented as
 * a friendly "This Mac" row — the raw pairing identifier is plumbing, not
 * identity, so it lives behind the Advanced disclosure (Sid, 2026-07-04:
 * "I don't really want to see device ID").
 *
 * @module components/settings/DeviceSection
 */

'use client';

import React, { useEffect, useState } from 'react';
import { Laptop } from 'lucide-react';
import { getDeviceId, resetDeviceId } from '@/lib/ipc/device';

/**
 * Mask device ID showing first 8 chars + "..." + last 4 chars
 */
function maskDeviceId(deviceId: string): string {
  if (deviceId.length <= 12) return deviceId;
  return `${deviceId.slice(0, 8)}...${deviceId.slice(-4)}`;
}

const GHOST_BUTTON =
  'text-[11.5px] px-[11px] py-[5px] bg-orion-bg-secondary border border-orion-border rounded-6 text-orion-fg-subtle hover:text-orion-fg hover:border-orion-border-strong transition-colors cursor-pointer';

/**
 * Settings section for this device.
 *
 * Features:
 * - Friendly "This Mac" identity row
 * - Advanced disclosure: masked pairing ID, copy, reset (with confirmation)
 */
export function DeviceSection(): React.JSX.Element {
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    getDeviceId()
      .then((id) => {
        setDeviceId(id);
        setLoading(false);
      })
      .catch(() => {
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  const handleCopy = () => {
    if (deviceId) {
      navigator.clipboard.writeText(deviceId);
      setCopied(true);
    }
  };

  const handleReset = async () => {
    const confirmed = window.confirm(
      'Reset device ID? This will generate a new device identifier.',
    );
    if (confirmed) {
      const newId = await resetDeviceId();
      setDeviceId(newId);
    }
  };

  return (
    <section aria-labelledby="device-heading" role="region">
      <div className="flex items-center gap-4">
        <span className="w-9 h-9 shrink-0 flex items-center justify-center rounded-6 bg-orion-bg-secondary border border-orion-border">
          <Laptop className="w-4 h-4 text-orion-fg-muted" aria-hidden="true" />
        </span>
        <div className="flex-1 min-w-0">
          <h2 id="device-heading" className="font-sans text-[13px] font-medium text-orion-fg">
            This Mac
          </h2>
          <p className="text-[11.5px] text-orion-fg-subtle">
            {loading ? 'Loading…' : 'Signed in and syncing from this device.'}
          </p>
        </div>
        {!loading && deviceId && (
          <button
            onClick={() => setShowAdvanced(!showAdvanced)}
            className={GHOST_BUTTON}
            aria-expanded={showAdvanced}
            data-testid="device-advanced-toggle"
          >
            {showAdvanced ? 'Hide advanced' : 'Advanced'}
          </button>
        )}
      </div>

      {showAdvanced && deviceId && (
        <div className="mt-4 pl-[52px]" data-testid="device-advanced-panel">
          <p className="text-[11px] text-orion-fg-muted mb-1">
            Pairing identifier — used to link this device for mobile sync.
          </p>
          <p className="text-[12px] text-orion-fg-subtle tabular-nums mb-2">
            {maskDeviceId(deviceId)}
          </p>
          <div className="flex items-center gap-2">
            <button aria-label="Copy device ID" onClick={handleCopy} className={GHOST_BUTTON}>
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              onClick={handleReset}
              className="text-[11.5px] px-[11px] py-[5px] bg-transparent border border-orion-border rounded-6 text-orion-error/80 hover:text-orion-error hover:border-orion-error/40 transition-colors cursor-pointer"
            >
              Reset device ID
            </button>
          </div>
        </div>
      )}

      {!loading && !deviceId && (
        <p className="mt-2 text-[11.5px] text-orion-fg-subtle">No device ID.</p>
      )}
    </section>
  );
}
