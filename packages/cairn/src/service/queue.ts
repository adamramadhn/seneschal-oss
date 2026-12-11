import { gerbang, konflik, validasi } from "../domain/errors.js";
import { type Konteks, wajibIzin } from "../domain/peran.js";
import { parse, skemaEnqueue, skemaRequeue, skemaTransisiQueue } from "../domain/skema.js";
import type { QueueItem, StatusAlur, StatusQueue } from "../domain/types.js";
import { hitungUlangAntrean } from "../rules/antrean.js";
import { urutTopologis } from "../rules/graf.js";
import { galatTaskDibatalkan } from "../rules/status-task.js";
import type { Ledger } from "./ledger.js";

type QueueRow = Omit<QueueItem, "depends_on">;
/** Field pr/head_sha/merge_sha dari transisi, untuk payload event (MC2). */
type Jejak = Record<string, unknown>;

/**
 * Antrean merge (aturan 4.4 dan 13.3).
 * - ready hanya jika semua depends_on sudah merged; dihitung otomatis.
 * - ci hanya untuk item ready terdepan di repo-nya, oleh pemegang kunci repo (peran system).
 * - merged/halted melepas kunci; halted menular ke semua turunan.
 * - requeue hanya oleh owner, pada akar halted.
 */
export class Queue {
  constructor(private readonly l: Ledger) {}

  enqueue(ctx: Konteks, input: unknown): QueueItem {
    wajibIzin(ctx, "tulis");
    const v = parse(skemaEnqueue, input);
    // Butir 3 review MC2: pr/head_sha hanya dari system (daemon). Agent/owner yang mengirimnya
    // ditolak 403 (fail-closed), agar pemegang token agent tidak bisa mengunci PR palsu ke task.
    if (v.pr !== undefined || v.head_sha !== undefined) wajibIzin(ctx, "antreanSistem");
    return this.l.core.tx(() => {
      const t = this.l.tasks.row(v.task);
      if (t.status === "dibatalkan") throw galatTaskDibatalkan(v.task, "tidak bisa masuk antrean");
      const ada = this.rowOpsional(v.task);
      if (ada) {
        if (ada.status === "halted") {
          throw konflik(`task ${v.task} halted di antrean; minta owner melakukan requeue`);
        }
        const depsSama = v.depends_on.every((d) => this.l.tasks.deps(v.task).includes(d));
        // pr/head_sha yang dikirim wajib sama dengan yang tersimpan; perubahan head lewat
        // transisi antrean (R5), bukan enqueue ulang. Tidak dikirim = tidak diperiksa (klien lama).
        // Item lama yang kolomnya masih NULL diisi (aditif, hanya system; butir 4 review MC2).
        const cocok = (kirim: unknown, simpan: unknown) =>
          kirim === undefined || simpan === null || kirim === simpan;
        if (
          ada.branch === v.branch &&
          ada.base === v.base &&
          depsSama &&
          cocok(v.pr, ada.pr) &&
          cocok(v.head_sha, ada.head_sha)
        ) {
          this.isiJejakKosong(ctx, ada, v.pr, v.head_sha);
          return this.get(v.task);
        }
        throw konflik(`task ${v.task} sudah ada di antrean dengan parameter berbeda`, {
          pr: ada.pr,
          head_sha: ada.head_sha,
        });
      }
      if (t.status !== "review") {
        throw gerbang(
          `task ${v.task} harus berstatus review untuk masuk antrean (sekarang ${t.status})`,
          {
            status: t.status,
            alasan_blocked: JSON.parse(t.alasan_blocked),
          },
        );
      }
      this.l.tasks.tambahDeps(ctx, v.task, v.depends_on);
      const waktu = this.l.core.waktu();
      this.l.core.db
        .prepare(
          `INSERT INTO queue (task, project, repo, branch, base, status, urutan, pr, head_sha, dibuat, diperbarui)
           VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)`,
        )
        .run(
          v.task,
          t.project,
          t.repo,
          v.branch,
          v.base,
          this.l.core.nextNumber("Q"),
          v.pr ?? null,
          v.head_sha ?? null,
          waktu,
          waktu,
        );
      this.l.core.event(ctx, "queue.masuk", v.task, {
        repo: t.repo,
        branch: v.branch,
        base: v.base,
        depends_on: this.l.tasks.deps(v.task),
        pr: v.pr ?? null,
        head_sha: v.head_sha ?? null,
      });
      this.hitungUlang(ctx, t.project);
      return this.get(v.task);
    });
  }

