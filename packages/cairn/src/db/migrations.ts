export interface Migration {
  version: number;
  name: string;
  sql: string;
  /**
   * Migrasi membangun ulang tabel yang dirujuk FOREIGN KEY (pola resmi SQLite "making other kinds of
   * table schema changes"): `foreign_keys` dimatikan di luar transaksi, `foreign_key_check` wajib
   * kosong sebelum commit, lalu dinyalakan lagi. Lihat `migrate`.
   */
  bangunUlang?: true;
}

/**
 * Migrasi berurutan. Jangan ubah migrasi yang sudah dirilis; tambahkan versi baru.
 * Versi aktif disimpan di PRAGMA user_version.
 */
export const migrations: Migration[] = [
  {
    version: 1,
    name: "skema awal ledger",
    sql: `
CREATE TABLE seq (
  prefix TEXT PRIMARY KEY,
  n      INTEGER NOT NULL
);

CREATE TABLE project (
  id                TEXT PRIMARY KEY,
  nama              TEXT NOT NULL,
  tujuan            TEXT NOT NULL,
  repo              TEXT,
  digest            TEXT NOT NULL DEFAULT '',
  digest_diperbarui TEXT,
  dibuat            TEXT NOT NULL
);

CREATE TABLE task (
  id             TEXT PRIMARY KEY,
  project        TEXT NOT NULL REFERENCES project(id),
  judul          TEXT NOT NULL,
  repo           TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('spec','desain','kontrak','build','review','merged','blocked')),
  resume_status  TEXT CHECK (resume_status IN ('spec','desain','kontrak','build','review')),
  alasan_blocked TEXT NOT NULL DEFAULT '[]',
  dibuat         TEXT NOT NULL,
  diperbarui     TEXT NOT NULL,
  CHECK ((status = 'blocked') = (resume_status IS NOT NULL))
);
CREATE INDEX task_project ON task(project);

CREATE TABLE task_dep (
  task       TEXT NOT NULL REFERENCES task(id),
  depends_on TEXT NOT NULL REFERENCES task(id),
  PRIMARY KEY (task, depends_on),
  CHECK (task <> depends_on)
);
CREATE INDEX task_dep_rev ON task_dep(depends_on);

CREATE TABLE pending (
  id            TEXT PRIMARY KEY,
  project       TEXT NOT NULL REFERENCES project(id),
  task_asal     TEXT NOT NULL REFERENCES task(id),
  judul         TEXT NOT NULL,
  alasan        TEXT NOT NULL,
  blocking_for  TEXT NOT NULL CHECK (blocking_for IN ('rilis','none') OR blocking_for LIKE 'task:%'),
  status        TEXT NOT NULL CHECK (status IN ('open','resolved')),
  resolved_oleh TEXT,
  dibuat        TEXT NOT NULL,
  resolved_pada TEXT,
  CHECK ((status = 'resolved') = (resolved_oleh IS NOT NULL))
);
CREATE INDEX pending_project ON pending(project, status);

CREATE TABLE approval (
  id              TEXT PRIMARY KEY,
  project         TEXT NOT NULL REFERENCES project(id),
  task            TEXT REFERENCES task(id),
  jenis           TEXT NOT NULL CHECK (jenis IN ('spec','kontrak','sensitif','tunda')),
  kartu           TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('waiting','decided','dibatalkan')),
  keputusan       TEXT CHECK (keputusan IN ('setuju','tolak')),
  catatan         TEXT,
  pending         TEXT REFERENCES pending(id),
  gerbang         TEXT CHECK (gerbang IN ('task','rilis')),
  dibuat          TEXT NOT NULL,
  diputuskan      TEXT,
  diputuskan_oleh TEXT,
  CHECK (status <> 'decided' OR keputusan IS NOT NULL),
  CHECK (status <> 'waiting' OR keputusan IS NULL),
  CHECK ((jenis = 'tunda') = (pending IS NOT NULL AND gerbang IS NOT NULL)),
  CHECK (jenis = 'tunda' OR task IS NOT NULL)
);
CREATE INDEX approval_status ON approval(status);
CREATE INDEX approval_task ON approval(task);

CREATE TABLE pending_waiver (
  pending  TEXT NOT NULL REFERENCES pending(id),
  gerbang  TEXT NOT NULL CHECK (gerbang IN ('task','rilis')),
  approval TEXT NOT NULL REFERENCES approval(id),
  waktu    TEXT NOT NULL,
  PRIMARY KEY (pending, gerbang)
);

CREATE TABLE queue (
  task       TEXT PRIMARY KEY REFERENCES task(id),
  project    TEXT NOT NULL REFERENCES project(id),
  repo       TEXT NOT NULL,
  branch     TEXT NOT NULL,
  base       TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('waiting','ready','ci','merged','halted')),
  halted_by  TEXT REFERENCES task(id),
  alasan     TEXT,
  urutan     INTEGER NOT NULL UNIQUE,
  dibuat     TEXT NOT NULL,
  diperbarui TEXT NOT NULL
);
CREATE INDEX queue_repo ON queue(repo, status);

CREATE TABLE repo_lock (
  repo     TEXT PRIMARY KEY,
  token    TEXT NOT NULL,
  holder   TEXT NOT NULL,
  acquired TEXT NOT NULL,
  expires  TEXT NOT NULL
);

CREATE TABLE event (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  waktu   TEXT NOT NULL,
  pelaku  TEXT NOT NULL,
  peran   TEXT NOT NULL,
  aksi    TEXT NOT NULL,
  rujukan TEXT NOT NULL,
  data    TEXT NOT NULL DEFAULT '{}'
);
CREATE TRIGGER event_tanpa_update BEFORE UPDATE ON event
BEGIN SELECT RAISE(ABORT, 'event bersifat append-only'); END;
CREATE TRIGGER event_tanpa_delete BEFORE DELETE ON event
BEGIN SELECT RAISE(ABORT, 'event bersifat append-only'); END;

CREATE TABLE idempotency (
  peran  TEXT NOT NULL,
  kunci  TEXT NOT NULL,
  hash   TEXT NOT NULL,
  status INTEGER NOT NULL,
  body   TEXT NOT NULL,
  dibuat TEXT NOT NULL,
  PRIMARY KEY (peran, kunci)
);
`,
  },
  {
    version: 2,
    name: "pewarisan approval: task.induk, task.warisan_dicabut, approval.anak (MC1)",
    // Aditif: kolom nullable/berbawaan, sehingga baris lama tetap valid dan task tanpa induk
    // berperilaku sama. Trigger menegakkan immutabilitas di DB (lapis kedua di bawah service).
    sql: `
ALTER TABLE task ADD COLUMN induk TEXT REFERENCES task(id);
ALTER TABLE task ADD COLUMN warisan_dicabut INTEGER NOT NULL DEFAULT 0 CHECK (warisan_dicabut IN (0, 1));
CREATE INDEX task_induk ON task(induk);
ALTER TABLE approval ADD COLUMN anak TEXT
  CHECK (anak IS NULL OR (jenis = 'kontrak' AND json_valid(anak) AND json_type(anak) = 'array'));

CREATE TRIGGER task_induk_tetap BEFORE UPDATE OF induk ON task
WHEN OLD.induk IS NOT NEW.induk
BEGIN SELECT RAISE(ABORT, 'task.induk tidak bisa diubah'); END;
CREATE TRIGGER task_warisan_dicabut_permanen BEFORE UPDATE OF warisan_dicabut ON task
WHEN OLD.warisan_dicabut = 1 AND NEW.warisan_dicabut <> 1
BEGIN SELECT RAISE(ABORT, 'task.warisan_dicabut permanen'); END;
CREATE TRIGGER approval_anak_tetap BEFORE UPDATE OF anak ON approval
WHEN OLD.anak IS NOT NEW.anak
BEGIN SELECT RAISE(ABORT, 'approval.anak (snapshot) tidak bisa diubah'); END;
`,
  },
  {
    version: 3,
    name: "approval.dibuat_peran, queue.pr/head_sha/merge_sha (MC2)",
    // Aditif: semua kolom nullable; baris lama = NULL ("tak diketahui"). SHA disimpan 40 heks
    // huruf kecil. merge_sha hanya boleh ada pada item merged; dibuat_peran, pr, dan merge_sha
    // tidak bisa diubah setelah terisi (head_sha boleh berganti lewat transisi, R5).
    sql: `
ALTER TABLE approval ADD COLUMN dibuat_peran TEXT
  CHECK (dibuat_peran IS NULL OR dibuat_peran IN ('owner', 'system', 'agent'));
ALTER TABLE queue ADD COLUMN pr INTEGER CHECK (pr IS NULL OR (typeof(pr) = 'integer' AND pr > 0));
ALTER TABLE queue ADD COLUMN head_sha TEXT
  CHECK (head_sha IS NULL OR (length(head_sha) = 40 AND head_sha NOT GLOB '*[^0-9a-f]*'));
ALTER TABLE queue ADD COLUMN merge_sha TEXT
  CHECK (merge_sha IS NULL OR (status = 'merged' AND length(merge_sha) = 40 AND merge_sha NOT GLOB '*[^0-9a-f]*'));

CREATE TRIGGER approval_dibuat_peran_tetap BEFORE UPDATE OF dibuat_peran ON approval
WHEN OLD.dibuat_peran IS NOT NEW.dibuat_peran
BEGIN SELECT RAISE(ABORT, 'approval.dibuat_peran tidak bisa diubah'); END;
CREATE TRIGGER queue_pr_tetap BEFORE UPDATE OF pr ON queue
WHEN OLD.pr IS NOT NULL AND OLD.pr IS NOT NEW.pr
BEGIN SELECT RAISE(ABORT, 'queue.pr tidak bisa diubah (1 task = 1 PR)'); END;
CREATE TRIGGER queue_merge_sha_tetap BEFORE UPDATE OF merge_sha ON queue
WHEN OLD.merge_sha IS NOT NULL AND OLD.merge_sha IS NOT NEW.merge_sha
BEGIN SELECT RAISE(ABORT, 'queue.merge_sha tidak bisa diubah'); END;
`,
  },
  {
    version: 4,
    name: "status task akhir 'dibatalkan' + task.alasan_dibatalkan",
    bangunUlang: true,
    // CHECK status task tidak bisa diubah dengan ALTER TABLE di SQLite: tabel task dibangun ulang
    // (rowid, kolom, indeks, dan trigger lama dipertahankan; tabel lain merujuk `task` lewat nama, jadi
    // FK mereka menunjuk tabel baru setelah RENAME). Baris lama: alasan_dibatalkan NULL.
    // Trigger baru menegakkan di DB: dibatalkan = akhir (baris tak bisa diubah lagi), bukan dari merged.
    sql: `
CREATE TABLE task_baru (
  id                TEXT PRIMARY KEY,
  project           TEXT NOT NULL REFERENCES project(id),
  judul             TEXT NOT NULL,
  repo              TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('spec','desain','kontrak','build','review','merged','blocked','dibatalkan')),
  resume_status     TEXT CHECK (resume_status IN ('spec','desain','kontrak','build','review')),
  alasan_blocked    TEXT NOT NULL DEFAULT '[]',
  dibuat            TEXT NOT NULL,
  diperbarui        TEXT NOT NULL,
  induk             TEXT REFERENCES task(id),
  warisan_dicabut   INTEGER NOT NULL DEFAULT 0 CHECK (warisan_dicabut IN (0, 1)),
  alasan_dibatalkan TEXT CHECK (alasan_dibatalkan IS NULL OR length(alasan_dibatalkan) BETWEEN 1 AND 500),
  CHECK ((status = 'blocked') = (resume_status IS NOT NULL)),
  CHECK ((status = 'dibatalkan') = (alasan_dibatalkan IS NOT NULL))
);
INSERT INTO task_baru (rowid, id, project, judul, repo, status, resume_status, alasan_blocked, dibuat,
                       diperbarui, induk, warisan_dicabut)
  SELECT rowid, id, project, judul, repo, status, resume_status, alasan_blocked, dibuat, diperbarui,
         induk, warisan_dicabut
  FROM task ORDER BY rowid;
DROP TABLE task;
ALTER TABLE task_baru RENAME TO task;
CREATE INDEX task_project ON task(project);
CREATE INDEX task_induk ON task(induk);

CREATE TRIGGER task_induk_tetap BEFORE UPDATE OF induk ON task
WHEN OLD.induk IS NOT NEW.induk
BEGIN SELECT RAISE(ABORT, 'task.induk tidak bisa diubah'); END;
CREATE TRIGGER task_warisan_dicabut_permanen BEFORE UPDATE OF warisan_dicabut ON task
WHEN OLD.warisan_dicabut = 1 AND NEW.warisan_dicabut <> 1
BEGIN SELECT RAISE(ABORT, 'task.warisan_dicabut permanen'); END;
CREATE TRIGGER task_dibatalkan_akhir BEFORE UPDATE ON task
WHEN OLD.status = 'dibatalkan'
BEGIN SELECT RAISE(ABORT, 'task dibatalkan adalah status akhir'); END;
CREATE TRIGGER task_merged_tidak_dibatalkan BEFORE UPDATE OF status ON task
WHEN OLD.status = 'merged' AND NEW.status = 'dibatalkan'
BEGIN SELECT RAISE(ABORT, 'task merged tidak bisa dibatalkan'); END;
`,
  },
];
