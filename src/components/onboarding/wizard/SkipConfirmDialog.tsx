'use client';

import { Button } from '@/components/ui';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface SkipConfirmDialogProps {
  open: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function SkipConfirmDialog({
  open,
  busy = false,
  onCancel,
  onConfirm,
}: SkipConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Skip setup?</DialogTitle>
          <DialogDescription>
            You can connect accounts, change appearance, and finish setup later from Orion.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="tertiary" size="sm" onClick={onCancel} disabled={busy}>
            Stay here
          </Button>
          <Button variant="secondary" size="sm" onClick={onConfirm} disabled={busy}>
            Skip setup
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