  transisi(ctx: Konteks, task: string, input: unknown): QueueItem {
    wajibIzin(ctx, "antreanSistem");
    const v = parse(skemaTransisiQueue, input);
    return this.l.core.tx(() => {
      const item = this.row(task);
      if (item.status === "merged") throw konflik(`item antrean ${task} sudah merged`);
      if (v.pr !== undefined && item.pr !== null && v.pr !== item.pr) {
        throw konflik(`item ${task} sudah tertaut PR #${item.pr}; 1 task = 1 PR`, { pr: item.pr });
      }
      // Jejak PR/SHA (MC2) masuk payload event status. pr/head_sha ditulis sebelum status;
      // merge_sha ditulis keMerged sesudah status merged (CHECK DB) dan sebelum snapshot digest.
      const jejak = {
        ...(v.pr !== undefined ? { pr: v.pr } : {}),
        ...(v.head_sha !== undefined ? { head_sha: v.head_sha } : {}),
        ...(v.head_sha !== undefined && v.head_sha !== item.head_sha
          ? { head_sha_sebelumnya: item.head_sha }
          : {}),
        ...(v.merge_sha !== undefined ? { merge_sha: v.merge_sha } : {}),
      };
      if (v.pr !== undefined || v.head_sha !== undefined) {
        this.l.core.db
          .prepare(
            "UPDATE queue SET pr = coalesce(?, pr), head_sha = coalesce(?, head_sha) WHERE task = ?",
          )
          .run(v.pr ?? null, v.head_sha ?? null, task);
      }
      if (v.status === "ci") this.keCi(ctx, item, v.token, jejak, v.head_sha);
      else if (v.status === "merged") this.keMerged(ctx, item, v.token, jejak, v.merge_sha);
      else this.keHalted(ctx, item, v.token, v.alasan ?? null, jejak);
      return this.get(task);
    });
  }

  requeue(ctx: Konteks, task: string, input: unknown = {}): QueueItem {
    wajibIzin(ctx, "requeue");
    const { kosongkan } = parse(skemaRequeue, input);
    return this.l.core.tx(() => {
      const item = this.row(task);
      if (item.status !== "halted") throw konflik(`item antrean ${task} tidak halted`);
      if (item.halted_by) {
        throw konflik(`item ${task} halted karena ${item.halted_by}; requeue akarnya`, {
          halted_by: item.halted_by,
        });
      }
      const t = this.l.tasks.row(task);
      if (t.status !== "review") {
        throw gerbang(
          `task ${task} harus berstatus review untuk di-requeue (sekarang ${t.status})`,
        );
      }
      if (kosongkan.length > 0) this.kosongkanJejak(ctx, item, kosongkan);
      this.setStatus(ctx, task, "halted", "waiting", null, null);
      this.hitungUlang(ctx, item.project);
      return this.get(task);
    });
  }

  /**
   * Pemulihan owner saat requeue (butir 3 review MC2): mengosongkan pr/head_sha tanpa bedah DB.
   * Trigger `queue_pr_tetap` menolak UPDATE pr, dan memang tidak dilonggarkan (tanpa migrasi), jadi
   * baris item ditulis ulang (DELETE + INSERT, tanpa FK yang merujuk queue) dalam transaksi ini.
   * Item yang di-requeue selalu `halted`, jadi `merge_sha`-nya NULL.
   */
  private kosongkanJejak(ctx: Konteks, item: QueueRow, kolom: readonly string[]): void {
    const db = this.l.core.db;
    // Kolom diambil dari skema saat ini, jadi kolom yang ditambah migrasi mendatang ikut tersalin
    // (tidak diam-diam kembali ke bawaan). Nama kolom berasal dari PRAGMA, bukan dari klien.
    const semua = (db.prepare("PRAGMA table_info(queue)").all() as { name: string }[]).map(
      (c) => c.name,
    );
    const nilai: Record<string, unknown> = {
      ...item,
      ...Object.fromEntries(kolom.map((k) => [k, null])),
      diperbarui: this.l.core.waktu(),
    };
    db.prepare("DELETE FROM queue WHERE task = ?").run(item.task);
    db.prepare(
      `INSERT INTO queue (${semua.join(", ")}) VALUES (${semua.map(() => "?").join(", ")})`,
    ).run(...semua.map((k) => nilai[k] ?? null));
    this.l.core.event(ctx, "queue.jejak_dikosongkan", item.task, {
      kolom: [...kolom],
      pr_sebelumnya: item.pr,
      head_sha_sebelumnya: item.head_sha,
    });
  }

