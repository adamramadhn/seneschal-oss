import { describe, expect, test } from "vitest";
import type { CairnError } from "../src/domain/errors.js";
import { hitungUlangAntrean } from "../src/rules/antrean.js";
import { AGENT, events, ledgerUji, majukan, OWNER, SYSTEM } from "./helpers.js";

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
  const { l, project } = ctx;
  /** Membuat task di review (spec + kontrak disetujui). */
  const task = (judul: string, opsi: { depends_on?: string[]; repo?: string } = {}) => {
    const t = l.tasks.create(AGENT, { project: project.id, judul, ...opsi });
    majukan(l, t.id, "review");
    return t.id;
  };
  const masuk = (t: string, depends_on: string[] = []) =>
    l.queue.enqueue(AGENT, { task: t, branch: `feat/${t}`, base: "main", depends_on });
  const status = (t: string) => l.queue.get(t).status;
  /** Proses antrean: ambil kunci, ci, lalu merged atau halted. */
  const proses = (t: string, akhir: "merged" | "halted" = "merged") => {
    const repo = l.queue.get(t).repo;
    const k = l.locks.acquire(SYSTEM, { repo, holder: "antrean" });
    l.queue.transisi(SYSTEM, t, { status: "ci", token: k.token });
    l.queue.transisi(SYSTEM, t, {
      status: akhir,
      token: k.token,
      alasan: akhir === "halted" ? "CI merah" : undefined,
    });
  };
  return { ...ctx, task, masuk, status, proses };
}

describe("enqueue", () => {
  test("task harus review dan tidak blocked", () => {
    const { l, project, masuk } = siap();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "A" });
    majukan(l, t.id, "build");
    expect(kode(() => masuk(t.id))).toBe("GERBANG");
    l.tasks.transisi(AGENT, t.id, { status: "review" });
    l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "x" });
    expect(kode(() => masuk(t.id))).toBe("GERBANG");
  });

  test("tanpa dependensi langsung ready", () => {
    const { task, masuk, status } = siap();
    const a = task("A");
    expect(masuk(a).status).toBe("ready");
    expect(status(a)).toBe("ready");
  });

  test("depends_on digabung ke task dan siklus ditolak", () => {
    const { l, task, masuk } = siap();
    const a = task("A");
    const b = task("B", { depends_on: [a] });
    expect(kode(() => masuk(a, [b]))).toBe("VALIDASI");
    expect(l.queue.ada(a)).toBe(false);
    const c = task("C");
    masuk(c, [a]);
    expect(l.tasks.get(c).depends_on).toEqual([a]);
  });

  test("enqueue ulang dengan parameter sama idempoten, berbeda ditolak", () => {
    const { l, task, masuk } = siap();
    const a = task("A");
    masuk(a);
    expect(masuk(a).task).toBe(a);
    expect(kode(() => l.queue.enqueue(AGENT, { task: a, branch: "lain", base: "main" }))).toBe(
      "KONFLIK",
    );
    expect(events(l, "queue.masuk")).toHaveLength(1);
  });
});

describe("aturan 4.4: ready hanya bila semua depends_on merged", () => {
  test("waiting sampai dependensi merged lewat antrean", () => {
    const { task, masuk, status, proses } = siap();
    const a = task("A");
    const b = task("B");
    masuk(a);
    masuk(b, [a]);
    expect(status(b)).toBe("waiting");
    proses(a);
    expect(status(a)).toBe("merged");
    expect(status(b)).toBe("ready");
  });

  test("dependensi yang tidak di antrean menahan item tetap waiting", () => {
    const { l, project, task, masuk, status } = siap();
    const a = l.tasks.create(AGENT, { project: project.id, judul: "A belum review" });
    const b = task("B");
    masuk(b, [a.id]);
    expect(status(b)).toBe("waiting");
  });

  test("urutan antrean topologis (berlian), seri diputus menurut urutan masuk", () => {
    const { l, task, masuk } = siap();
    const a = task("A");
    const b = task("B");
    const c = task("C");
    const d = task("D");
    masuk(d, [b, c]);
    masuk(c, [a]);
    masuk(b, [a]);
    masuk(a);
    expect(l.queue.list().map((i) => i.task)).toEqual([a, c, b, d]);
  });
});

