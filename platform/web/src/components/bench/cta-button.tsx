import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { type ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn.js';

const ctaVariants = cva(
  'inline-flex cursor-pointer items-center justify-center gap-2 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bench-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60',
  {
    variants: {
      variant: {
        primaryPill:
          'bg-bench-accent px-3 py-1 text-[15px] font-semibold text-bench-on-accent hover:bg-bench-accent/90',
        bluePill: 'bg-bench-accent px-4 py-2 text-[16px] font-semibold text-bench-on-accent hover:bg-bench-accent/90',
        ghostLink: 'p-2 text-[15px] font-normal text-bench-accent hover:bg-bench-accent/10',
        outlineDark:
          'border border-bench-card-border bg-bench-card py-2 pl-3 pr-5 text-[16px] font-semibold text-bench-ink hover:bg-bench-muted-bg',
        solidDark:
          'bg-bench-solid-bg py-3 pl-5 pr-4 text-[16px] font-semibold text-bench-solid-fg hover:bg-bench-solid-bg/90',
        chipPill:
          'border border-bench-accent py-2 px-3 text-[16px] font-normal text-bench-accent hover:bg-bench-accent/5',
        destructive: 'bg-bench-warn py-3 px-5 text-[16px] font-semibold text-bench-on-accent hover:bg-bench-warn/90',
      },
    },
    defaultVariants: { variant: 'primaryPill' },
  },
);

type CtaButtonProps = ComponentPropsWithoutRef<'button'> &
  VariantProps<typeof ctaVariants> & {
    asChild?: boolean;
  };

export const CtaButton = ({ asChild, className, variant, ...rest }: CtaButtonProps) => {
  const Comp = asChild ? Slot : 'button';
  return <Comp className={cn(ctaVariants({ variant }), className)} {...rest} />;
};
