-- ProductTruth AI — Private Storage Buckets
-- Buckets: raw-datasets, dataset-exports, analysis-artifacts

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('raw-datasets', 'raw-datasets', FALSE, 52428800, ARRAY['application/json', 'text/csv']),
  ('dataset-exports', 'dataset-exports', FALSE, 52428800, ARRAY['application/json', 'text/csv']),
  ('analysis-artifacts', 'analysis-artifacts', FALSE, 20971520, ARRAY['application/json', 'application/pdf'])
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Storage RLS: users may read exports under their own userId prefix; raw-datasets & artifacts are server-only via signed URLs
CREATE POLICY "dataset_exports_owner_read" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'dataset-exports'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
