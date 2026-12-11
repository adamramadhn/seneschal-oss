import { describe, expect, test } from "vitest";
import type { CairnError } from "../src/domain/errors.js";
import { AGENT, events, ledgerUji, majukan, OWNER, SYSTEM, sisipApproval } from "./helpers.js";

function kode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as CairnError).kode;
  }
  return "TIDAK_GAGAL";
}

describe("alur status task", () => {
  test("maju satu langkah: spec -> desain -> kontrak", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    l.tasks.transisi(AGENT, t.id, { status: "desain" });
    expect(l.tasks.transisi(AGENT, t.id, { status: "kontrak" }).status).toBe("kontrak");
  });

  test("melompati tahap ditolak", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    expect(kode(() => l.tasks.transisi(AGENT, t.id, { status: "kontrak" }))).toBe("VALIDASI");
    expect(l.tasks.get(t.id).status).toBe("spec");
  });

  test("status blocked tidak bisa dituju manual", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    expect(kode(() => l.tasks.transisi(AGENT, t.id, { status: "blocked" }))).toBe("VALIDASI");
  });

  test("mundur ke status mana pun sebelumnya diizinkan", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    majukan(l, t.id, "kontrak");
    expect(l.tasks.transisi(AGENT, t.id, { status: "spec" }).status).toBe("spec");
  });

  test("transisi ke status yang sama adalah no-op", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    const sebelum = events(l).length;
    expect(l.tasks.transisi(AGENT, t.id, { status: "spec" }).status).toBe("spec");
    expect(events(l).length).toBe(sebelum);
  });
});

describe("aturan 4.1: gerbang build", () => {
  function diKontrak() {
    const ctx = ledgerUji();
    const t = ctx.l.tasks.create(AGENT, { project: ctx.project.id, judul: "A" });
    majukan(ctx.l, t.id, "kontrak");
    return { ...ctx, t };
  }

  test("tanpa approval apa pun: ditolak", () => {
    const { l, t } = diKontrak();
    expect(kode(() => l.tasks.transisi(AGENT, t.id, { status: "build" }))).toBe("GERBANG");
    expect(l.tasks.get(t.id).status).toBe("kontrak");
  });

  test("hanya spec disetujui: ditolak", () => {
    const { l, t } = diKontrak();
    sisipApproval(l, { task: t.id, jenis: "spec", status: "decided", keputusan: "setuju" });
    expect(() => l.tasks.transisi(AGENT, t.id, { status: "build" })).toThrow(/approval kontrak/);
  });

  test("hanya kontrak disetujui: ditolak", () => {
    const { l, t } = diKontrak();
    sisipApproval(l, { task: t.id, jenis: "kontrak", status: "decided", keputusan: "setuju" });
    expect(() => l.tasks.transisi(AGENT, t.id, { status: "build" })).toThrow(/approval spec/);
  });

  test("approval sensitif tidak menggantikan spec/kontrak", () => {
    const { l, t } = diKontrak();
    sisipApproval(l, { task: t.id, jenis: "sensitif", status: "decided", keputusan: "setuju" });
    expect(kode(() => l.tasks.transisi(AGENT, t.id, { status: "build" }))).toBe("GERBANG");
  });

  test("spec dan kontrak disetujui: lolos", () => {
    const { l, t } = diKontrak();
    sisipApproval(l, { task: t.id, jenis: "spec", status: "decided", keputusan: "setuju" });
    sisipApproval(l, { task: t.id, jenis: "kontrak", status: "decided", keputusan: "setuju" });
    expect(l.tasks.transisi(AGENT, t.id, { status: "build" }).status).toBe("build");
  });

  test("approval terakhir yang menentukan: setuju lalu ditolak berarti tidak lolos", () => {
    const { l, t } = diKontrak();
    sisipApproval(l, { task: t.id, jenis: "spec", status: "decided", keputusan: "setuju" });
    sisipApproval(l, { task: t.id, jenis: "spec", status: "decided", keputusan: "tolak" });
    sisipApproval(l, { task: t.id, jenis: "kontrak", status: "decided", keputusan: "setuju" });
    expect(kode(() => l.tasks.transisi(AGENT, t.id, { status: "build" }))).toBe("GERBANG");
  });
});

