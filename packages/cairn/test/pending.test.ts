import { describe, expect, test } from "vitest";
import type { CairnError } from "../src/domain/errors.js";
import { AGENT, events, ledgerUji, majukan, OWNER } from "./helpers.js";

function galat(fn: () => unknown): CairnError | null {
  try {
    fn();
  } catch (e) {
    return e as CairnError;
  }
  return null;
}
const kode = (fn: () => unknown) => galat(fn)?.kode ?? "TIDAK_GAGAL";

function siap() {
  const ctx = ledgerUji();
  const asal = ctx.l.tasks.create(AGENT, { project: ctx.project.id, judul: "Endpoint login" });
  const x = ctx.l.tasks.create(AGENT, { project: ctx.project.id, judul: "Layar login" });
  const pending = (blocking_for: string) =>
    ctx.l.pending.create(AGENT, {
      project: ctx.project.id,
      task_asal: asal.id,
      judul: "Rate limit login",
      alasan: "Butuh Redis; ditunda",
      blocking_for,
    });
  return { ...ctx, asal, x, pending };
}

describe("aturan 4.2: pending wajib ber-ID", () => {
  test("pending baru mendapat ID PND-n berstatus open", () => {
    const { pending } = siap();
    const p = pending("none");
    expect(p.id).toBe("PND-1");
    expect(p.status).toBe("open");
  });

  test("judul, alasan, task_asal, dan blocking_for wajib", () => {
    const { l, project, asal } = siap();
    const dasar = {
      project: project.id,
      task_asal: asal.id,
      judul: "x",
      alasan: "y",
      blocking_for: "none",
    };
    for (const k of ["judul", "alasan", "task_asal", "blocking_for"] as const) {
      const { [k]: _, ...tanpa } = dasar;
      expect(kode(() => l.pending.create(AGENT, tanpa))).toBe("VALIDASI");
    }
    expect(kode(() => l.pending.create(AGENT, { ...dasar, alasan: "   " }))).toBe("VALIDASI");
  });

  test("format blocking_for divalidasi", () => {
    const { pending } = siap();
    expect(kode(() => pending("task:abc"))).toBe("VALIDASI");
    expect(kode(() => pending("semua"))).toBe("VALIDASI");
  });

  test("target task harus ada, satu project, dan belum merged", () => {
    const { l, pending, x } = siap();
    expect(kode(() => pending("task:T-99"))).toBe("TIDAK_DITEMUKAN");
    const lain = l.projects.create(AGENT, { nama: "Lain", tujuan: "x", repo: "r/x" });
    const y = l.tasks.create(AGENT, { project: lain.id, judul: "Y" });
    expect(kode(() => pending(`task:${y.id}`))).toBe("VALIDASI");
    majukan(l, x.id, "review");
    l.tasks.transisi({ peran: "system", pelaku: "q" }, x.id, { status: "merged" });
    expect(kode(() => pending(`task:${x.id}`))).toBe("KONFLIK");
  });
});

describe("aturan 4.3: blocking_for task:X menahan review", () => {
  test("X tidak boleh masuk review selama pending open; error menyebut ID pending", () => {
    const { l, x, pending } = siap();
    majukan(l, x.id, "build");
    const p = pending(`task:${x.id}`);
    expect(l.tasks.get(x.id).status).toBe("build");
    const e = galat(() => l.tasks.transisi(AGENT, x.id, { status: "review" }));
    expect(e?.kode).toBe("GERBANG");
    expect(e?.detail).toEqual({ pending: [p.id] });
    l.pending.resolve(AGENT, p.id, { pr: "adamramadhn/kerangka-api#12" });
    expect(l.tasks.transisi(AGENT, x.id, { status: "review" }).status).toBe("review");
  });

  test("X yang sudah review turun ke blocked, lalu kembali ke review setelah resolve", () => {
    const { l, x, pending } = siap();
    majukan(l, x.id, "review");
    const p = pending(`task:${x.id}`);
    const t = l.tasks.get(x.id);
    expect(t.status).toBe("blocked");
    expect(t.resume_status).toBe("review");
    expect(t.alasan_blocked).toEqual([`${p.id} menahan review`]);
    l.pending.resolve(AGENT, p.id, { pr: "#12" });
    expect(l.tasks.get(x.id).status).toBe("review");
  });

  test("dua pending: X baru lolos setelah keduanya resolved", () => {
    const { l, x, pending } = siap();
    majukan(l, x.id, "build");
    const a = pending(`task:${x.id}`);
    const b = pending(`task:${x.id}`);
    l.pending.resolve(AGENT, a.id, { pr: "#1" });
    expect(kode(() => l.tasks.transisi(AGENT, x.id, { status: "review" }))).toBe("GERBANG");
    l.pending.resolve(AGENT, b.id, { pr: "#2" });
    expect(l.tasks.transisi(AGENT, x.id, { status: "review" }).status).toBe("review");
  });

  test("blocking_for none tidak menahan apa pun", () => {
    const { l, x, project, pending } = siap();
    majukan(l, x.id, "build");
    pending("none");
    expect(l.tasks.transisi(AGENT, x.id, { status: "review" }).status).toBe("review");
    expect(l.pending.gerbangRilis(project.id).lolos).toBe(true);
  });
});