  /**
   * Mengisi pr/head_sha yang masih NULL pada item lama saat enqueue ulang oleh system. Hanya untuk
   * item `waiting`/`ready`: pada `ci` head hanya boleh berganti lewat transisi pemegang kunci (R5),
   * dan `merged`/`halted` sudah final/menunggu owner, jadi di sana ditolak 409 (fail-closed).
   */
  private isiJejakKosong(ctx: Konteks, item: QueueRow, pr?: number, head?: string): void {
    const isi = {
      ...(pr !== undefined && item.pr === null ? { pr } : {}),
      ...(head !== undefined && item.head_sha === null ? { head_sha: head } : {}),
    };
    if (Object.keys(isi).length === 0) return;
    if (item.status !== "waiting" && item.status !== "ready") {
      throw konflik(
        `item ${item.task} berstatus ${item.status}; pr/head_sha kosong hanya diisi saat waiting/ready`,
        { aturan: "isi_hanya_waiting_ready", status: item.status },
      );
    }
    this.l.core.db
      .prepare(
        "UPDATE queue SET pr = coalesce(pr, ?), head_sha = coalesce(head_sha, ?) WHERE task = ?",
      )
      .run(isi.pr ?? null, isi.head_sha ?? null, item.task);
    this.l.core.event(ctx, "queue.jejak_diisi", item.task, isi);
  }

  /** Dipanggil saat task mundur: item yang belum ci dihentikan (dan menular). Internal. */
  saatTaskMundur(ctx: Konteks, task: string, ke: StatusAlur): void {
    const item = this.rowOpsional(task);
    if (!item) return;
    if (item.status === "ci") throw konflik(`task ${task} sedang ci; tidak bisa mundur`);
    if (item.status === "waiting" || item.status === "ready" || item.halted_by) {
      this.setStatus(ctx, task, item.status, "halted", null, `task mundur ke ${ke}`);
      this.hitungUlang(ctx, item.project);
    }
  }

  /**
   * Dipanggil saat task dibatalkan (dalam transaksi `Tasks.batalkan`). Item `ci` sedang diproses
   * pemegang kunci → 409 (halt-kan dulu lewat antrean). Item waiting/ready, atau halted karena
   * penularan, menjadi halted akar dengan alasan pembatalan; halted akar dan merged dibiarkan.
   * Item halted milik task dibatalkan tak bisa di-requeue (requeue mewajibkan task review).
   */
  saatTaskDibatalkan(ctx: Konteks, task: string, alasan: string): void {
    const item = this.rowOpsional(task);
    if (!item) return;
    if (item.status === "ci") {
      throw konflik(`task ${task} sedang ci di antrean; tidak bisa dibatalkan`, {
        aturan: "antrean_ci",
      });
    }
    if (item.status === "waiting" || item.status === "ready" || item.halted_by) {
      this.setStatus(ctx, task, item.status, "halted", null, `task dibatalkan: ${alasan}`);
      this.hitungUlang(ctx, item.project);
    }
  }

  ada(task: string): boolean {
    return this.rowOpsional(task) !== undefined;
  }

  get(task: string): QueueItem {
    const r = this.row(task);
    return { ...r, depends_on: this.l.tasks.deps(task) };
  }

  /** Daftar antrean dalam urutan topologis (seri diputus menurut urutan masuk). */
  list(filter: { project?: string } = {}): QueueItem[] {
    const rows = (
      filter.project
        ? this.l.core.db.prepare("SELECT * FROM queue WHERE project = ?").all(filter.project)
        : this.l.core.db.prepare("SELECT * FROM queue").all()
    ) as QueueRow[];
    const urutan = new Map(rows.map((r) => [r.task, r.urutan]));
    const perProject = new Map<string, QueueRow[]>();
    for (const r of rows) perProject.set(r.project, [...(perProject.get(r.project) ?? []), r]);
    const hasil: QueueItem[] = [];
    for (const [project, items] of [...perProject].sort(
      (a, b) => Math.min(...a[1].map((i) => i.urutan)) - Math.min(...b[1].map((i) => i.urutan)),
    )) {
      const graf = this.l.tasks.graf(project);
      const urut = urutTopologis(
        items.map((i) => i.task),
        graf,
        (t) => urutan.get(t) ?? 0,
      );
      for (const t of urut) hasil.push(this.get(t));
    }
    return hasil;
  }

