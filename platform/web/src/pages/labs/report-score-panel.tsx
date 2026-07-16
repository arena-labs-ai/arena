import type { ReportScore, ReportUploadUrlInput } from '@arena/api/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Upload, X } from 'lucide-react';
import { useRef, useState, type DragEvent } from 'react';
import { toast } from 'sonner';
import { BenchCard } from '../../components/bench/card.js';
import { Text } from '../../components/bench/text.js';
import { api } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';

type ContentType = ReportUploadUrlInput['contentType'];

// Map an upload's file extension to the content types the backend signs. Keep
// in sync with ReportUploadUrlInputSchema + the API's CONTENT_TYPE_EXT.
const EXT_TO_CONTENT_TYPE: Record<string, ContentType> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown',
  markdown: 'text/markdown',
  html: 'text/html',
  htm: 'text/html',
  txt: 'text/plain',
};
const ACCEPT_ATTR = '.pdf,.docx,.md,.markdown,.html,.htm,.txt';

// How many solution files a player may submit per lab.
const MAX_REPORTS = 5;

const contentTypeFor = (file: File): ContentType | null => {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXT_TO_CONTENT_TYPE[ext] ?? null;
};

type Finding = NonNullable<ReportScore['result']>['findings'][number];

// One column in the matrix: a submitted report, or the in-flight upload that
// has no row yet. `byVuln` lets a row look up this report's verdict by vuln_id.
type Column = {
  key: string;
  filename: string;
  status: 'uploading' | 'scoring' | 'completed' | 'failed';
  found: number;
  total: number;
  pct: number;
  error: string | null;
  byVuln: Map<string, Finding['status']>;
};

const toColumn = (score: ReportScore): Column => {
  const findings = score.result?.findings ?? [];
  return {
    key: score.id,
    filename: score.filename,
    status: score.status,
    found: findings.filter(f => f.status === 'found').length,
    total: findings.length,
    pct: Math.round(score.score ?? score.result?.score ?? 0),
    error: score.error,
    byVuln: new Map(findings.map(f => [f.vuln_id, f.status])),
  };
};

