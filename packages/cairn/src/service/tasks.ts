import { konflik, validasi } from "../domain/errors.js";
import { type Konteks, wajibIzin } from "../domain/peran.js";
import {
  MAKS_ANAK,
  MAKS_DEPENDS_ON,
  parse,
  skemaBatalTask,
  skemaTaskBaru,
  skemaTransisi,
} from "../domain/skema.js";
import type { AnakSnapshot, StatusAktif, StatusAlur, StatusTask, Task } from "../domain/types.js";
import { type ApprovalRingkas, disetujui, penyebabBlok } from "../rules/blok.js";
import { cariSiklus, type Graf } from "../rules/graf.js";
import {
  approvalBatalSaatMundur,
  arahTransisi,
  cekBatal,
  cekGerbangMasuk,
  galatTaskDibatalkan,
  indeks,
} from "../rules/status-task.js";
import { approvalEfektif, type FaktaWarisan, kurangEfektif } from "../rules/warisan.js";
import type { Ledger } from "./ledger.js";

interface TaskRow {
  id: string;
  project: string;
  judul: string;
  repo: string;
  status: StatusTask;
  resume_status: StatusAktif | null;
  alasan_blocked: string;
  induk: string | null;
  warisan_dicabut: number;
  alasan_dibatalkan: string | null;
  dibuat: string;
  diperbarui: string;
}

/** Urutan task menurut nomor `T-n` (aturan 4: ID, bukan jam dinding). */
const URUT_TASK = "CAST(substr(id, 3) AS INTEGER)";

export class Tasks {
  constructor(private readonly l: Ledger) {}

  create(ctx: Konteks, input: unknown): Task {
    wajibIzin(ctx, "tulis");
    const v = parse(skemaTaskBaru, input);
    return this.l.core.tx(() => {
      const project = this.l.projects.get(v.project);
      const repo = v.repo ?? project.repo;
      if (!repo) throw validasi("repo wajib diisi karena project tidak punya repo bawaan");
      if (v.induk) this.cekInduk(v.induk, v.project);
      const id = this.l.core.nextId("T");
      const t = this.l.core.waktu();
      this.l.core.db
        .prepare(
          "INSERT INTO task (id, project, judul, repo, status, induk, dibuat, diperbarui) VALUES (?, ?, ?, ?, 'spec', ?, ?, ?)",
        )
        .run(id, v.project, v.judul, repo, v.induk ?? null, t, t);
      this.l.core.event(ctx, "task.dibuat", id, {
        project: v.project,
        judul: v.judul,
        repo,
        ...(v.induk ? { induk: v.induk } : {}),
      });
      this.tambahDeps(ctx, id, v.depends_on);
      return this.get(id);
    });
  }

  /** Aturan 1 + L7: induk ada, satu project, dan bukan anak (satu tingkat). */
  private cekInduk(induk: string, project: string): void {
    const i = this.row(induk);
    if (i.status === "dibatalkan") throw galatTaskDibatalkan(induk, "tidak bisa menjadi induk");
    if (i.project !== project) {
      throw validasi(`induk ${induk} berada di project lain (${i.project})`, { induk });
    }
    if (i.induk) {
      throw validasi(`induk ${induk} sendiri anak dari ${i.induk}; induk hanya satu tingkat`, {
        induk,
      });
    }
    // Snapshot approval kontrak memuat semua anak dan dibatasi MAKS_ANAK: induk dengan anak lebih
    // banyak tidak akan pernah bisa mendapat approval kontrak.
    const n = (
      this.l.core.db.prepare("SELECT COUNT(*) AS n FROM task WHERE induk = ?").get(induk) as {
        n: number;
      }
    ).n;
    if (n >= MAKS_ANAK) {
      throw validasi(`induk ${induk} sudah punya ${n} anak (maksimal ${MAKS_ANAK})`, {
        induk,
        maks: MAKS_ANAK,
      });
    }
  }

