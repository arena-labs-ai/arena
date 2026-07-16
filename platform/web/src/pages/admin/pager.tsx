import { CtaButton } from '../../components/bench/cta-button.js';
import { Text } from '../../components/bench/text.js';

type PagerProps = {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  /** Dim controls while a page is fetching, without unmounting them. */
  busy?: boolean;
};

// Numbered prev/next pager shared by the admin lists. Renders nothing when the
// whole result set fits on one page.
export const Pager = ({ page, pageSize, total, onPage, busy = false }: PagerProps) => {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) {
    return (
      <Text variant="body" className="text-[13px] text-bench-ink/60">
        {total} total
      </Text>
    );
  }
  return (
    <div className="flex items-center gap-3">
      <CtaButton
        variant="outlineDark"
        className="px-3 py-1.5 text-[13px]"
        disabled={busy || page <= 1}
        onClick={() => onPage(page - 1)}
      >
        Prev
      </CtaButton>
      <Text variant="body" className="text-[13px] text-bench-ink/60">
        Page {page} of {totalPages} · {total} total
      </Text>
      <CtaButton
        variant="outlineDark"
        className="px-3 py-1.5 text-[13px]"
        disabled={busy || page >= totalPages}
        onClick={() => onPage(page + 1)}
      >
        Next
      </CtaButton>
    </div>
  );
};
