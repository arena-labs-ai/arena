import * as DialogPrimitive from '@radix-ui/react-dialog';
import { type ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn.js';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;

type ContentProps = ComponentPropsWithoutRef<typeof DialogPrimitive.Content>;

export const DialogContent = ({ className, children, ...rest }: ContentProps) => (
  <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
    <DialogPrimitive.Content
      className={cn(
        'fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded border border-bench-card-border bg-bench-card font-bench-sans shadow-[6px_6px_0px_0px_var(--color-bench-shadow)] focus:outline-none',
        className,
      )}
      {...rest}
    >
      {children}
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
);
