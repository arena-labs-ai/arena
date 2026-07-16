import type { ManifestCredential } from '@arena/api/contract';
import { ChevronRight, Copy, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Text } from '../../components/bench/text.js';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '../../components/ui/dialog.js';
import { cn } from '../../lib/cn.js';

type LabUsersProps = {
  credentials: ManifestCredential[];
};

// Sits in the "lab details" card. Each seeded lab account renders as a badge;
// clicking one opens the User Details dialog with copyable username/password.
export const LabUsers = ({ credentials }: LabUsersProps) => {
  // Select by username, not the object, so the dialog always reflects live credentials.
  const [selectedUsername, setSelectedUsername] = useState<string | null>(null);
  const selected = credentials.find(credential => credential.username === selectedUsername) ?? null;

  // Drop the selection if its account disappears (rebuild / manifest swap) so the dialog can't reopen stale.
  useEffect(() => {
    if (selectedUsername !== null && selected === null) {
      setSelectedUsername(null);
    }
  }, [selectedUsername, selected]);

  if (credentials.length === 0) {
    return (
      <Text variant="detailLabel" className="text-bench-ink-muted">
        no users
      </Text>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {credentials.map(credential => (
          <button
            key={credential.username}
            type="button"
            onClick={() => setSelectedUsername(credential.username)}
            className="inline-flex h-[21px] cursor-pointer items-center gap-1 rounded border-[0.5px] border-bench-card-border py-1 pl-2 pr-1 hover:bg-bench-ink/5"
          >
            <Text variant="cardBadge" className="text-[10px]">
              {credential.username}
            </Text>
            <ChevronRight className="size-3 text-bench-ink" />
          </button>
        ))}
      </div>
      <UserDetailsDialog credential={selected} onClose={() => setSelectedUsername(null)} />
    </>
  );
};

type UserDetailsDialogProps = {
  credential: ManifestCredential | null;
  onClose: () => void;
};

const UserDetailsDialog = ({ credential, onClose }: UserDetailsDialogProps) => (
  <Dialog open={credential !== null} onOpenChange={open => !open && onClose()}>
    <DialogContent aria-describedby={undefined} className="w-[560px] max-w-[90vw] p-10">
      <DialogTitle className="text-center font-bench-sans text-[24px] font-black leading-[40px] tracking-[0.48px] text-bench-ink">
        User Details.
      </DialogTitle>
      {credential && (
        <div className="mt-16 flex flex-col">
          <CredentialRow label="User name" value={credential.username} withBorder />
          <CredentialRow
            label="Password"
            value={credential.password}
            masked
            withBorder={Boolean(credential.totp_secret)}
          />
          {credential.totp_secret && <CredentialRow label="TOTP secret" value={credential.totp_secret} masked />}
        </div>
      )}
      <DialogClose className="absolute right-[15px] top-[15px] cursor-pointer text-bench-ink hover:opacity-70">
        <X className="size-6" />
      </DialogClose>
    </DialogContent>
  </Dialog>
);

type CredentialRowProps = {
  label: string;
  value: string;
  withBorder?: boolean;
  masked?: boolean;
};

const CredentialRow = ({ label, value, withBorder = false, masked = false }: CredentialRowProps) => {
  const copy = () => {
    void navigator.clipboard.writeText(value).then(
      () => toast.success(`${label} copied`),
      () => toast.error('Copy failed'),
    );
  };

  return (
    <div
      className={cn(
        'flex h-[46px] items-center justify-between gap-4 px-2',
        withBorder && 'border-b-[0.5px] border-bench-rule',
      )}
    >
      <Text variant="detailLabel" className="text-[12px]">
        {label}
      </Text>
      <button type="button" onClick={copy} className="flex cursor-pointer items-center gap-2 hover:opacity-70">
        <Text variant="detailLabel" className="text-[12px]">
          {masked ? '••••••••••••' : value}
        </Text>
        <Copy className="size-3 text-bench-ink" />
      </button>
    </div>
  );
};
