import { describe, expect, test } from "vitest";
import { CairnError } from "../src/domain/errors.js";
import { AGENT, events, ledgerUji } from "./helpers.js";

describe("project dan task", () => {
  test("ID berurutan dan mudah dibaca", () => {
    const { l, project } = ledgerUji();
    expect(project.id).toBe("PRJ-1");
    const a = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    const b = l.tasks.create(AGENT, { project: project.id, judul: "B" });
    expect([a.id, b.id]).toEqual(["T-1", "T-2"]);
    expect(a.status).toBe("spec");
  });

  test("repo task default dari project, bisa diganti per task", () => {
    const { l, project } = ledgerUji();
    const a = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    const b = l.tasks.create(AGENT, {
      project: project.id,
      judul: "B",
      repo: "adamramadhn/kerangka-web",
    });
    expect(a.repo).toBe("adamramadhn/kerangka-api");
    expect(b.repo).toBe("adamramadhn/kerangka-web");
  });

  test("task tanpa repo ditolak bila project tidak punya repo bawaan", () => {
    const { l } = ledgerUji();
    const p = l.projects.create(AGENT, { nama: "Tanpa repo", tujuan: "uji" });
    expect(() => l.tasks.create(AGENT, { project: p.id, judul: "A" })).toThrow(/repo wajib/);
  });

  test("input tidak valid ditolak dengan kode VALIDASI", () => {
    const { l, project } = ledgerUji();
    try {
      l.tasks.create(AGENT, { project: project.id, judul: "  " });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(CairnError);
      expect((e as CairnError).kode).toBe("VALIDASI");
    }
  });

  test("setiap perubahan menulis event", () => {
    const { l, project } = ledgerUji();
    l.tasks.create(AGENT, { project: project.id, judul: "A" });
    expect(events(l).map((e) => e.aksi)).toEqual(["project.dibuat", "task.dibuat"]);
  });
});

describe("dependensi task", () => {
  test("dependensi ke project lain ditolak", () => {
    const { l, project } = ledgerUji();
    const lain = l.projects.create(AGENT, { nama: "Lain", tujuan: "x", repo: "r/lain" });
    const x = l.tasks.create(AGENT, { project: lain.id, judul: "X" });
    expect(() =>
      l.tasks.create(AGENT, { project: project.id, judul: "A", depends_on: [x.id] }),
    ).toThrow(/project lain/);
  });

  test("siklus ditolak dan tidak ada yang tersimpan", () => {
    const { l, project } = ledgerUji();
    const a = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    const b = l.tasks.create(AGENT, { project: project.id, judul: "B", depends_on: [a.id] });
    const c = l.tasks.create(AGENT, { project: project.id, judul: "C", depends_on: [b.id] });
    expect(() => l.core.tx(() => l.tasks.tambahDeps(AGENT, a.id, [c.id]))).toThrow(/siklus/);
    expect(() => l.core.tx(() => l.tasks.tambahDeps(AGENT, a.id, [a.id]))).toThrow(/siklus/);
    expect(l.tasks.get(a.id).depends_on).toEqual([]);
  });

  test("dependensi ke task yang tidak ada ditolak", () => {
    const { l, project } = ledgerUji();
    expect(() =>
      l.tasks.create(AGENT, { project: project.id, judul: "A", depends_on: ["T-99"] }),
    ).toThrow(/tidak ditemukan/);
    expect(l.tasks.list()).toEqual([]);
  });
});
