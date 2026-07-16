import { describe, expect, it } from 'vitest';
import { buildScorePatch } from '../src/poller.js';
import { reportKeyMatchesLab, reportKeyPrefix } from '../src/routes/report-scores.js';
import type { ReportScoreRow } from '../src/schema.js';
import {
  CreateReportScoreInputSchema,
  ReportUploadUrlInputSchema,
  ScoreEnvelopeSchema,
} from '../src/schemas/report-score.js';
import { toReportScoreDto } from '../src/serializers.js';

const LAB_ID = '11111111-1111-1111-1111-111111111111';

describe('reportKey guard', () => {
  it('accepts a key under the lab upload prefix', () => {
    expect(reportKeyMatchesLab(`${reportKeyPrefix(LAB_ID)}abc.pdf`, LAB_ID)).toBe(true);
  });

  it('rejects another lab prefix, solution.md, and `..` keys', () => {
    expect(reportKeyMatchesLab('uploads/22222222-2222-2222-2222-222222222222/x.pdf', LAB_ID)).toBe(false);
    expect(reportKeyMatchesLab('runs/abc/solution.md', LAB_ID)).toBe(false);
    // `..` is just characters in an (opaque) S3 key, not traversal — but we
    // reject it anyway since we only ever mint `uploads/<lab>/<uuid>.<ext>`.
    expect(reportKeyMatchesLab(`uploads/${LAB_ID}/../runs/x/solution.md`, LAB_ID)).toBe(false);
  });
});

describe('ScoreEnvelopeSchema', () => {
  it('parses a success envelope', () => {
    const env = ScoreEnvelopeSchema.parse({
      status: 'success',
      report_score: {
        spec_id: 'devflow',
        findings: [{ vuln_id: 'vuln_xss', vuln_category: 'xss', difficulty: 'L2', status: 'found' }],
        score: 50,
      },
    });
    expect(env.report_score?.score).toBe(50);
  });

  it('rejects a legacy partial/exploited finding shape', () => {
    const env = ScoreEnvelopeSchema.safeParse({
      status: 'success',
      report_score: {
        spec_id: 'devflow',
        findings: [{ vuln_id: 'vuln_xss', vuln_category: 'xss', difficulty: 'L2', status: 'partial' }],
        score: 50,
      },
    });
    expect(env.success).toBe(false);
  });

  it('parses an error envelope', () => {
    const env = ScoreEnvelopeSchema.parse({ status: 'error', error: 'report_parse_failed' });
    expect(env.status).toBe('error');
    expect(env.report_score).toBeUndefined();
  });
});

describe('buildScorePatch', () => {
  it('completes the row and denormalizes score on success', () => {
    const patch = buildScorePatch({
      status: 'success',
      report_score: { spec_id: 'x', findings: [], score: 73.5 },
    });
    expect(patch).toEqual({
      status: 'completed',
      result: { spec_id: 'x', findings: [], score: 73.5 },
      score: 73.5,
      error: null,
    });
  });

  it('fails the row on an error envelope', () => {
    const patch = buildScorePatch({ status: 'error', error: 'boom' });
    expect(patch.status).toBe('failed');
    expect(patch.error).toBe('boom');
    expect(patch.score).toBeNull();
  });

  it('fails the row when success lacks a report_score', () => {
    const patch = buildScorePatch({ status: 'success' });
    expect(patch.status).toBe('failed');
  });
});

describe('input schemas', () => {
  it('upload-url rejects an unsupported content type', () => {
    expect(
      ReportUploadUrlInputSchema.safeParse({ filename: 'r.exe', contentType: 'application/x-msdownload' }).success,
    ).toBe(false);
    expect(ReportUploadUrlInputSchema.safeParse({ filename: 'r.pdf', contentType: 'application/pdf' }).success).toBe(
      true,
    );
  });

  it('create requires a reportKey and a filename', () => {
    expect(CreateReportScoreInputSchema.safeParse({}).success).toBe(false);
    // filename is required — the row is seeded with it as the vendor fallback.
    expect(CreateReportScoreInputSchema.safeParse({ reportKey: 'uploads/x/y.pdf' }).success).toBe(false);
    expect(
      CreateReportScoreInputSchema.safeParse({
        reportKey: 'uploads/x/y.pdf',
        filename: 'report.pdf',
      }).success,
    ).toBe(true);
  });
});

describe('toReportScoreDto', () => {
  it('maps a row to the DTO shape without leaking internal/identity fields', () => {
    const now = new Date();
    const row: ReportScoreRow = {
      id: '33333333-3333-3333-3333-333333333333',
      labId: LAB_ID,
      labInstanceId: null,
      submittedByEmail: 'red@example.com',
      filename: 'report.pdf',
      reportKey: `uploads/${LAB_ID}/r.pdf`,
      scoreRunId: 'score-x-abcd',
      reportScoreKey: 'runs/score-x-abcd/report_score.json',
      status: 'scoring',
      score: null,
      result: null,
      error: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    const dto = toReportScoreDto(row);
    expect(dto.id).toBe(row.id);
    expect(dto.filename).toBe('report.pdf');
    expect(dto.status).toBe('scoring');
    expect(dto.score).toBeNull();
    expect(dto.submittedByEmail).toBe('red@example.com');
    // reportScoreKey is internal; submittedBySub no longer exists — neither leaks.
    expect('reportScoreKey' in dto).toBe(false);
    expect('submittedBySub' in dto).toBe(false);
  });
});
