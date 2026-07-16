import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { type ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn.js';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bench-ink focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-bench-solid-bg text-bench-solid-fg hover:bg-bench-solid-bg/90',
        secondary: 'bg-bench-muted-bg text-bench-ink hover:bg-bench-border',
        ghost: 'text-bench-ink-soft hover:bg-bench-muted-bg',
        outline: 'border border-bench-border bg-bench-card text-bench-ink hover:bg-bench-muted-bg',
        accent: 'bg-bench-accent text-bench-on-accent hover:bg-bench-accent/90',
      },
      size: {
        sm: 'h-8 px-3',
        md: 'h-10 px-4',
        lg: 'h-12 px-6 text-base',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

type ButtonProps = ComponentPropsWithoutRef<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  };

export const Button = ({ asChild, className, variant, size, ...rest }: ButtonProps) => {
  const Comp = asChild ? Slot : 'button';
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...rest} />;
};