describe("aturan 4.3: gerbang rilis", () => {
  test("blocking_for rilis membuat gerbang rilis gagal sampai resolved", () => {
    const { l, project, pending } = siap();
    expect(l.pending.gerbangRilis(project.id).lolos).toBe(true);
    const p = pending("rilis");
    const g = l.pending.gerbangRilis(project.id);
    expect(g.lolos).toBe(false);
    expect(g.penahan.map((x) => x.id)).toEqual([p.id]);
    l.pending.resolve(AGENT, p.id, { pr: "#9" });
    expect(l.pending.gerbangRilis(project.id).lolos).toBe(true);
  });

  test("pending task:X juga menahan gerbang rilis", () => {
    const { l, project, pending, x } = siap();
    pending(`task:${x.id}`);
    expect(l.pending.gerbangRilis(project.id).lolos).toBe(false);
  });

  test("pending project lain tidak memengaruhi", () => {
    const { l, pending } = siap();
    pending("rilis");
    const lain = l.projects.create(AGENT, { nama: "Lain", tujuan: "x", repo: "r/x" });
    expect(l.pending.gerbangRilis(lain.id).lolos).toBe(true);
  });
});

describe("resolve", () => {
  test("wajib menyertakan PR", () => {
    const { l, pending } = siap();
    const p = pending("none");
    expect(kode(() => l.pending.resolve(AGENT, p.id, {}))).toBe("VALIDASI");
    expect(kode(() => l.pending.resolve(AGENT, p.id, { pr: " " }))).toBe("VALIDASI");
  });

  test("resolve ulang dengan PR yang sama idempoten; PR berbeda ditolak", () => {
    const { l, pending } = siap();
    const p = pending("none");
    l.pending.resolve(AGENT, p.id, { pr: "#5" });
    expect(l.pending.resolve(AGENT, p.id, { pr: "#5" }).resolved_oleh).toBe("#5");
    expect(kode(() => l.pending.resolve(AGENT, p.id, { pr: "#6" }))).toBe("KONFLIK");
    expect(events(l, "pending.resolved")).toHaveLength(1);
  });

  test("list menyaring per project dan status", () => {
    const { l, project, pending } = siap();
    const a = pending("none");
    pending("rilis");
    l.pending.resolve(AGENT, a.id, { pr: "#1" });
    expect(l.pending.list({ project: project.id, status: "open" }).map((p) => p.id)).toEqual([
      "PND-2",
    ]);
  });
});