describe("ci dan merge berurutan per repo", () => {
  test("ci butuh token kunci repo; agent dan owner ditolak (403)", () => {
    const { l, task, masuk } = siap();
    const a = task("A");
    masuk(a);
    expect(kode(() => l.queue.transisi(SYSTEM, a, { status: "ci" }))).toBe("KONFLIK");
    expect(kode(() => l.queue.transisi(SYSTEM, a, { status: "ci", token: "palsu" }))).toBe(
      "KONFLIK",
    );
    expect(kode(() => l.queue.transisi(AGENT, a, { status: "ci" }))).toBe("TERLARANG");
    expect(kode(() => l.queue.transisi(OWNER, a, { status: "ci" }))).toBe("TERLARANG");
  });

  test("item waiting tidak bisa masuk ci", () => {
    const { l, task, masuk } = siap();
    const a = task("A");
    const b = task("B");
    masuk(a);
    masuk(b, [a]);
    const k = l.locks.acquire(SYSTEM, { repo: l.queue.get(b).repo, holder: "q" });
    expect(kode(() => l.queue.transisi(SYSTEM, b, { status: "ci", token: k.token }))).toBe(
      "KONFLIK",
    );
  });

  test("merge berurutan: hanya item ready terdepan di repo yang boleh ci", () => {
    const { l, task, masuk } = siap();
    const a = task("A");
    const b = task("B");
    masuk(a);
    masuk(b);
    const k = l.locks.acquire(SYSTEM, { repo: l.queue.get(a).repo, holder: "q" });
    const e = galat(() => l.queue.transisi(SYSTEM, b, { status: "ci", token: k.token }));
    expect(e?.kode).toBe("KONFLIK");
    expect(e?.detail).toEqual({ berikutnya: a });
    expect(l.queue.transisi(SYSTEM, a, { status: "ci", token: k.token }).status).toBe("ci");
  });

  test("repo berbeda dalam satu project diproses independen", () => {
    const { l, task, masuk, status } = siap();
    const a = task("API");
    const w = task("Web", { repo: "adamramadhn/kerangka-web" });
    masuk(a);
    masuk(w);
    const ka = l.locks.acquire(SYSTEM, { repo: "adamramadhn/kerangka-api", holder: "q1" });
    const kw = l.locks.acquire(SYSTEM, { repo: "adamramadhn/kerangka-web", holder: "q2" });
    l.queue.transisi(SYSTEM, a, { status: "ci", token: ka.token });
    l.queue.transisi(SYSTEM, w, { status: "ci", token: kw.token });
    expect([status(a), status(w)]).toEqual(["ci", "ci"]);
  });

  test("dua item ready di repo yang sama: yang kedua menunggu kunci sampai yang pertama selesai", () => {
    const { l, task, masuk, status } = siap();
    const a = task("A");
    const b = task("B");
    masuk(a);
    masuk(b);
    const repo = l.queue.get(a).repo;
    const k1 = l.locks.acquire(SYSTEM, { repo, holder: "q1" });
    l.queue.transisi(SYSTEM, a, { status: "ci", token: k1.token });
    expect(kode(() => l.locks.acquire(SYSTEM, { repo, holder: "q2" }))).toBe("KONFLIK");
    l.queue.transisi(SYSTEM, a, { status: "merged", token: k1.token });
    const k2 = l.locks.acquire(SYSTEM, { repo, holder: "q2" });
    l.queue.transisi(SYSTEM, b, { status: "ci", token: k2.token });
    expect(status(b)).toBe("ci");
  });

  test("merged: task ikut merged, kunci dilepas, digest diperbarui", () => {
    const { l, project, task, masuk, proses } = siap();
    const a = task("A");
    masuk(a);
    proses(a);
    expect(l.tasks.get(a).status).toBe("merged");
    expect(l.locks.list()).toEqual([]);
    expect(l.digest.get(project.id).digest).toContain("antrean: 1 merged");
    expect(kode(() => l.queue.transisi(SYSTEM, a, { status: "halted" }))).toBe("KONFLIK");
  });

  test("merge dengan token yang lease-nya lewat ditolak", () => {
    const { l, jam, task, masuk } = siap();
    const a = task("A");
    masuk(a);
    const k = l.locks.acquire(SYSTEM, { repo: l.queue.get(a).repo, holder: "q", ttl_detik: 60 });
    l.queue.transisi(SYSTEM, a, { status: "ci", token: k.token });
    jam.maju(61_000);
    expect(kode(() => l.queue.transisi(SYSTEM, a, { status: "merged", token: k.token }))).toBe(
      "KONFLIK",
    );
    expect(l.tasks.get(a).status).toBe("review");
  });

  test("task yang ditahan pending saat ci tidak boleh merge", () => {
    const { l, project, task, masuk } = siap();
    const a = task("A");
    masuk(a);
    const k = l.locks.acquire(SYSTEM, { repo: l.queue.get(a).repo, holder: "q" });
    l.queue.transisi(SYSTEM, a, { status: "ci", token: k.token });
    l.pending.create(AGENT, {
      project: project.id,
      task_asal: a,
      judul: "x",
      alasan: "y",
      blocking_for: `task:${a}`,
    });
    expect(kode(() => l.queue.transisi(SYSTEM, a, { status: "merged", token: k.token }))).toBe(
      "GERBANG",
    );
  });

  test("task di antrean tidak boleh di-merge langsung tanpa antrean", () => {
    const { l, task, masuk } = siap();
    const a = task("A");
    masuk(a);
    expect(kode(() => l.tasks.transisi(SYSTEM, a, { status: "merged" }))).toBe("KONFLIK");
  });
});

