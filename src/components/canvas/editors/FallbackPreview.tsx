/**
 * FallbackPreview - Metadata display for unsupported file types
 * Story 3.4: Fallback Preview for Unsupported File Types
 *
 * Shows file metadata (name, size, modified date, extension) and
 * an "Open in default app" button for files that cannot be previewed.
 */

'use client';

import { useState, useEffect } from 'react';
import { stat } from '@tauri-apps/plugin-fs';
import { openPath } from '@tauri-apps/plugin-opener';
import { FileQuestion } from 'lucide-react';
import { Button } from '@/components/ui';
import { logger } from '@/lib/logger';

interface FallbackPreviewProps {
  filePath: string;
  fileName: string;
  extension: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export default function FallbackPreview({ filePath, fileName, extension }: FallbackPreviewProps) {
  const [fileSize, setFileSize] = useState<string | null>(null);
  const [modifiedDate, setModifiedDate] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function loadMetadata() {
      try {
        const info = await stat(filePath);
        if (cancelled) return;

        if (typeof info.size === 'number') {
          setFileSize(formatSize(info.size));
        }
        if (info.mtime) {
          const d = info.mtime instanceof Date ? info.mtime : new Date(info.mtime);
          setModifiedDate(formatDate(d));
        }
      } catch (err) {
        logger.error('FallbackPreview: stat failed', err);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    }

    loadMetadata();
    return () => {
      cancelled = true;
    };
  }, [filePath]);

  async function handleOpen() {
    try {
      await openPath(filePath);
    } catch (err) {
      logger.error('FallbackPreview: open failed', err);
    }
  }

  return (
    <div className="flex flex-col items-center justify-center h-full gap-4 p-8 text-center">
      <FileQuestion className="w-16 h-16 text-orion-fg-muted" />

      <div className="space-y-1">
        <p className="text-lg font-medium text-orion-fg">{fileName}</p>
        <p className="text-sm text-orion-fg-muted">
          {extension ? `.${extension} file` : 'Unknown file'} — cannot be previewed
        </p>
      </div>

      {loaded && (
        <div className="text-sm text-orion-fg-muted space-y-1">
          {fileSize && <p>{fileSize}</p>}
          {modifiedDate && <p>{modifiedDate}</p>}
        </div>
      )}

      <Button variant="default" onClick={handleOpen}>
        Open in default app
      </Button>
    </div>
  );
}