describe("waiver lewat approval tunda", () => {
  test("waiver gerbang task: X boleh review, pending tetap open dan tetap menahan rilis", () => {
    const { l, x, project, pending } = siap();
    majukan(l, x.id, "build");
    const p = pending(`task:${x.id}`);
    const a = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "task",
      kartu: "x",
    });
    expect(a.task).toBe(x.id);
    expect(l.tasks.get(x.id).status).toBe("blocked");
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju", catatan: "risiko diterima" });
    expect(l.pending.get(p.id)).toMatchObject({ status: "open", waivers: ["task"] });
    expect(l.tasks.transisi(AGENT, x.id, { status: "review" }).status).toBe("review");
    expect(l.pending.gerbangRilis(project.id).lolos).toBe(false);
    expect(events(l, "pending.waiver")).toHaveLength(1);
  });

  test("waiver gerbang rilis membuka gerbang rilis secara eksplisit", () => {
    const { l, project, pending } = siap();
    const p = pending("rilis");
    const a = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "rilis",
      kartu: "x",
    });
    expect(a.task).toBeNull();
    expect(l.pending.gerbangRilis(project.id).lolos).toBe(false);
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju", catatan: "risiko diterima" });
    expect(l.pending.gerbangRilis(project.id).lolos).toBe(true);
    expect(l.pending.get(p.id).status).toBe("open");
  });

  test("waiver task tidak membuka gerbang rilis, dan sebaliknya", () => {
    const { l, x, project, pending } = siap();
    majukan(l, x.id, "build");
    const p = pending(`task:${x.id}`);
    const r = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "rilis",
      kartu: "x",
    });
    l.approvals.decide(OWNER, r.id, { keputusan: "setuju", catatan: "risiko diterima" });
    expect(l.pending.gerbangRilis(project.id).lolos).toBe(true);
    expect(kode(() => l.tasks.transisi(AGENT, x.id, { status: "review" }))).toBe("GERBANG");
  });

  test("agent tidak boleh memutuskan waiver (403)", () => {
    const { l, x, pending } = siap();
    const p = pending(`task:${x.id}`);
    const a = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "task",
      kartu: "x",
    });
    expect(kode(() => l.approvals.decide(AGENT, a.id, { keputusan: "setuju" }))).toBe("TERLARANG");
    expect(l.pending.get(p.id).waivers).toEqual([]);
  });

  test("waiver ditolak: X tetap blocked selama pending open, terbuka setelah resolve", () => {
    const { l, x, pending } = siap();
    majukan(l, x.id, "build");
    const p = pending(`task:${x.id}`);
    const a = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "task",
      kartu: "x",
    });
    l.approvals.decide(OWNER, a.id, { keputusan: "tolak", catatan: "selesaikan dulu" });
    expect(l.tasks.get(x.id).status).toBe("blocked");
    l.pending.resolve(AGENT, p.id, { pr: "#3" });
    expect(l.tasks.get(x.id).status).toBe("build");
  });

  test("resolve membatalkan approval tunda yang masih menunggu", () => {
    const { l, x, pending } = siap();
    majukan(l, x.id, "build");
    const p = pending(`task:${x.id}`);
    const a = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "task",
      kartu: "x",
    });
    l.pending.resolve(AGENT, p.id, { pr: "#3" });
    expect(l.approvals.get(a.id).status).toBe("dibatalkan");
    expect(l.tasks.get(x.id).status).toBe("build");
  });

  test("validasi waiver: pending resolved, none, gerbang salah, ganda", () => {
    const { l, x, pending } = siap();
    const none = pending("none");
    expect(
      kode(() =>
        l.approvals.create(AGENT, {
          jenis: "tunda",
          pending_id: none.id,
          gerbang: "rilis",
          kartu: "x",
        }),
      ),
    ).toBe("VALIDASI");
    const rilis = pending("rilis");
    expect(
      kode(() =>
        l.approvals.create(AGENT, {
          jenis: "tunda",
          pending_id: rilis.id,
          gerbang: "task",
          kartu: "x",
        }),
      ),
    ).toBe("VALIDASI");
    const tx = pending(`task:${x.id}`);
    const a = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: tx.id,
      gerbang: "task",
      kartu: "x",
    });
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju", catatan: "risiko diterima" });
    expect(
      kode(() =>
        l.approvals.create(AGENT, {
          jenis: "tunda",
          pending_id: tx.id,
          gerbang: "task",
          kartu: "x",
        }),
      ),
    ).toBe("KONFLIK");
    l.pending.resolve(AGENT, rilis.id, { pr: "#1" });
    expect(
      kode(() =>
        l.approvals.create(AGENT, {
          jenis: "tunda",
          pending_id: rilis.id,
          gerbang: "rilis",
          kartu: "x",
        }),
      ),
    ).toBe("KONFLIK");
  });
});