describe("mundur membatalkan approval terkait", () => {
  function diBuild() {
    const ctx = ledgerUji();
    const t = ctx.l.tasks.create(AGENT, { project: ctx.project.id, judul: "A" });
    majukan(ctx.l, t.id, "build");
    return { ...ctx, t };
  }
  const statusApproval = (l: ReturnType<typeof ledgerUji>["l"], task: string) =>
    l.core.db.prepare("SELECT jenis, status FROM approval WHERE task = ? ORDER BY rowid").all(task);

  test("mundur ke spec membatalkan approval spec dan kontrak", () => {
    const { l, t } = diBuild();
    l.tasks.transisi(AGENT, t.id, { status: "spec" });
    expect(statusApproval(l, t.id)).toEqual([
      { jenis: "spec", status: "dibatalkan" },
      { jenis: "kontrak", status: "dibatalkan" },
    ]);
    expect(events(l, "approval.dibatalkan")).toHaveLength(2);
  });

  test("mundur ke kontrak membatalkan approval kontrak saja", () => {
    const { l, t } = diBuild();
    l.tasks.transisi(AGENT, t.id, { status: "kontrak" });
    expect(statusApproval(l, t.id)).toEqual([
      { jenis: "spec", status: "decided" },
      { jenis: "kontrak", status: "dibatalkan" },
    ]);
  });

  test("setelah mundur ke kontrak, masuk build lagi butuh approval kontrak baru", () => {
    const { l, t } = diBuild();
    l.tasks.transisi(AGENT, t.id, { status: "kontrak" });
    expect(() => l.tasks.transisi(AGENT, t.id, { status: "build" })).toThrow(/approval kontrak/);
    sisipApproval(l, { task: t.id, jenis: "kontrak", status: "decided", keputusan: "setuju" });
    expect(l.tasks.transisi(AGENT, t.id, { status: "build" }).status).toBe("build");
  });

  test("approval sensitif tidak ikut dibatalkan", () => {
    const { l, t } = diBuild();
    sisipApproval(l, { task: t.id, jenis: "sensitif", status: "decided", keputusan: "setuju" });
    l.tasks.transisi(AGENT, t.id, { status: "spec" });
    expect(statusApproval(l, t.id)).toContainEqual({ jenis: "sensitif", status: "decided" });
  });
});

describe("merged", () => {
  function diReview() {
    const ctx = ledgerUji();
    const t = ctx.l.tasks.create(AGENT, { project: ctx.project.id, judul: "A" });
    majukan(ctx.l, t.id, "review");
    return { ...ctx, t };
  }

  test("agent dan owner tidak boleh memindah task ke merged (403)", () => {
    const { l, t } = diReview();
    expect(kode(() => l.tasks.transisi(AGENT, t.id, { status: "merged" }))).toBe("TERLARANG");
    expect(kode(() => l.tasks.transisi(OWNER, t.id, { status: "merged" }))).toBe("TERLARANG");
  });

  test("system boleh, dan merged adalah status akhir", () => {
    const { l, t } = diReview();
    expect(l.tasks.transisi(SYSTEM, t.id, { status: "merged" }).status).toBe("merged");
    expect(kode(() => l.tasks.transisi(AGENT, t.id, { status: "spec" }))).toBe("KONFLIK");
    expect(kode(() => l.tasks.transisi(SYSTEM, t.id, { status: "review" }))).toBe("KONFLIK");
  });

  test("merged hanya dari review", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    majukan(l, t.id, "build");
    expect(kode(() => l.tasks.transisi(SYSTEM, t.id, { status: "merged" }))).toBe("VALIDASI");
  });
});