describe("aturan 4.4: halted menjalar ke semua turunan", () => {
  function rantai() {
    const s = siap();
    const a = s.task("A");
    const b = s.task("B");
    const c = s.task("C");
    const d = s.task("D (independen)");
    s.masuk(a);
    s.masuk(b, [a]);
    s.masuk(c, [b]);
    s.masuk(d);
    return { ...s, a, b, c, d };
  }

  test("A halted saat ci: B dan C (transitif) ikut halted, D tidak", () => {
    const { l, a, b, c, d, status, proses } = rantai();
    proses(a, "halted");
    expect([status(a), status(b), status(c), status(d)]).toEqual([
      "halted",
      "halted",
      "halted",
      "ready",
    ]);
    expect(l.queue.get(c)).toMatchObject({ halted_by: a, alasan: `turunan dari ${a} yang halted` });
    expect(l.queue.get(a)).toMatchObject({ halted_by: null, alasan: "CI merah" });
    expect(l.locks.list()).toEqual([]);
  });

  test("menjalar lewat task yang tidak ada di antrean", () => {
    const { l, project, task, masuk, status } = siap();
    const a = task("A");
    const tengah = l.tasks.create(AGENT, { project: project.id, judul: "Tengah", depends_on: [a] });
    const c = task("C", { depends_on: [tengah.id] });
    masuk(a);
    masuk(c);
    l.queue.transisi(SYSTEM, a, { status: "halted", alasan: "dibatalkan" });
    expect(status(c)).toBe("halted");
  });

  test("requeue akar oleh owner memulihkan turunan", () => {
    const { l, a, b, c, status, proses } = rantai();
    proses(a, "halted");
    l.queue.requeue(OWNER, a);
    expect([status(a), status(b), status(c)]).toEqual(["ready", "waiting", "waiting"]);
  });

  test("agent dan system tidak boleh requeue (403); turunan tidak bisa di-requeue langsung", () => {
    const { l, a, b, proses } = rantai();
    proses(a, "halted");
    expect(kode(() => l.queue.requeue(AGENT, a))).toBe("TERLARANG");
    expect(kode(() => l.queue.requeue(SYSTEM, a))).toBe("TERLARANG");
    expect(kode(() => l.queue.requeue(OWNER, b))).toBe("KONFLIK");
  });

  test("dua akar halted: requeue satu akar tidak memulihkan turunan bersama", () => {
    const { l, task, masuk, status } = siap();
    const a = task("A");
    const x = task("X");
    const c = task("C");
    masuk(a);
    masuk(x);
    masuk(c, [a, x]);
    l.queue.transisi(SYSTEM, a, { status: "halted" });
    l.queue.transisi(SYSTEM, x, { status: "halted" });
    l.queue.requeue(OWNER, a);
    expect(status(c)).toBe("halted");
    expect(l.queue.get(c).halted_by).toBe(x);
    l.queue.requeue(OWNER, x);
    expect(status(c)).toBe("waiting");
  });

  test("task mundur saat di antrean: item halted dan menular; saat ci ditolak", () => {
    const { l, a, b, status } = rantai();
    l.tasks.transisi(AGENT, a, { status: "build" });
    expect([status(a), status(b)]).toEqual(["halted", "halted"]);
    expect(l.queue.get(a).alasan).toBe("task mundur ke build");

    const s2 = siap();
    const z = s2.task("Z");
    s2.masuk(z);
    const k = s2.l.locks.acquire(SYSTEM, { repo: s2.l.queue.get(z).repo, holder: "q" });
    s2.l.queue.transisi(SYSTEM, z, { status: "ci", token: k.token });
    expect(kode(() => s2.l.tasks.transisi(AGENT, z, { status: "build" }))).toBe("KONFLIK");
  });

  test("enqueue ulang item halted ditolak; harus requeue oleh owner", () => {
    const { a, masuk, proses } = rantai();
    proses(a, "halted");
    expect(kode(() => masuk(a))).toBe("KONFLIK");
  });
});

describe("hitungUlangAntrean (murni)", () => {
  test("hasil stabil dan hanya melaporkan yang berubah", () => {
    const graf = new Map([
      ["T-1", []],
      ["T-2", ["T-1"]],
    ]);
    const items = [
      { task: "T-1", status: "merged" as const, halted_by: null, urutan: 1 },
      { task: "T-2", status: "waiting" as const, halted_by: null, urutan: 2 },
    ];
    expect(hitungUlangAntrean(items, graf, (t) => t === "T-1")).toEqual([
      { task: "T-2", dari: "waiting", ke: "ready", halted_by: null },
    ]);
  });
});