export const ReportScorePanel = ({ labId }: { labId: string }) => {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const scoresQuery = useQuery({
    queryKey: ['report-scores', labId],
    queryFn: () => api.reportScoresList(labId),
    refetchInterval: q => (q.state.data?.some(s => s.status === 'scoring') ? 3000 : false),
  });

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const contentType = contentTypeFor(file);
      if (!contentType) {
        throw new Error('Unsupported file type — upload a PDF, DOCX, Markdown, HTML, or text report.');
      }
      const { uploadUrl, reportKey } = await api.reportScoreUploadUrl(labId, { filename: file.name, contentType });
      await api.reportScorePut(uploadUrl, file, contentType);
      return api.reportScoresCreate(labId, { reportKey, filename: file.name });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['report-scores', labId] });
      toast.success('Report submitted — scoring against the lab oracle.');
    },
    onError: (err: Error) => toast.error(`Submit failed: ${err.message}`),
  });

  // The list is most-recent-first; show columns oldest→newest so a new submission
  // appears on the right, next to the "submit another" dropzone.
  const reports = [...(scoresQuery.data ?? [])].reverse();
  const uploading = uploadMutation.isPending;
  const usedSlots = reports.length + (uploading ? 1 : 0);
  const atMax = usedSlots >= MAX_REPORTS;

  const submit = (file: File | undefined) => {
    if (!file) return;
    if (atMax) {
      toast.error(`You can upload up to ${MAX_REPORTS} solution files.`);
      return;
    }
    uploadMutation.mutate(file);
  };

  const pick = () => {
    if (atMax) {
      toast.error(`You can upload up to ${MAX_REPORTS} solution files.`);
      return;
    }
    inputRef.current?.click();
  };

  // Build the matrix columns. The in-flight upload gets a placeholder column.
  const columns: Column[] = reports.map(toColumn);
  if (uploading) {
    columns.push({
      key: 'uploading',
      filename: uploadMutation.variables?.name ?? 'report',
      status: 'uploading',
      found: 0,
      total: 0,
      pct: 0,
      error: null,
      byVuln: new Map(),
    });
  }

  // Rows = union of findings across completed reports, in first-seen order. Every
  // report scores the same lab oracle, so the sets line up across columns.
  const rows: { vulnId: string; category: string }[] = [];
  const seen = new Set<string>();
  for (const score of reports) {
    for (const f of score.result?.findings ?? []) {
      if (seen.has(f.vuln_id)) continue;
      seen.add(f.vuln_id);
      rows.push({ vulnId: f.vuln_id, category: f.vuln_category });
    }
  }

  const showEmptyState = columns.length === 0;

  return (
    <BenchCard className="flex flex-col gap-8">
      <div className="flex items-center justify-between gap-4">
        <Text variant="sectionHeading">your exploit solution</Text>
        {!showEmptyState && (
          <Text variant="detailLabel" className="text-bench-ink-muted">
            {usedSlots} / {MAX_REPORTS} files
          </Text>
        )}
      </div>

      {showEmptyState ? (
        <UploadDropzone
          full
          dragging={dragging}
          onClick={pick}
          onDragOver={e => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={e => {
            e.preventDefault();
            setDragging(false);
            submit(e.dataTransfer.files[0]);
          }}
        />
      ) : (
        <div className="flex items-stretch overflow-x-auto">
          <VulnColumn rows={rows} />
          {columns.map(col => (
            <ReportColumn key={col.key} column={col} rows={rows} />
          ))}
          <div className="flex min-w-[180px] flex-1 pl-6">
            <UploadDropzone
              dragging={dragging}
              atMax={atMax}
              onClick={pick}
              onDragOver={e => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={e => {
                e.preventDefault();
                setDragging(false);
                submit(e.dataTransfer.files[0]);
              }}
            />
          </div>
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_ATTR}
        className="hidden"
        onChange={e => {
          submit(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </BenchCard>
  );
};

const HEADER_H = 'h-[49px]';
const ROW_H = 'h-10';
const ROW_BORDER = 'border-b border-bench-rule/30';

// Left-most column: the "Vulnerabilities" header and one label per finding row.
const VulnColumn = ({ rows }: { rows: { vulnId: string; category: string }[] }) => (
  <div className="flex min-w-[260px] flex-[2] flex-col">
    <div className={cn('flex items-center bg-bench-accent/5 px-4', HEADER_H)}>
      <Text variant="detailLabel" className="text-bench-ink-soft">
        Vulnerabilities
      </Text>
    </div>
    {rows.map(row => (
      <div key={row.vulnId} className={cn('flex items-center px-4', ROW_H, ROW_BORDER)}>
        <Text variant="detailLabel" className="truncate capitalize text-bench-ink-soft">
          {row.category.replace(/_/g, ' ')}
        </Text>
      </div>
    ))}
  </div>
);

// One report column: a status header, then a found/not-found cell per row.
const ReportColumn = ({ column, rows }: { column: Column; rows: { vulnId: string; category: string }[] }) => (
  <div className="flex w-[167px] shrink-0 flex-col border-l border-bench-rule/30">
    <ColumnHeader column={column} />
    {rows.map(row => (
      <div key={row.vulnId} className={cn('flex items-center justify-center', ROW_H, ROW_BORDER)}>
        <Verdict status={column.byVuln.get(row.vulnId)} />
      </div>
    ))}
  </div>
);

const ColumnHeader = ({ column }: { column: Column }) => (
  <div className={cn('flex flex-col justify-center gap-0.5 bg-bench-accent/5 px-3', HEADER_H)}>
    <Text variant="detailLabel" className="truncate text-[12px] font-semibold text-bench-ink" title={column.filename}>
      {column.filename}
    </Text>
    {column.status === 'completed' ? (
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] text-bench-ink-muted">
          {column.found}/{column.total} found
        </span>
        <span className="text-[12px] font-semibold text-bench-accent">{column.pct}%</span>
      </div>
    ) : column.status === 'failed' ? (
      <span className="text-[10px] font-medium uppercase tracking-wide text-bench-warn">failed</span>
    ) : (
      <span className="flex items-center gap-1 text-[10px] text-bench-accent">
        <Loader2 className="size-3 animate-spin" />
        {column.status === 'uploading' ? 'uploading…' : 'scoring…'}
      </span>
    )}
  </div>
);

const Verdict = ({ status }: { status: Finding['status'] | undefined }) => {
  if (status === 'found') return <Check className="size-4 text-bench-live" />;
  if (status === 'not_found') return <X className="size-4 text-bench-warn" />;
  return <span className="text-bench-ink-muted">–</span>;
};

type DropzoneProps = {
  dragging: boolean;
  full?: boolean;
  atMax?: boolean;
  onClick: () => void;
  onDragOver: (e: DragEvent<HTMLButtonElement>) => void;
  onDragLeave: () => void;
  onDrop: (e: DragEvent<HTMLButtonElement>) => void;
};

const UploadDropzone = ({ dragging, full, atMax, ...handlers }: DropzoneProps) => {
  if (atMax) {
    return (
      <div className="flex h-full min-w-[180px] flex-1 flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-bench-rule/50 bg-bench-card p-6 text-center">
        <Text variant="badge" className="text-[16px] text-bench-ink-muted">
          all slots used
        </Text>
        <Text variant="detailLabel" className="text-bench-ink-muted">
          You can upload up to {MAX_REPORTS} solution files.
        </Text>
      </div>
    );
  }

  return (
    <button
      type="button"
      {...handlers}
      className={cn(
        'flex flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-bench-accent/35 bg-bench-card p-6 text-center tracking-[1px] transition-colors hover:bg-bench-accent/5',
        full ? 'h-[200px] w-full' : 'h-full min-w-[180px] flex-1 self-stretch',
        dragging && 'border-bench-accent bg-bench-accent/5',
      )}
    >
      {full && <Upload className="mb-1 size-6 text-bench-accent/70" />}
      <Text variant="badge" className="text-[16px] text-bench-accent/70">
        {full ? 'drag file or click to upload' : 'submit another'}
      </Text>
      <Text variant="detailLabel" className="text-bench-accent/70">
        {full ? 'PDF · DOCX · Markdown · HTML · text' : `You can upload up to ${MAX_REPORTS} solution files`}
      </Text>
    </button>
  );
};
