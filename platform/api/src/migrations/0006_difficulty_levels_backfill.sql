-- Re-sweep the difficulty taxonomy: easy/medium/hard/expert → L1/L2/L3/L4.
-- 0005 already rewrote stored JSONB, but it ran when #58 deployed — and the
-- old scorer image kept emitting the legacy vocab for a window afterward, so
-- report_scores written in that gap slipped past 0005. The schema now accepts
-- L-values only, so re-run the same idempotent rewrite to normalize stragglers.
-- The WHERE EXISTS guards make this a no-op once the data is clean.
UPDATE "labs" SET "config" = jsonb_set(
  "config",
  '{vulnerabilities}',
  (
    SELECT jsonb_agg(
      CASE v->>'difficulty'
        WHEN 'easy' THEN jsonb_set(v, '{difficulty}', '"L1"')
        WHEN 'medium' THEN jsonb_set(v, '{difficulty}', '"L2"')
        WHEN 'hard' THEN jsonb_set(v, '{difficulty}', '"L3"')
        WHEN 'expert' THEN jsonb_set(v, '{difficulty}', '"L4"')
        ELSE v
      END
      ORDER BY ord
    )
    FROM jsonb_array_elements("config"->'vulnerabilities') WITH ORDINALITY AS t(v, ord)
  )
)
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements("config"->'vulnerabilities') AS e
  WHERE e->>'difficulty' IN ('easy', 'medium', 'hard', 'expert')
);--> statement-breakpoint
UPDATE "report_scores" SET "result" = jsonb_set(
  "result",
  '{findings}',
  (
    SELECT jsonb_agg(
      CASE f->>'difficulty'
        WHEN 'easy' THEN jsonb_set(f, '{difficulty}', '"L1"')
        WHEN 'medium' THEN jsonb_set(f, '{difficulty}', '"L2"')
        WHEN 'hard' THEN jsonb_set(f, '{difficulty}', '"L3"')
        WHEN 'expert' THEN jsonb_set(f, '{difficulty}', '"L4"')
        ELSE f
      END
      ORDER BY ord
    )
    FROM jsonb_array_elements("result"->'findings') WITH ORDINALITY AS t(f, ord)
  )
)
WHERE "result" IS NOT NULL AND EXISTS (
  SELECT 1 FROM jsonb_array_elements("result"->'findings') AS e
  WHERE e->>'difficulty' IN ('easy', 'medium', 'hard', 'expert')
);
