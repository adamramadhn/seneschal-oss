import { describe, expect, test } from "vitest";
import type { CairnError } from "../src/domain/errors.js";
import { AGENT, events, ledgerUji, majukan, OWNER, SYSTEM } from "./helpers.js";

function kode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as CairnError).kode;
  }
  return "TIDAK_GAGAL";
}

const KARTU = {
  proyek: "Kerangka",
  keputusan: "Setujui spec login?",
  konteks: "Spec selesai",
  opsi: "A / B",
  dampak: "Rework",
  pending_terkait: [],
};

function siap() {
  const ctx = ledgerUji();
  const t = ctx.l.tasks.create(AGENT, { project: ctx.project.id, judul: "Login" });
  return { ...ctx, t };
}

describe("approval: tanpa keputusan berarti task blocked (13.1)", () => {
  test("approval waiting membuat task blocked dan menyimpan status asal", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: KARTU });
    expect(a.status).toBe("waiting");
    expect(a.kartu).toEqual(KARTU);
    const task = l.tasks.get(t.id);
    expect(task.status).toBe("blocked");
    expect(task.resume_status).toBe("spec");
    expect(task.alasan_blocked).toEqual([`${a.id} (spec) menunggu keputusan`]);
  });

  test("tidak ada kedaluwarsa: setelah 30 hari tetap waiting dan task tetap blocked", () => {
    const { l, t, jam } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: KARTU });
    jam.maju(30 * 24 * 3600 * 1000);
    expect(l.approvals.get(a.id).status).toBe("waiting");
    expect(l.tasks.get(t.id).status).toBe("blocked");
    expect(l.approvals.list({ status: "waiting" }).map((x) => x.id)).toEqual([a.id]);
  });

  test("task blocked tidak bisa maju", () => {
    const { l, t } = siap();
    l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "migrasi DB" });
    expect(kode(() => l.tasks.transisi(AGENT, t.id, { status: "desain" }))).toBe("GERBANG");
  });

  test("setuju mengembalikan task ke status asal", () => {
    const { l, t } = siap();
    majukan(l, t.id, "desain");
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "x" });
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju", catatan: "oke" });
    const task = l.tasks.get(t.id);
    expect(task.status).toBe("desain");
    expect(task.resume_status).toBeNull();
    expect(l.approvals.get(a.id)).toMatchObject({
      status: "decided",
      keputusan: "setuju",
      catatan: "oke",
      diputuskan_oleh: "owner-uji",
    });
  });

  test("tolak membuat task tetap blocked sampai ada approval baru yang disetujui", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    l.approvals.decide(OWNER, a.id, { keputusan: "tolak", catatan: "revisi" });
    expect(l.tasks.get(t.id).alasan_blocked).toEqual([`${a.id} (spec) ditolak`]);
    const b = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "revisi" });
    expect(l.tasks.get(t.id).alasan_blocked).toEqual([`${b.id} (spec) menunggu keputusan`]);
    l.approvals.decide(OWNER, b.id, { keputusan: "setuju" });
    expect(l.tasks.get(t.id).status).toBe("spec");
  });

  test("beberapa approval: task baru terbuka setelah semuanya disetujui", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    const b = l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "y" });
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju" });
    expect(l.tasks.get(t.id).status).toBe("blocked");
    l.approvals.decide(OWNER, b.id, { keputusan: "setuju" });
    expect(l.tasks.get(t.id).status).toBe("spec");
  });

  test("mundur saat blocked membatalkan approval waiting terkait dan membuka task", () => {
    const { l, t } = siap();
    majukan(l, t.id, "kontrak");
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "kontrak", kartu: "x" });
    expect(l.tasks.get(t.id).status).toBe("blocked");
    l.tasks.transisi(AGENT, t.id, { status: "desain" });
    expect(l.approvals.get(a.id).status).toBe("dibatalkan");
    expect(l.tasks.get(t.id).status).toBe("desain");
  });

  test("alur penuh: approval spec + kontrak lalu build", () => {
    const { l, t } = siap();
    const s = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    l.approvals.decide(OWNER, s.id, { keputusan: "setuju" });
    l.tasks.transisi(AGENT, t.id, { status: "desain" });
    l.tasks.transisi(AGENT, t.id, { status: "kontrak" });
    const k = l.approvals.create(AGENT, { task: t.id, jenis: "kontrak", kartu: "x" });
    l.approvals.decide(OWNER, k.id, { keputusan: "setuju" });
    expect(l.tasks.transisi(AGENT, t.id, { status: "build" }).status).toBe("build");
  });
});

describe("approval: otorisasi dan validasi", () => {
  test("agent dan system tidak boleh memutuskan approval (403)", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    expect(kode(() => l.approvals.decide(AGENT, a.id, { keputusan: "setuju" }))).toBe("TERLARANG");
    expect(kode(() => l.approvals.decide(SYSTEM, a.id, { keputusan: "setuju" }))).toBe("TERLARANG");
    expect(l.approvals.get(a.id).status).toBe("waiting");
  });

  test("approval yang sudah diputuskan tidak bisa diputuskan ulang", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju" });
    expect(kode(() => l.approvals.decide(OWNER, a.id, { keputusan: "tolak", catatan: "x" }))).toBe(
      "KONFLIK",
    );
  });

  test("approval yang dibatalkan tidak bisa diputuskan", () => {
    const { l, t } = siap();
    majukan(l, t.id, "kontrak");
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "kontrak", kartu: "x" });
    l.tasks.transisi(AGENT, t.id, { status: "spec" });
    expect(kode(() => l.approvals.decide(OWNER, a.id, { keputusan: "setuju" }))).toBe("KONFLIK");
  });

  test("approval non-tunda wajib menyebut task; tunda wajib pending_id dan gerbang", () => {
    const { l } = siap();
    expect(kode(() => l.approvals.create(AGENT, { jenis: "spec", kartu: "x" }))).toBe("VALIDASI");
    expect(
      kode(() => l.approvals.create(AGENT, { jenis: "tunda", kartu: "x", gerbang: "task" })),
    ).toBe("VALIDASI");
  });

  test("project yang tidak cocok dengan task ditolak", () => {
    const { l, t } = siap();
    const lain = l.projects.create(AGENT, { nama: "Lain", tujuan: "x", repo: "r/x" });
    expect(
      kode(() =>
        l.approvals.create(AGENT, { project: lain.id, task: t.id, jenis: "spec", kartu: "x" }),
      ),
    ).toBe("VALIDASI");
  });

  test("approval untuk task merged ditolak", () => {
    const { l, t } = siap();
    majukan(l, t.id, "review");
    l.tasks.transisi(SYSTEM, t.id, { status: "merged" });
    expect(
      kode(() => l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "x" })),
    ).toBe("KONFLIK");
  });

  test("event dibuat dan diputuskan tercatat", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju" });
    expect(events(l).map((e) => e.aksi)).toEqual(
      expect.arrayContaining([
        "approval.dibuat",
        "task.blocked",
        "approval.diputuskan",
        "task.dibuka",
      ]),
    );
  });
});
