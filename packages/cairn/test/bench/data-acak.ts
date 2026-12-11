import type { Ledger } from "../../src/service/ledger.js";

/** PRNG deterministik (mulberry32) agar data acak bisa diulang. */
export function acak(benih: number) {
  let s = benih >>> 0;
  const f = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    f,
    int: (n: number) => Math.floor(f() * n),
    pilih: <T>(xs: readonly T[]): T => xs[Math.floor(f() * xs.length)] as T,
  };
}

/**
 * Mengisi ledger langsung lewat SQL: 1 project, `nTask` task, beberapa pending per task, dan
 * `nApproval` approval acak (semua jenis, status waiting/decided/dibatalkan, tunda dengan gerbang
 * task/rilis). ID approval diambil dari seq sehingga sama dengan produksi; urutan sisip diacak
 * sebagian agar urutan rowid ≠ urutan nomor ID (APR-10 sebelum APR-9).
 */
export function isiAcak(l: Ledger, o: { nTask: number; nApproval: number; benih: number }): void {
  const r = acak(o.benih);
  const db = l.core.db;
  const waktu = "2026-12-01T00:00:00.000Z";
  db.transaction(() => {
    db.prepare(
      "INSERT INTO project (id, nama, tujuan, repo, dibuat) VALUES ('PRJ-1', 'B', 't', 'o/r', ?)",
    ).run(waktu);
    const tTask = db.prepare(
      "INSERT INTO task (id, project, judul, repo, status, dibuat, diperbarui) VALUES (?, 'PRJ-1', 'j', 'o/r', 'build', ?, ?)",
    );
    const tPnd = db.prepare(
      "INSERT INTO pending (id, project, task_asal, judul, alasan, blocking_for, status, dibuat) VALUES (?, 'PRJ-1', ?, 'j', 'a', ?, 'open', ?)",
    );
    const task: string[] = [];
    const pnd: { id: string; task: string }[] = [];
    for (let i = 1; i <= o.nTask; i++) {
      const id = `T-${i}`;
      tTask.run(id, waktu, waktu);
      task.push(id);
      for (let j = 0; j < 2; j++) {
        const pid = `PND-${pnd.length + 1}`;
        tPnd.run(pid, id, `task:${id}`, waktu);
        pnd.push({ id: pid, task: id });
      }
    }
    const tApr = db.prepare(
      `INSERT INTO approval (id, project, task, jenis, kartu, status, keputusan, pending, gerbang, dibuat)
       VALUES (?, 'PRJ-1', ?, ?, '"k"', ?, ?, ?, ?, ?)`,
    );
    const baris: unknown[][] = [];
    for (let i = 1; i <= o.nApproval; i++) {
      const id = `APR-${i}`;
      const jenis = r.pilih(["spec", "kontrak", "sensitif", "tunda"] as const);
      const status = r.pilih(["waiting", "waiting", "decided", "dibatalkan"] as const);
      const keputusan = status === "decided" ? r.pilih(["setuju", "tolak"]) : null;
      if (jenis === "tunda") {
        const p = r.pilih(pnd);
        const gerbang = r.pilih(["task", "rilis"] as const);
        baris.push([
          id,
          gerbang === "task" ? p.task : null,
          jenis,
          status,
          keputusan,
          p.id,
          gerbang,
        ]);
      } else {
        baris.push([id, r.pilih(task), jenis, status, keputusan, null, null]);
      }
    }
    // Acak urutan sisip di dalam jendela kecil (rowid tidak selalu searah nomor ID).
    for (let i = baris.length - 1; i > 0; i--) {
      const j = Math.max(0, i - r.int(15));
      [baris[i], baris[j]] = [baris[j] as unknown[], baris[i] as unknown[]];
    }
    for (const b of baris) tApr.run(...b, waktu);
    db.prepare("INSERT INTO seq (prefix, n) VALUES ('APR', ?)").run(o.nApproval);
  })();
}