  /** ID anak sebuah task, urut nomor T-n. */
  anak(id: string): { id: string; judul: string }[] {
    return this.l.core.db
      .prepare(`SELECT id, judul FROM task WHERE induk = ? ORDER BY ${URUT_TASK}`)
      .all(id) as { id: string; judul: string }[];
  }

  row(id: string): TaskRow {
    const row = this.l.core.db.prepare("SELECT * FROM task WHERE id = ?").get(id) as
      | TaskRow
      | undefined;
    return this.l.core.wajibAda(row, "task", id);
  }

  get(id: string): Task {
    return this.keTask(this.row(id));
  }

  list(filter: { project?: string } = {}): Task[] {
    const rows = (
      filter.project
        ? this.l.core.db
            .prepare("SELECT * FROM task WHERE project = ? ORDER BY rowid")
            .all(filter.project)
        : this.l.core.db.prepare("SELECT * FROM task ORDER BY rowid").all()
    ) as TaskRow[];
    return rows.map((r) => this.keTask(r));
  }

  deps(id: string): string[] {
    return (
      this.l.core.db
        .prepare("SELECT depends_on FROM task_dep WHERE task = ? ORDER BY depends_on")
        .all(id) as { depends_on: string }[]
    ).map((r) => r.depends_on);
  }

  /** Graf dependensi task dalam satu project. */
  graf(project: string): Graf {
    const graf: Graf = new Map();
    const rows = this.l.core.db
      .prepare(
        "SELECT t.id, d.depends_on FROM task t LEFT JOIN task_dep d ON d.task = t.id WHERE t.project = ?",
      )
      .all(project) as { id: string; depends_on: string | null }[];
    for (const r of rows) {
      const daftar = (graf.get(r.id) as string[] | undefined) ?? [];
      if (r.depends_on) daftar.push(r.depends_on);
      graf.set(r.id, daftar);
    }
    return graf;
  }

  /** Menambah dependensi (union). Harus satu project, ada, dan tidak membentuk siklus. */
  tambahDeps(ctx: Konteks, id: string, deps: readonly string[]): string[] {
    const task = this.row(id);
    const baru = [...new Set(deps)].filter((d) => !this.deps(id).includes(d));
    if (baru.length === 0) return [];
    if (task.status === "dibatalkan")
      throw galatTaskDibatalkan(id, "dependensi tidak bisa ditambah");
    const total = this.deps(id).length + baru.length;
    if (total > MAKS_DEPENDS_ON) {
      throw validasi(`task ${id} maksimal ${MAKS_DEPENDS_ON} dependensi (total jadi ${total})`, {
        task: id,
        maks: MAKS_DEPENDS_ON,
        total,
      });
    }
    for (const d of baru) {
      const dep = this.row(d);
      if (dep.project !== task.project) {
        throw validasi(`dependensi ${d} berada di project lain (${dep.project})`);
      }
      // Dependensi pada task dibatalkan tak akan pernah merged: antrean tak pernah ready.
      if (dep.status === "dibatalkan")
        throw galatTaskDibatalkan(d, "tidak bisa menjadi dependensi");
    }
    const siklus = cariSiklus(this.graf(task.project), id, baru);
    if (siklus)
      throw validasi(`dependensi ${id} -> ${siklus} membentuk siklus`, { task: id, dep: siklus });
    const ins = this.l.core.db.prepare("INSERT INTO task_dep (task, depends_on) VALUES (?, ?)");
    for (const d of baru) ins.run(id, d);
    this.l.core.event(ctx, "task.dependensi_ditambah", id, { depends_on: baru });
    return baru;
  }

  /** Status alur efektif. Hanya untuk task yang belum dibatalkan (pemanggil memeriksa lebih dulu). */
  efektif(t: TaskRow): StatusAlur {
    if (t.status === "dibatalkan") throw galatTaskDibatalkan(t.id, "tidak punya status alur");
    return t.status === "blocked" ? (t.resume_status as StatusAktif) : t.status;
  }

