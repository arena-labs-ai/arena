import { cva, type VariantProps } from 'class-variance-authority';
import { type ComponentPropsWithoutRef, type ElementType, type ReactNode } from 'react';
import { cn } from '../../lib/cn.js';

const typographyVariants = cva('', {
  variants: {
    variant: {
      textNormal: 'text-base leading-relaxed text-bench-ink',
      textNormalEmphasis: 'text-base leading-relaxed font-semibold text-bench-ink',
      textBigInfo: 'text-3xl font-semibold tracking-tight text-bench-ink',
      textButton: 'text-sm font-medium',
      textCaption: 'text-sm text-bench-ink-muted',
      textLabel: 'text-xs uppercase tracking-wide text-bench-ink-muted',
      textCode: 'rounded bg-bench-muted-bg px-1 font-mono text-sm text-bench-ink',
    },
  },
  defaultVariants: { variant: 'textNormal' },
});

const variantToTag: Record<NonNullable<VariantProps<typeof typographyVariants>['variant']>, ElementType> = {
  textNormal: 'p',
  textNormalEmphasis: 'p',
  textBigInfo: 'h2',
  textButton: 'span',
  textCaption: 'p',
  textLabel: 'span',
  textCode: 'code',
};

type TypographyProps = VariantProps<typeof typographyVariants> & {
  className?: string;
  children?: ReactNode;
} & Omit<ComponentPropsWithoutRef<'p'>, 'className' | 'children'>;

export const Typography = ({ variant, className, children, ...rest }: TypographyProps) => {
  const Tag = variantToTag[variant ?? 'textNormal'];
  return (
    <Tag className={cn(typographyVariants({ variant }), className)} {...rest}>
      {children}
    </Tag>
  );
};
