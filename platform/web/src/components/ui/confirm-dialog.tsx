import { type ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from './dialog.js';
import { CtaButton } from '../bench/cta-button.js';

type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Body content — pass Text nodes so callers can inject contextual warnings. */
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  confirmPending?: boolean;
  /** Renders the confirm button in the warn tone for destructive actions. */
  destructive?: boolean;
  /** Hides the confirm button entirely — turns the dialog into an informational
   *  "you can't proceed" popup with only the cancel/close button. */
  hideConfirm?: boolean;
};

// Small reusable confirmation modal built on the Radix dialog primitives.
// Use for any "are you sure?" flow; styled to match the app's design system.
export const ConfirmDialog = ({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  onConfirm,
  confirmPending = false,
  destructive = false,
  hideConfirm = false,
}: ConfirmDialogProps) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="w-[min(440px,calc(100vw-2rem))] p-6">
      <div className="flex flex-col gap-4">
        <DialogTitle className="m-0 font-bench-sans text-[18.4px] font-extrabold uppercase tracking-[1px] text-bench-ink">
          {title}
        </DialogTitle>
        {children && <div className="flex flex-col gap-2">{children}</div>}
        <div className="mt-2 flex items-center justify-end gap-3">
          <CtaButton variant="outlineDark" onClick={() => onOpenChange(false)} disabled={confirmPending}>
            {cancelLabel}
          </CtaButton>
          {!hideConfirm && (
            <CtaButton
              variant={destructive ? 'destructive' : 'solidDark'}
              onClick={onConfirm}
              disabled={confirmPending}
            >
              {confirmLabel}
            </CtaButton>
          )}
        </div>
      </div>
    </DialogContent>
  </Dialog>
);