  /**
   * Transisi status task. Gerbang ditegakkan di sini:
   * maju satu langkah, build butuh approval spec + kontrak setuju, review tidak boleh ditahan
   * pending, merged hanya oleh peran system dan final. Mundur membatalkan approval terkait.
   */
  transisi(ctx: Konteks, id: string, input: unknown): Task {
    wajibIzin(ctx, "tulis");
    const { status: target } = parse(skemaTransisi, input);
    if (target === "merged") wajibIzin(ctx, "taskKeMerged");
    return this.l.core.tx(() => {
      const t = this.row(id);
      if (t.status === "dibatalkan") throw galatTaskDibatalkan(id, "transisi ditolak");
      const efektif = this.efektif(t);
      const arah = arahTransisi(t.status, efektif, target, JSON.parse(t.alasan_blocked));
      if (arah === "tetap") return this.get(id);
      const tujuan = target as StatusAlur;
      if (arah === "maju") {
        cekGerbangMasuk(tujuan, this.faktaGerbang(id));
        if (tujuan === "merged" && this.l.queue.ada(id)) {
          throw konflik(`task ${id} ada di antrean; merge harus lewat antrean`);
        }
      } else {
        this.l.queue.saatTaskMundur(ctx, id, tujuan);
        this.batalkanApproval(ctx, id, approvalBatalSaatMundur(tujuan), `task mundur ke ${tujuan}`);
        if (t.induk && !t.warisan_dicabut && indeks(tujuan) <= indeks("kontrak")) {
          // Aturan 5: anak yang mundur ke spec/desain/kontrak kehilangan warisan permanen.
          this.l.core.db.prepare("UPDATE task SET warisan_dicabut = 1 WHERE id = ?").run(id);
          this.l.core.event(ctx, "task.warisan_dicabut", id, { induk: t.induk, ke: tujuan });
        }
      }
      this.setStatus(ctx, id, tujuan, { dari: efektif, arah });
      if (tujuan === "merged") this.l.digest.simpanSnapshot(ctx, t.project, `merge ${id}`);
      return this.get(id);
    });
  }

  /**
   * Membatalkan task (status akhir `dibatalkan`, alasan wajib). Hanya owner/system. Dalam satu transaksi:
   * - merged, anak aktif, atau dependen aktif → 409 (`cekBatal`); item antrean `ci` → 409.
   * - item antrean waiting/ready (atau halted karena penularan) → halted dengan alasan pembatalan.
   * - approval milik task yang masih `waiting` (semua jenis, termasuk tunda gerbang task) → dibatalkan.
   * - Approval yang sudah diputuskan dan pending tetap apa adanya (jejak); pending yang menahan task ini
   *   tidak lagi menahan gerbang rilis (`PendingSvc.gerbangRilis`).
   * Idempoten: task yang sudah dibatalkan dengan alasan sama → dikembalikan apa adanya; alasan lain → 409.
   */
  batalkan(ctx: Konteks, id: string, input: unknown): Task {
    wajibIzin(ctx, "batalkanTask");
    const { alasan } = parse(skemaBatalTask, input);
    return this.l.core.tx(() => {
      const t = this.row(id);
      if (t.status === "dibatalkan") {
        if (t.alasan_dibatalkan === alasan) return this.get(id);
        throw konflik(`task ${id} sudah dibatalkan dengan alasan lain`, {
          aturan: "task_dibatalkan",
          task: id,
          alasan_dibatalkan: t.alasan_dibatalkan,
        });
      }
      const ids = (sql: string) =>
        (this.l.core.db.prepare(sql).all(id) as { id: string }[]).map((r) => r.id);
      const anakAktif = ids(
        `SELECT id FROM task WHERE induk = ? AND status NOT IN ('merged', 'dibatalkan')
         ORDER BY ${URUT_TASK}`,
      );
      const dependenAktif = ids(
        `SELECT id FROM task WHERE status NOT IN ('merged', 'dibatalkan')
           AND id IN (SELECT task FROM task_dep WHERE depends_on = ?)
         ORDER BY ${URUT_TASK}`,
      );
      cekBatal(id, t.status, anakAktif, dependenAktif);
      const efektif = this.efektif(t);
      this.l.queue.saatTaskDibatalkan(ctx, id, alasan);
      const menunggu = this.l.core.db
        .prepare(
          "SELECT id, jenis FROM approval WHERE task = ? AND status = 'waiting' ORDER BY rowid",
        )
        .all(id) as { id: string; jenis: string }[];
      for (const a of menunggu) {
        this.l.core.db.prepare("UPDATE approval SET status = 'dibatalkan' WHERE id = ?").run(a.id);
        this.l.core.event(ctx, "approval.dibatalkan", a.id, {
          task: id,
          jenis: a.jenis,
          sebab: "task dibatalkan",
        });
      }
      this.l.core.db
        .prepare(
          `UPDATE task SET status = 'dibatalkan', resume_status = NULL, alasan_blocked = '[]',
             alasan_dibatalkan = ?, diperbarui = ? WHERE id = ?`,
        )
        .run(alasan, this.l.core.waktu(), id);
      this.l.core.event(ctx, "task.dibatalkan", id, {
        dari: t.status,
        efektif,
        alasan,
        approval_dibatalkan: menunggu.map((a) => a.id),
      });
      return this.get(id);
    });
  }

