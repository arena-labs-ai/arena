-- Rename the difficulty taxonomy in stored JSONB: easy/medium/hard/expert →
-- L1/L2/L3/L4 (capabilities-spec levels). Code on this revision only accepts
-- L-values, so every persisted lab config and score result must be rewritten.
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
