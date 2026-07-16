import { createContext, useContext, useState } from "react";
import { cn } from "../../lib/utils.js";

// Lightweight modal dialog (no Radix). Usage:
//   <Dialog>
//     <DialogTrigger asChild><Button>Open</Button></DialogTrigger>
//     <DialogContent>
//       <DialogHeader><DialogTitle>…</DialogTitle></DialogHeader>
//       …<DialogFooter>…</DialogFooter>
//     </DialogContent>
//   </Dialog>
// Or control it: <Dialog open={open} onOpenChange={setOpen}>.
const DialogContext = createContext(null);

export function Dialog({ open, onOpenChange, children }) {
  const [internal, setInternal] = useState(false);
  const isOpen = open ?? internal;
  const setOpen = onOpenChange ?? setInternal;
  return (
    <DialogContext.Provider value={{ isOpen, setOpen }}>{children}</DialogContext.Provider>
  );
}

export function DialogTrigger({ asChild, children, ...props }) {
  const { setOpen } = useContext(DialogContext);
  const open = () => setOpen(true);
  if (asChild) {
    return <span onClick={open}>{children}</span>;
  }
  return <button type="button" onClick={open} {...props}>{children}</button>;
}

export function DialogContent({ className, children, ...props }) {
  const { isOpen, setOpen } = useContext(DialogContext);
  if (!isOpen) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={() => setOpen(false)}
    >
      <div
        role="dialog"
        className={cn(
          "relative w-full max-w-lg rounded-lg border bg-background p-6 shadow-lg",
          className,
        )}
        onClick={(e) => e.stopPropagation()}
        {...props}
      >
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="absolute right-4 top-4 text-muted-foreground hover:text-foreground"
          aria-label="Close"
        >
          ✕
        </button>
        {children}
      </div>
    </div>
  );
}

export function DialogHeader({ className, ...props }) {
  return <div className={cn("mb-4 flex flex-col gap-1.5", className)} {...props} />;
}

export function DialogTitle({ className, ...props }) {
  return <h2 className={cn("text-lg font-semibold leading-none tracking-tight", className)} {...props} />;
}

export function DialogDescription({ className, ...props }) {
  return <p className={cn("text-sm text-muted-foreground", className)} {...props} />;
}

export function DialogFooter({ className, ...props }) {
  return <div className={cn("mt-6 flex justify-end gap-2", className)} {...props} />;
}
