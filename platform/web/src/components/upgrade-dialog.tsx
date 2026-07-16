import { type PremiumRequestInput, PremiumRequestInputSchema } from '@arena/api/contract';
import { Check } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { errorCode } from '../lib/api.js';
import { Button } from './ui/button.js';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from './ui/dialog.js';
import { Input } from './ui/input.js';
import { Label } from './ui/label.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.js';
import upgradeIllustration from '../assets/upgrade-illustration.png';

export type UpgradeReason = 'high-difficulty' | 'lab-limit' | 'parallel-limit';

const headingFor = (reason: UpgradeReason, labLimit: number, difficulty: string): string => {
  switch (reason) {
    case 'high-difficulty':
      return `You've built a lab at ${difficulty} difficulty. Upgrade your account to generate.`;
    case 'parallel-limit':
      return `You can run up to ${labLimit} labs at once. Upgrade your account to run more.`;
    case 'lab-limit':
      return `You've reached the limit of ${labLimit} labs. Upgrade your account to generate more.`;
  }
};

const PERKS = ['10 labs', '10 parallel instances', 'High difficulty levels unlocked', 'Labs live for 48 hours'];

// TODO: confirm the exact option lists with @ofir.
const COMPANY_SIZES = ['1–10 employees', '11–50 employees', '50–100 employees', '100–500 employees', '500+ employees'];
const USE_CASES = [
  'Assessing AI pentesting vendors',
  'Benchmarking our own agent',
  'Security research',
  'Training & education',
  'Other',
];

export type UpgradeFormValues = PremiumRequestInput;

const EMPTY_FORM: UpgradeFormValues = {
  fullName: '',
  workEmail: '',
  companyName: '',
  companySize: '',
  role: '',
  primaryUseCase: '',
};

type FieldErrors = Partial<Record<keyof UpgradeFormValues, string | undefined>>;

type UpgradeDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reason: UpgradeReason;
  labLimit?: number | undefined;
  difficulty?: string | undefined;
  onSubmit?: (values: UpgradeFormValues) => Promise<void> | void;
};

export const UpgradeDialog = ({
  open,
  onOpenChange,
  reason,
  labLimit = 3,
  difficulty = 'high',
  onSubmit,
}: UpgradeDialogProps) => {
  const [values, setValues] = useState<UpgradeFormValues>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);

  const setField = (key: keyof UpgradeFormValues, value: string) => {
    setValues(prev => ({ ...prev, [key]: value }));
    setErrors(prev => ({ ...prev, [key]: undefined }));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = PremiumRequestInputSchema.safeParse(values);
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors;
      setErrors({
        fullName: fieldErrors.fullName?.[0],
        workEmail: fieldErrors.workEmail?.[0],
        companyName: fieldErrors.companyName?.[0],
        companySize: fieldErrors.companySize?.[0],
        role: fieldErrors.role?.[0],
        primaryUseCase: fieldErrors.primaryUseCase?.[0],
      });
      return;
    }
    setSubmitting(true);
    try {
      // Posts the lead to the premium-requests Slack channel. HubSpot CRM sync
      // is a separate path.
      await onSubmit?.(parsed.data);
      toast.success("Thanks — we'll review your request and get back to you shortly.");
      setValues(EMPTY_FORM);
      onOpenChange(false);
    } catch (err) {
      toast.error(
        errorCode(err) === 'rate_limited'
          ? 'Please wait before submitting another request.'
          : 'Something went wrong sending your request. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex w-[min(1080px,calc(100vw-2rem))] items-stretch gap-10 py-4 pl-4 pr-6 md:aspect-[1266/726]">
        <aside className="relative hidden w-[400px] shrink-0 overflow-hidden rounded bg-bench-surface md:block">
          {/* ARENA illustration (Gemini-generated) — bottom-anchored and oversized per Figma node 2690:13559. */}
          <img
            src={upgradeIllustration}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-[-50%] w-[165%] max-w-none"
          />
          <ul className="absolute left-1/2 top-6 flex -translate-x-1/2 flex-col gap-6">
            {PERKS.map(perk => (
              <li
                key={perk}
                className="flex items-center gap-2 whitespace-nowrap font-bench-serif text-2xl font-bold italic text-bench-accent"
              >
                <Check className="size-4 shrink-0" strokeWidth={2.5} />
                {perk}
              </li>
            ))}
          </ul>
        </aside>

        <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto py-3">
          <DialogTitle className="max-w-[34rem] text-[2rem] font-black leading-[2.5rem] tracking-tight text-bench-ink">
            {headingFor(reason, labLimit, difficulty)}
          </DialogTitle>

          <form
            onSubmit={event => {
              void handleSubmit(event);
            }}
            className="flex flex-1 flex-col gap-6"
          >
            <DialogDescription className="text-base text-bench-ink">
              Fill in your contact information so we can review your request and give you full access
            </DialogDescription>

            <div className="grid grid-cols-1 gap-x-6 gap-y-6 sm:grid-cols-2">
              <Field label="Full name" error={errors.fullName}>
                <Input
                  value={values.fullName}
                  onChange={event => setField('fullName', event.target.value)}
                  placeholder="Write your name here"
                  autoComplete="name"
                />
              </Field>

              <Field label="Work email" error={errors.workEmail}>
                <Input
                  type="email"
                  value={values.workEmail}
                  onChange={event => setField('workEmail', event.target.value)}
                  placeholder="e.g example@gmail.com"
                  autoComplete="email"
                />
              </Field>

              <Field label="Company name" error={errors.companyName}>
                <Input
                  value={values.companyName}
                  onChange={event => setField('companyName', event.target.value)}
                  placeholder="Write your company name here"
                  autoComplete="organization"
                />
              </Field>

              <Field label="Company size" error={errors.companySize}>
                <Select value={values.companySize} onValueChange={value => setField('companySize', value)}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select company size" />
                  </SelectTrigger>
                  <SelectContent>
                    {COMPANY_SIZES.map(option => (
                      <SelectItem key={option} value={option}>
                        {option}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field label="Role" error={errors.role}>
                <Input
                  value={values.role}
                  onChange={event => setField('role', event.target.value)}
                  placeholder="Write your role here"
                  autoComplete="organization-title"
                />
              </Field>

              <Field label="Primary use case" error={errors.primaryUseCase}>
                <Select value={values.primaryUseCase} onValueChange={value => setField('primaryUseCase', value)}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a primary use case" />
                  </SelectTrigger>
                  <SelectContent>
                    {USE_CASES.map(option => (
                      <SelectItem key={option} value={option}>
                        {option}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <div className="mt-auto flex items-center justify-end gap-4 pt-2">
              <DialogClose asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="rounded-full px-4 text-base font-normal text-bench-accent hover:bg-bench-accent/10"
                >
                  Maybe Next Time
                </Button>
              </DialogClose>
              <Button
                type="submit"
                variant="accent"
                disabled={submitting}
                className="rounded-full px-5 text-base font-semibold"
              >
                {submitting ? 'Sending…' : 'Go Unlimited'}
              </Button>
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
};

type FieldProps = {
  label: string;
  error?: string | undefined;
  children: ReactNode;
};

const Field = ({ label, error, children }: FieldProps) => (
  <div className="flex flex-col gap-1">
    <Label>{label}</Label>
    {children}
    {error ? <span className="text-xs text-bench-warn">{error}</span> : null}
  </div>
);