  /** Menulis status baru (tanpa gerbang) lalu menghitung ulang blok. Internal. */
  setStatus(
    ctx: Konteks,
    id: string,
    status: StatusAlur,
    data: Record<string, unknown> = {},
  ): void {
    this.l.core.db
      .prepare(
        "UPDATE task SET status = ?, resume_status = NULL, alasan_blocked = '[]', diperbarui = ? WHERE id = ?",
      )
      .run(status, this.l.core.waktu(), id);
    this.l.core.event(ctx, "task.transisi", id, { ...data, ke: status });
    this.rekonsiliasi(ctx, id);
  }

  approvalTask(id: string): ApprovalRingkas[] {
    const rows = this.l.core.db
      .prepare(
        `SELECT a.id, a.jenis, a.status, a.keputusan, a.pending, p.status AS pending_status
         FROM approval a LEFT JOIN pending p ON p.id = a.pending
         WHERE a.task = ? AND (a.jenis <> 'tunda' OR a.gerbang = 'task')`,
      )
      .all(id) as (ApprovalRingkas & { pending_status: string | null })[];
    return rows.map(({ pending_status, ...a }) => ({
      ...a,
      pendingOpen: pending_status === "open",
    }));
  }

  /** Pending open berbentuk blocking_for task:<id> tanpa waiver gerbang task. */
  pendingPenahan(id: string): string[] {
    return (
      this.l.core.db
        .prepare(
          `SELECT p.id FROM pending p
           WHERE p.status = 'open' AND p.blocking_for = ?
             AND NOT EXISTS (SELECT 1 FROM pending_waiver w WHERE w.pending = p.id AND w.gerbang = 'task')
           ORDER BY p.rowid`,
        )
        .all(`task:${id}`) as { id: string }[]
    ).map((r) => r.id);
  }

  /** Fakta warisan anak (null bila task tanpa induk). */
  warisan(t: TaskRow): FaktaWarisan | null {
    if (!t.induk) return null;
    const approvalInduk = this.approvalTask(t.induk).filter(
      (a) => a.jenis === "spec" || a.jenis === "kontrak",
    );
    let anggota = false;
    if (!t.warisan_dicabut) {
      const k = this.l.core.db
        .prepare(
          `SELECT anak FROM approval WHERE task = ? AND jenis = 'kontrak' AND status <> 'dibatalkan'
           ORDER BY CAST(substr(id, 5) AS INTEGER) DESC LIMIT 1`,
        )
        .get(t.induk) as { anak: string | null } | undefined;
      const snapshot = k?.anak ? (JSON.parse(k.anak) as AnakSnapshot[]) : [];
      anggota = snapshot.some((a) => a.task === t.id);
    }
    return { induk: t.induk, anggota, approvalInduk };
  }

