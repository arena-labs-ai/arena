import { cva, type VariantProps } from 'class-variance-authority';
import { type ComponentPropsWithoutRef, type ElementType, type ReactNode } from 'react';
import { cn } from '../../lib/cn.js';

const textVariants = cva('font-bench-sans text-bench-ink', {
  variants: {
    variant: {
      brand: 'text-[12px] font-black uppercase tracking-[0.6px]',
      nav: 'text-[18.4px] font-black uppercase tracking-[1px]',
      navMuted: 'text-[18.4px] font-black uppercase tracking-[1px] text-bench-ink/60',
      eyebrow: 'text-[12px] font-semibold uppercase tracking-[0.6px]',
      sectionHeading: 'text-[18.4px] font-extrabold uppercase tracking-[1px]',
      tab: 'text-[18.4px] font-extrabold uppercase tracking-[1px]',
      displayHeroSans: 'text-[80px] font-black leading-[94px] tracking-[-2px]',
      displayHeroSerif: 'font-bench-serif text-[80px] italic leading-[94px] tracking-[1px] text-bench-accent',
      heroTitle: 'text-[80px] font-black leading-none tracking-[-2px]',
      heroTagline: 'text-[24px] font-extralight tracking-[1px]',
      promptWord: 'text-[32px] font-black tracking-[0.64px]',
      cardTitle: 'text-[14px] font-semibold uppercase tracking-[0.14px]',
      cardBadge: 'text-[11px] font-medium uppercase',
      cardTag: 'text-[11px] uppercase',
      body: 'text-[16px] font-normal leading-[18px]',
      bodyEmphasis: 'text-[16px] font-semibold',
      detailLabel: 'text-[13px] font-medium text-bench-ink',
      badge: 'text-[16px] font-medium uppercase',
      ctaPrimary: 'text-[15px] font-semibold text-bench-on-accent',
      ctaSecondary: 'text-[15px] font-normal text-bench-accent',
      ctaInline: 'text-[16px] font-semibold text-bench-ink',
      chip: 'font-bench-serif text-[16px] font-black italic text-bench-accent',
      promptChip: 'font-bench-serif text-[32px] font-black italic tracking-[0.64px] text-bench-accent',
      filterChip: 'font-bench-serif text-[16px] italic tracking-[0.32px] text-bench-accent',
      mono: 'font-bench-mono text-[12px] tracking-[0.6px] text-bench-ink',
    },
  },
  defaultVariants: { variant: 'body' },
});

const variantToTag: Record<NonNullable<VariantProps<typeof textVariants>['variant']>, ElementType> = {
  brand: 'span',
  nav: 'span',
  navMuted: 'span',
  eyebrow: 'span',
  sectionHeading: 'h2',
  tab: 'span',
  displayHeroSans: 'span',
  displayHeroSerif: 'span',
  heroTitle: 'span',
  heroTagline: 'p',
  promptWord: 'span',
  cardTitle: 'span',
  cardBadge: 'span',
  cardTag: 'span',
  body: 'p',
  bodyEmphasis: 'p',
  detailLabel: 'span',
  badge: 'span',
  ctaPrimary: 'span',
  ctaSecondary: 'span',
  ctaInline: 'span',
  chip: 'span',
  promptChip: 'span',
  filterChip: 'span',
  mono: 'span',
};

type TextProps = VariantProps<typeof textVariants> & {
  className?: string;
  children?: ReactNode;
} & Omit<ComponentPropsWithoutRef<'p'>, 'className' | 'children'>;

export const Text = ({ variant, className, children, ...rest }: TextProps) => {
  const Tag = variantToTag[variant ?? 'body'];
  return (
    <Tag className={cn(textVariants({ variant }), className)} {...rest}>
      {children}
    </Tag>
  );
};
