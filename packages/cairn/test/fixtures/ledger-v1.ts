/**
 * Fixture ledger berskema versi 1 (sebelum MC1) berisi data, ditulis sebagai SQL mentah seperti data
 * produksi: task review/blocked/kontrak/merged, approval, pending, antrean, event. Dipakai tes
 * migrasi MC1 dan MC2.
 */
export const FIXTURE_V1 = `
INSERT INTO seq (prefix, n) VALUES ('PRJ', 1), ('T', 4), ('APR', 6), ('PND', 1), ('Q', 1);
INSERT INTO project (id, nama, tujuan, repo, dibuat)
  VALUES ('PRJ-1', 'Lama', 'Data sebelum MC1', 'a/lama', '2026-11-01T00:00:00.000Z');
INSERT INTO task (id, project, judul, repo, status, resume_status, alasan_blocked, dibuat, diperbarui) VALUES
  ('T-1', 'PRJ-1', 'Sudah review', 'a/lama', 'review', NULL, '[]', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z'),
  ('T-2', 'PRJ-1', 'Blocked kontrak', 'a/lama', 'blocked', 'kontrak', '["APR-4 (kontrak) menunggu keputusan"]', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z'),
  ('T-3', 'PRJ-1', 'Kontrak siap build', 'a/lama', 'kontrak', NULL, '[]', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z'),
  ('T-4', 'PRJ-1', 'Merged', 'a/lama', 'merged', NULL, '[]', '2026-11-01T00:00:00.000Z', '2026-11-03T00:00:00.000Z');
INSERT INTO approval (id, project, task, jenis, kartu, status, keputusan, catatan, dibuat, diputuskan, diputuskan_oleh) VALUES
  ('APR-1', 'PRJ-1', 'T-1', 'spec', '"spec T-1"', 'decided', 'setuju', NULL, '2026-11-01T01:00:00.000Z', '2026-11-01T02:00:00.000Z', 'owner:x'),
  ('APR-2', 'PRJ-1', 'T-1', 'kontrak', '{"keputusan":"kontrak T-1"}', 'decided', 'setuju', NULL, '2026-11-01T01:00:00.000Z', '2026-11-01T02:00:00.000Z', 'owner:x'),
  ('APR-3', 'PRJ-1', 'T-2', 'spec', '"s"', 'decided', 'setuju', NULL, '2026-11-01T01:00:00.000Z', '2026-11-01T02:00:00.000Z', 'owner:x'),
  ('APR-4', 'PRJ-1', 'T-2', 'kontrak', '"k"', 'waiting', NULL, NULL, '2026-11-01T01:00:00.000Z', NULL, NULL),
  ('APR-5', 'PRJ-1', 'T-3', 'spec', '"s"', 'decided', 'setuju', NULL, '2026-11-01T01:00:00.000Z', '2026-11-01T02:00:00.000Z', 'owner:x'),
  ('APR-6', 'PRJ-1', 'T-3', 'kontrak', '"k"', 'decided', 'setuju', NULL, '2026-11-01T01:00:00.000Z', '2026-11-01T02:00:00.000Z', 'owner:x');
INSERT INTO pending (id, project, task_asal, judul, alasan, blocking_for, status, dibuat)
  VALUES ('PND-1', 'PRJ-1', 'T-1', 'Sisa', 'nanti', 'rilis', 'open', '2026-11-01T00:00:00.000Z');
INSERT INTO queue (task, project, repo, branch, base, status, urutan, dibuat, diperbarui)
  VALUES ('T-1', 'PRJ-1', 'a/lama', 'f/t1', 'main', 'ready', 1, '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z');
INSERT INTO event (waktu, pelaku, peran, aksi, rujukan) VALUES ('2026-11-01T00:00:00.000Z', 'x', 'agent', 'task.dibuat', 'T-1');
`;