  /** Approval efektif (sendiri + warisan, §5.5 aturan 3 dan 7). */
  approvalEfektif(t: TaskRow): { approvals: ApprovalRingkas[]; w: FaktaWarisan | null } {
    const w = this.warisan(t);
    return { approvals: approvalEfektif(this.approvalTask(t.id), w), w };
  }

  faktaGerbang(id: string) {
    const { approvals } = this.approvalEfektif(this.row(id));
    return {
      setuju: { spec: disetujui(approvals, "spec"), kontrak: disetujui(approvals, "kontrak") },
      pendingPenahan: this.pendingPenahan(id),
    };
  }

  /**
   * Menghitung ulang status blocked dari penyebabnya. Dipanggil setelah setiap perubahan
   * approval, pending, waiver, atau status. Task merged tidak pernah diblok. Rekonsiliasi
   * menurun (§5.5 aturan 8): semua anak task ini ikut dihitung ulang, karena approval atau status
   * induk menentukan warisan mereka.
   */
  rekonsiliasi(ctx: Konteks, id: string): void {
    this.rekonsiliasiSatu(ctx, id);
    for (const a of this.anak(id)) this.rekonsiliasiSatu(ctx, a.id);
  }

  private rekonsiliasiSatu(ctx: Konteks, id: string): void {
    const t = this.row(id);
    if (t.status === "merged" || t.status === "dibatalkan") return;
    const efektif = this.efektif(t);
    const { approvals, w } = this.approvalEfektif(t);
    const alasan = [
      ...penyebabBlok(efektif, approvals, this.pendingPenahan(id)),
      ...kurangEfektif(efektif, approvals, w),
    ];
    const lama = JSON.parse(t.alasan_blocked) as string[];
    const waktu = this.l.core.waktu();
    if (alasan.length > 0) {
      if (t.status !== "blocked") {
        this.l.core.db
          .prepare(
            "UPDATE task SET status = 'blocked', resume_status = ?, alasan_blocked = ?, diperbarui = ? WHERE id = ?",
          )
          .run(efektif, JSON.stringify(alasan), waktu, id);
        this.l.core.event(ctx, "task.blocked", id, { resume_status: efektif, alasan });
      } else if (JSON.stringify(lama) !== JSON.stringify(alasan)) {
        this.l.core.db
          .prepare("UPDATE task SET alasan_blocked = ?, diperbarui = ? WHERE id = ?")
          .run(JSON.stringify(alasan), waktu, id);
        this.l.core.event(ctx, "task.alasan_blocked", id, { alasan });
      }
    } else if (t.status === "blocked") {
      this.l.core.db
        .prepare(
          "UPDATE task SET status = resume_status, resume_status = NULL, alasan_blocked = '[]', diperbarui = ? WHERE id = ?",
        )
        .run(waktu, id);
      this.l.core.event(ctx, "task.dibuka", id, { status: efektif });
    }
  }

  private batalkanApproval(
    ctx: Konteks,
    id: string,
    jenis: readonly string[],
    sebab: string,
  ): void {
    for (const j of jenis) {
      const rows = this.l.core.db
        .prepare("SELECT id FROM approval WHERE task = ? AND jenis = ? AND status <> 'dibatalkan'")
        .all(id, j) as { id: string }[];
      for (const r of rows) {
        this.l.core.db.prepare("UPDATE approval SET status = 'dibatalkan' WHERE id = ?").run(r.id);
        this.l.core.event(ctx, "approval.dibatalkan", r.id, { task: id, jenis: j, sebab });
      }
    }
  }

  private keTask(r: TaskRow): Task {
    return {
      ...r,
      alasan_blocked: JSON.parse(r.alasan_blocked) as string[],
      depends_on: this.deps(r.id),
      warisan_dicabut: r.warisan_dicabut === 1,
    };
  }
}