  private keCi(
    ctx: Konteks,
    item: QueueRow,
    token: string | undefined,
    jejak: Jejak,
    head?: string,
  ): void {
    if (item.status === "ci") {
      // W2b (R5, update-merge M2b): ci → ci hanya untuk mengganti head, oleh pemegang kunci sah.
      this.l.locks.wajibSah(item.repo, token);
      if (head === undefined) {
        throw validasi(`item ${item.task} sudah ci; ci → ci hanya untuk mengganti head_sha`, {
          aturan: "head_wajib",
        });
      }
      if (head === item.head_sha) {
        throw konflik(`item ${item.task} sudah ci dengan head ${head}`, {
          aturan: "head_sama",
          head_sha: head,
        });
      }
      this.setStatus(ctx, item.task, "ci", "ci", null, null, jejak);
      return;
    }
    if (item.status !== "ready")
      throw konflik(`item ${item.task} berstatus ${item.status}, bukan ready`);
    this.l.locks.wajibSah(item.repo, token);
    const t = this.l.tasks.row(item.task);
    if (t.status !== "review") {
      throw gerbang(`task ${item.task} berstatus ${t.status}, bukan review`, {
        alasan_blocked: JSON.parse(t.alasan_blocked),
      });
    }
    const ci = this.l.core.db
      .prepare("SELECT task FROM queue WHERE repo = ? AND status = 'ci'")
      .get(item.repo) as { task: string } | undefined;
    if (ci) throw konflik(`repo ${item.repo} sedang memproses ${ci.task}`);
    const berikutnya = this.list()
      .filter((i) => i.repo === item.repo && i.status === "ready")
      .sort((a, b) => a.urutan - b.urutan)[0];
    if (berikutnya && berikutnya.task !== item.task) {
      throw konflik(`urutan antrean repo ${item.repo}: berikutnya ${berikutnya.task}`, {
        berikutnya: berikutnya.task,
      });
    }
    this.setStatus(ctx, item.task, item.status, "ci", null, null, jejak);
  }

  private keMerged(
    ctx: Konteks,
    item: QueueRow,
    token: string | undefined,
    jejak: Jejak,
    mergeSha?: string,
  ): void {
    if (item.status !== "ci") throw konflik(`item ${item.task} berstatus ${item.status}, bukan ci`);
    this.l.locks.wajibSah(item.repo, token);
    const t = this.l.tasks.row(item.task);
    if (t.status !== "review") {
      throw gerbang(`task ${item.task} berstatus ${t.status}; tidak boleh merge`, {
        alasan_blocked: JSON.parse(t.alasan_blocked),
      });
    }
    this.setStatus(ctx, item.task, item.status, "merged", null, null, jejak);
    if (mergeSha !== undefined) {
      this.l.core.db
        .prepare("UPDATE queue SET merge_sha = ? WHERE task = ?")
        .run(mergeSha, item.task);
    }
    this.l.tasks.setStatus(ctx, item.task, "merged", {
      dari: "review",
      lewat: "antrean",
      ...jejak,
    });
    this.l.locks.lepas(ctx, item.repo, `merged ${item.task}`);
    this.hitungUlang(ctx, item.project);
    this.l.digest.simpanSnapshot(ctx, item.project, `merge ${item.task}`);
  }

  private keHalted(
    ctx: Konteks,
    item: QueueRow,
    token: string | undefined,
    alasan: string | null,
    jejak: Jejak,
  ): void {
    if (item.status === "halted" && !item.halted_by)
      throw konflik(`item ${item.task} sudah halted`);
    if (item.status === "ci") {
      this.l.locks.wajibSah(item.repo, token);
      this.l.locks.lepas(ctx, item.repo, `halted ${item.task}`);
    }
    this.setStatus(ctx, item.task, item.status, "halted", null, alasan, jejak);
    this.hitungUlang(ctx, item.project);
  }

  private hitungUlang(ctx: Konteks, project: string): void {
    const items = this.l.core.db
      .prepare("SELECT task, status, halted_by, urutan FROM queue WHERE project = ?")
      .all(project) as QueueRow[];
    const perubahan = hitungUlangAntrean(
      items,
      this.l.tasks.graf(project),
      (t) => this.l.tasks.row(t).status === "merged",
    );
    for (const p of perubahan) {
      const alasan = p.halted_by ? `turunan dari ${p.halted_by} yang halted` : null;
      this.setStatus(ctx, p.task, p.dari, p.ke, p.halted_by, alasan);
    }
  }

  private setStatus(
    ctx: Konteks,
    task: string,
    dari: StatusQueue,
    ke: StatusQueue,
    haltedBy: string | null,
    alasan: string | null,
    jejak: Jejak = {},
  ): void {
    this.l.core.db
      .prepare(
        "UPDATE queue SET status = ?, halted_by = ?, alasan = ?, diperbarui = ? WHERE task = ?",
      )
      .run(ke, haltedBy, alasan, this.l.core.waktu(), task);
    this.l.core.event(ctx, "queue.status", task, {
      dari,
      ke,
      halted_by: haltedBy,
      alasan,
      ...jejak,
    });
  }

  private rowOpsional(task: string): QueueRow | undefined {
    return this.l.core.db.prepare("SELECT * FROM queue WHERE task = ?").get(task) as
      | QueueRow
      | undefined;
  }

  private row(task: string): QueueRow {
    return this.l.core.wajibAda(this.rowOpsional(task), "item antrean", task);
  }
}
