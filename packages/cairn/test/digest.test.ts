import { describe, expect, test } from "vitest";
import { BATAS_KATA, hitungKata, susunDigest } from "../src/rules/digest.js";
import { AGENT, events, ledgerUji, majukan, OWNER, SYSTEM } from "./helpers.js";

describe("susunDigest (murni)", () => {
  test("berisi tujuan, kondisi, keputusan, dan jumlah pending", () => {
    const d = susunDigest({
      tujuan: "Login sederhana.",
      task: { spec: 1, build: 2, merged: 1 },
      antrean: { ready: 1 },
      keputusan: [
        { id: "APR-2", jenis: "kontrak", task: "T-1", keputusan: "setuju", catatan: "oke" },
      ],
      pendingTerbuka: 3,
      approvalMenunggu: 2,
    });
    expect(d).toBe(
      [
        "Tujuan: Login sederhana.",
        "Kondisi: 4 task (1 spec, 2 build, 1 merged); antrean: 1 ready.",
        "Keputusan terakhir: APR-2 kontrak T-1 setuju (oke).",
        "Pending terbuka: 3. Approval menunggu: 2.",
      ].join("\n"),
    );
  });

  test("hanya lima keputusan terakhir yang dipakai", () => {
    const keputusan = Array.from({ length: 8 }, (_, i) => ({
      id: `APR-${8 - i}`,
      jenis: "spec",
      task: "T-1",
      keputusan: "setuju",
      catatan: null,
    }));
    const d = susunDigest({
      tujuan: "x",
      task: {},
      antrean: {},
      keputusan,
      pendingTerbuka: 0,
      approvalMenunggu: 0,
    });
    expect(d).toContain("APR-8");
    expect(d).toContain("APR-4");
    expect(d).not.toContain("APR-3 ");
  });

  test("tidak pernah melebihi 200 kata; tujuan dipotong lebih dulu", () => {
    const panjang = Array.from({ length: 500 }, (_, i) => `kata${i}`).join(" ");
    const d = susunDigest({
      tujuan: panjang,
      task: { spec: 3 },
      antrean: {},
      keputusan: Array.from({ length: 5 }, (_, i) => ({
        id: `APR-${i}`,
        jenis: "spec",
        task: "T-1",
        keputusan: "tolak",
        catatan: panjang,
      })),
      pendingTerbuka: 7,
      approvalMenunggu: 1,
    });
    expect(hitungKata(d)).toBeLessThanOrEqual(BATAS_KATA);
    expect(d).toContain("Pending terbuka: 7. Approval menunggu: 1.");
    expect(d).toContain("…");
  });
});

describe("digest proyek dihitung saat dibaca", () => {
  test("project baru: digest terhitung, belum ada snapshot", () => {
    const { l, project } = ledgerUji();
    const d = l.digest.get(project.id);
    expect(d.digest).toContain("Kondisi: belum ada task");
    expect(d.snapshot).toBeNull();
  });

  test("pending baru langsung terlihat di digest berikutnya (tanpa merge)", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    expect(l.digest.get(project.id).digest).toContain("Pending terbuka: 0.");
    const p = l.pending.create(AGENT, {
      project: project.id,
      task_asal: t.id,
      judul: "p",
      alasan: "q",
      blocking_for: "none",
    });
    expect(l.digest.get(project.id).digest).toContain("Pending terbuka: 1.");
    l.pending.resolve(AGENT, p.id, { pr: "#1" });
    expect(l.digest.get(project.id).digest).toContain("Pending terbuka: 0.");
  });

  test("approval baru langsung terlihat: menunggu, lalu keputusan terakhir", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    let d = l.digest.get(project.id).digest;
    expect(d).toContain("Approval menunggu: 1.");
    expect(d).toContain("1 task (1 blocked)");
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju", catatan: "aman" });
    d = l.digest.get(project.id).digest;
    expect(d).toContain("Approval menunggu: 0.");
    expect(d).toContain(`${a.id} spec ${t.id} setuju (aman)`);
    expect(l.digest.get(project.id).snapshot).toBeNull();
  });

  test("status antrean langsung terlihat", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    majukan(l, t.id, "review");
    expect(l.digest.get(project.id).digest).toContain("antrean: kosong");
    l.queue.enqueue(AGENT, { task: t.id, branch: "feat/a", base: "main" });
    expect(l.digest.get(project.id).digest).toContain("antrean: 1 ready");
  });

  test("snapshot historis hanya ditulis saat merge dan tidak berubah oleh perubahan lain", () => {
    const { l, project, jam } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    majukan(l, t.id, "review");
    jam.maju(1000);
    l.tasks.transisi(SYSTEM, t.id, { status: "merged" });
    const snap = l.digest.get(project.id);
    expect(snap.snapshot).toContain("1 task (1 merged)");
    expect(snap.snapshot_diperbarui).not.toBeNull();
    l.pending.create(AGENT, {
      project: project.id,
      task_asal: t.id,
      judul: "p",
      alasan: "q",
      blocking_for: "none",
    });
    const sesudah = l.digest.get(project.id);
    expect(sesudah.digest).toContain("Pending terbuka: 1.");
    expect(sesudah.snapshot).toBe(snap.snapshot);
    expect(events(l, "project.digest_snapshot").map((e) => JSON.parse(e.data).sebab)).toEqual([
      `merge ${t.id}`,
    ]);
  });
});
