import { describe, expect, test } from "vitest";
import type { CairnError } from "../src/domain/errors.js";
import { MAKS_ANAK } from "../src/domain/skema.js";
import { buatApp } from "../src/http/app.js";
import { AGENT, events, ledgerUji, OWNER, SYSTEM } from "./helpers.js";

/** Pewarisan approval K2 (fase-3 §5.5 aturan 1–8, §5.6; MC1). */

function galat(fn: () => unknown): CairnError {
  try {
    fn();
  } catch (e) {
    return e as CairnError;
  }
  throw new Error("tidak gagal");
}

const CAKUPAN = { berkas: ["src/a/**"], maks_baris: 200 };

function idKe(xs: readonly { id: string }[], i: number): string {
  const x = xs[i];
  if (!x) throw new Error(`indeks ${i} tidak ada`);
  return x.id;
}

type KasusBeda = [
  string,
  (a: string[]) => string[] | undefined,
  { tidak_dikirim: number[]; bukan_anak: string[] },
];

/** Induk + dua anak; induk di status kontrak (spec induk sudah disetujui). */
function siap(jumlahAnak = 2) {
  const ctx = ledgerUji();
  const { l, project } = ctx;
  const induk = l.tasks.create(AGENT, { project: project.id, judul: "Induk" });
  const anak = Array.from({ length: jumlahAnak }, (_, i) =>
    l.tasks.create(AGENT, { project: project.id, judul: `Anak ${i + 1}`, induk: induk.id }),
  );
  const setujui = (id: string) => l.approvals.decide(OWNER, id, { keputusan: "setuju" });
  const tolak = (id: string) => l.approvals.decide(OWNER, id, { keputusan: "tolak", catatan: "x" });
  const spec = (task: string) =>
    l.approvals.create(AGENT, { task, jenis: "spec", kartu: "spec" }).id;
  /** Approval kontrak induk dengan anak[] = semua anak di DB saat ini. */
  const kontrakInduk = (daftar = l.tasks.anak(induk.id).map((a) => a.id)) =>
    l.approvals.create(AGENT, {
      task: induk.id,
      jenis: "kontrak",
      kartu: { keputusan: "kontrak induk" },
      anak: daftar.map((task) => ({ task, cakupan: CAKUPAN })),
    }).id;
  const ke = (task: string, status: string) => l.tasks.transisi(AGENT, task, { status });
  /** Anak maju spec → desain → kontrak → build (mengandalkan warisan). */
  const anakKeBuild = (task: string) => {
    for (const s of ["desain", "kontrak", "build"]) ke(task, s);
  };
  setujui(spec(induk.id));
  ke(induk.id, "desain");
  ke(induk.id, "kontrak");
  return { ...ctx, induk, anak, setujui, tolak, spec, kontrakInduk, ke, anakKeBuild };
}

describe("aturan 1: task.induk", () => {
  test("opsional; task tanpa induk tetap seperti dulu (induk null, warisan belum dicabut)", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "Tunggal" });
    expect(t).toMatchObject({ induk: null, warisan_dicabut: false });
    expect(l.tasks.anak(t.id)).toEqual([]);
  });

  test("anak menyimpan induk dan tercatat di event task.dibuat", () => {
    const { l, induk, anak } = siap(1);
    expect(l.tasks.get(idKe(anak, 0))).toMatchObject({ induk: induk.id, warisan_dicabut: false });
    const ev = events(l, "task.dibuat").find((e) => e.rujukan === idKe(anak, 0));
    expect(JSON.parse(ev?.data ?? "{}")).toMatchObject({ induk: induk.id });
  });

  test("induk bertingkat ditolak (anak tidak boleh jadi induk)", () => {
    const { l, project, anak } = siap(1);
    const e = galat(() =>
      l.tasks.create(AGENT, { project: project.id, judul: "Cucu", induk: idKe(anak, 0) }),
    );
    expect(e.kode).toBe("VALIDASI");
    expect(e.message).toMatch(/satu tingkat/);
  });

  test("L7: anak lintas project ditolak", () => {
    const { l, induk } = siap(0);
    const lain = l.projects.create(AGENT, { nama: "Lain", tujuan: "x", repo: "a/b" });
    const e = galat(() => l.tasks.create(AGENT, { project: lain.id, judul: "X", induk: induk.id }));
    expect(e.kode).toBe("VALIDASI");
    expect(e.message).toMatch(/project lain/);
  });

  test("induk yang tidak ada → 404; format salah → 422", () => {
    const { l, project } = ledgerUji();
    expect(
      galat(() => l.tasks.create(AGENT, { project: project.id, judul: "X", induk: "T-99" })).kode,
    ).toBe("TIDAK_DITEMUKAN");
    expect(
      galat(() => l.tasks.create(AGENT, { project: project.id, judul: "X", induk: "x" })).kode,
    ).toBe("VALIDASI");
  });

  test("immutable: DB menolak mengubah induk", () => {
    const { l, anak } = siap(1);
    expect(() =>
      l.core.db.prepare("UPDATE task SET induk = NULL WHERE id = ?").run(idKe(anak, 0)),
    ).toThrow(/tidak bisa diubah/);
  });
});

describe("aturan 2: snapshot approval.anak dalam transaksi", () => {
  test("snapshot berisi {task, judul, cakupan} untuk semua anak, urut nomor T-n", () => {
    const { l, kontrakInduk, anak } = siap(2);
    const id = kontrakInduk([idKe(anak, 1), idKe(anak, 0)]);
    const a = l.approvals.get(id);
    expect(a.anak).toEqual([
      { task: idKe(anak, 0), judul: "Anak 1", cakupan: CAKUPAN },
      { task: idKe(anak, 1), judul: "Anak 2", cakupan: CAKUPAN },
    ]);
    const ev = events(l, "approval.dibuat").find((e) => e.rujukan === id);
    expect(JSON.parse(ev?.data ?? "{}").anak).toEqual([idKe(anak, 0), idKe(anak, 1)]);
  });

  test("approval selain kontrak dan kontrak lama tanpa anak: anak null / []", () => {
    const { l, project } = ledgerUji();
    const t = l.tasks.create(AGENT, { project: project.id, judul: "T" });
    const s = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    expect(s.anak).toBeNull();
    // Klien lama tidak mengirim anak: task tanpa anak tetap bisa membuat kontrak.
    const k = l.approvals.create(AGENT, { task: t.id, jenis: "kontrak", kartu: "x" });
    expect(k.anak).toEqual([]);
  });

  test.each([
    ["anak kurang", (a: string[]) => a.slice(0, 1), { tidak_dikirim: [1], bukan_anak: [] }],
    [
      "anak lebih (task bukan anak)",
      (a: string[]) => [...a, "T-1"],
      { tidak_dikirim: [], bukan_anak: ["T-1"] },
    ],
    [
      "anak[] tidak dikirim padahal ada anak",
      (_a: string[]) => undefined,
      { tidak_dikirim: [0, 1], bukan_anak: [] },
    ],
  ] satisfies KasusBeda[])(
    "himpunan beda (%s) → 409 anak_beda, tidak ada yang tertulis",
    (_n, ubah, harap) => {
      const { l, induk, anak } = siap(2);
      const ids = anak.map((a) => a.id);
      const kirim = ubah(ids);
      const sebelum = {
        approval: l.core.db.prepare("SELECT COUNT(*) n FROM approval").get(),
        event: l.core.db.prepare("SELECT COUNT(*) n FROM event").get(),
        seq: l.core.db.prepare("SELECT n FROM seq WHERE prefix = 'APR'").get(),
      };
      const e = galat(() =>
        l.approvals.create(AGENT, {
          task: induk.id,
          jenis: "kontrak",
          kartu: "x",
          ...(kirim ? { anak: kirim.map((task) => ({ task, cakupan: {} })) } : {}),
        }),
      );
      expect(e.kode).toBe("KONFLIK");
      expect(e.detail).toMatchObject({
        aturan: "anak_beda",
        task: induk.id,
        anak_ledger: ids,
        tidak_dikirim: harap.tidak_dikirim.map((i) => ids[i]),
        bukan_anak: harap.bukan_anak,
      });
      expect({
        approval: l.core.db.prepare("SELECT COUNT(*) n FROM approval").get(),
        event: l.core.db.prepare("SELECT COUNT(*) n FROM event").get(),
        seq: l.core.db.prepare("SELECT n FROM seq WHERE prefix = 'APR'").get(),
      }).toEqual(sebelum);
    },
  );

  test("validasi bentuk: anak hanya untuk kontrak, task ganda, cakupan bukan objek/terlalu besar", () => {
    const { l, induk, anak } = siap(1);
    const t = idKe(anak, 0);
    const coba = (body: Record<string, unknown>) =>
      galat(() =>
        l.approvals.create(AGENT, { task: induk.id, kartu: "x", jenis: "kontrak", ...body }),
      ).kode;
    expect(coba({ jenis: "spec", anak: [{ task: t, cakupan: {} }] })).toBe("VALIDASI");
    expect(
      coba({
        anak: [
          { task: t, cakupan: {} },
          { task: t, cakupan: {} },
        ],
      }),
    ).toBe("VALIDASI");
    expect(coba({ anak: [{ task: t, cakupan: "src/**" }] })).toBe("VALIDASI");
    expect(coba({ anak: [{ task: t }] })).toBe("VALIDASI");
    expect(coba({ anak: [{ task: t, cakupan: { x: "a".repeat(9000) } }] })).toBe("VALIDASI");
  });

  test("snapshot immutable di DB", () => {
    const { l, kontrakInduk } = siap(1);
    const id = kontrakInduk();
    expect(() => l.core.db.prepare("UPDATE approval SET anak = '[]' WHERE id = ?").run(id)).toThrow(
      /tidak bisa diubah/,
    );
  });
});

describe("aturan 3 dan 6: pewarisan = keanggotaan snapshot efektif", () => {
  test("anak di snapshot yang disetujui masuk build tanpa approval sendiri", () => {
    const { l, anak, setujui, kontrakInduk, anakKeBuild } = siap(2);
    setujui(kontrakInduk());
    anakKeBuild(idKe(anak, 0));
    expect(l.tasks.get(idKe(anak, 0)).status).toBe("build");
    expect(l.tasks.faktaGerbang(idKe(anak, 1)).setuju).toEqual({ spec: true, kontrak: true });
  });

  test("selama kontrak induk menunggu, anak anggota ikut blocked dengan alasan warisan", () => {
    const { l, induk, anak, kontrakInduk, setujui } = siap(1);
    const k = kontrakInduk();
    expect(l.tasks.get(idKe(anak, 0))).toMatchObject({
      status: "blocked",
      alasan_blocked: [`${k} (kontrak, warisan ${induk.id}) menunggu keputusan`],
    });
    setujui(k);
    expect(l.tasks.get(idKe(anak, 0)).status).toBe("spec");
  });

  test("anak dibuat di sela (sesudah approval kontrak induk) tidak mewarisi", () => {
    const { l, project, induk, setujui, kontrakInduk, ke } = siap(1);
    setujui(kontrakInduk());
    const sela = l.tasks.create(AGENT, { project: project.id, judul: "Sela", induk: induk.id });
    // Tidak ikut blocked oleh approval induk, tetapi juga tidak mewarisi.
    expect(l.tasks.get(sela.id).status).toBe("spec");
    expect(l.tasks.faktaGerbang(sela.id).setuju).toEqual({ spec: false, kontrak: false });
    ke(sela.id, "desain");
    ke(sela.id, "kontrak");
    const e = galat(() => ke(sela.id, "build"));
    expect(e.kode).toBe("GERBANG");
    expect(e.detail).toEqual({ approval_kurang: ["spec", "kontrak"] });
  });

  test("anak dibuat di sela antara pembuatan dan keputusan approval kontrak juga tidak mewarisi", () => {
    const { l, project, induk, setujui, kontrakInduk } = siap(1);
    const k = kontrakInduk();
    const sela = l.tasks.create(AGENT, { project: project.id, judul: "Sela", induk: induk.id });
    setujui(k);
    expect(l.tasks.faktaGerbang(sela.id).setuju).toEqual({ spec: false, kontrak: false });
  });

  test("snapshot baru yang mencakup anak sela: setelah disetujui, anak sela mewarisi", () => {
    const { l, project, induk, setujui, kontrakInduk } = siap(1);
    setujui(kontrakInduk());
    const sela = l.tasks.create(AGENT, { project: project.id, judul: "Sela", induk: induk.id });
    setujui(kontrakInduk());
    expect(l.tasks.faktaGerbang(sela.id).setuju).toEqual({ spec: true, kontrak: true });
  });
});

describe("aturan 5: anak mundur → warisan dicabut permanen", () => {
  test("mundur dari build ke kontrak mencabut warisan; tidak kembali walau snapshot baru disetujui", () => {
    const { l, induk, anak, setujui, kontrakInduk, anakKeBuild, ke } = siap(1);
    const a = idKe(anak, 0);
    setujui(kontrakInduk());
    anakKeBuild(a);
    ke(a, "kontrak");
    expect(l.tasks.get(a)).toMatchObject({ status: "kontrak", warisan_dicabut: true });
    const ev = events(l, "task.warisan_dicabut");
    expect(ev.map((e) => [e.rujukan, JSON.parse(e.data)])).toEqual([
      [a, { induk: induk.id, ke: "kontrak" }],
    ]);
    // Anak tetap tercantum di snapshot baru (himpunan = DB), tetapi tidak mewarisi lagi.
    setujui(kontrakInduk());
    expect(l.tasks.faktaGerbang(a).setuju).toEqual({ spec: false, kontrak: false });
    expect(galat(() => ke(a, "build")).kode).toBe("GERBANG");
    // Butuh spec + kontrak sendiri.
    setujui(l.approvals.create(AGENT, { task: a, jenis: "spec", kartu: "x" }).id);
    setujui(l.approvals.create(AGENT, { task: a, jenis: "kontrak", kartu: "x" }).id);
    ke(a, "build");
    expect(l.tasks.get(a).status).toBe("build");
  });

  test("tidak bisa dikembalikan, juga lewat SQL langsung", () => {
    const { l, anak, ke } = siap(1);
    const a = idKe(anak, 0);
    ke(a, "desain");
    ke(a, "spec");
    expect(l.tasks.get(a).warisan_dicabut).toBe(true);
    expect(() =>
      l.core.db.prepare("UPDATE task SET warisan_dicabut = 0 WHERE id = ?").run(a),
    ).toThrow(/permanen/);
  });

  test("mundur review → build tidak mencabut warisan; task tanpa induk tidak pernah dicabut", () => {
    const { l, project, anak, setujui, kontrakInduk, anakKeBuild, ke } = siap(1);
    const a = idKe(anak, 0);
    setujui(kontrakInduk());
    anakKeBuild(a);
    ke(a, "review");
    ke(a, "build");
    expect(l.tasks.get(a)).toMatchObject({ status: "build", warisan_dicabut: false });
    const t = l.tasks.create(AGENT, { project: project.id, judul: "Tunggal" });
    ke(t.id, "desain");
    ke(t.id, "spec");
    expect(l.tasks.get(t.id).warisan_dicabut).toBe(false);
    expect(events(l, "task.warisan_dicabut")).toEqual([]);
  });
});

describe("aturan 8: rekonsiliasi menurun", () => {
  test("approval kontrak induk baru (snapshot baru, menunggu) → anak di build blocked; setuju → dibuka", () => {
    const { l, induk, anak, setujui, kontrakInduk, anakKeBuild } = siap(2);
    setujui(kontrakInduk());
    anakKeBuild(idKe(anak, 0));
    const baru = kontrakInduk();
    for (const a of anak) {
      expect(l.tasks.get(a.id).alasan_blocked).toEqual([
        `${baru} (kontrak, warisan ${induk.id}) menunggu keputusan`,
      ]);
    }
    expect(l.tasks.get(idKe(anak, 0)).resume_status).toBe("build");
    setujui(baru);
    expect(l.tasks.get(idKe(anak, 0)).status).toBe("build");
    expect(l.tasks.get(idKe(anak, 1)).status).toBe("spec");
  });

  test("anak yang tidak ada di snapshot baru → blocked (tak lagi mewarisi)", () => {
    const { l, induk, anak, setujui, kontrakInduk, anakKeBuild } = siap(2);
    setujui(kontrakInduk());
    anakKeBuild(idKe(anak, 0));
    // Snapshot baru tanpa anak[0]. Lewat API mustahil (himpunan wajib = DB); disisipkan langsung
    // untuk menguji aturan rekonsiliasi terhadap snapshot apa pun.
    l.core.tx(() => {
      const id = l.core.nextId("APR");
      l.core.db
        .prepare(
          `INSERT INTO approval (id, project, task, jenis, kartu, status, keputusan, dibuat, anak)
           VALUES (?, ?, ?, 'kontrak', '"x"', 'decided', 'setuju', ?, ?)`,
        )
        .run(
          id,
          induk.project,
          induk.id,
          l.core.waktu(),
          JSON.stringify([{ task: idKe(anak, 1), judul: "Anak 2", cakupan: {} }]),
        );
      l.tasks.rekonsiliasi(SYSTEM, induk.id);
    });
    expect(l.tasks.get(idKe(anak, 0))).toMatchObject({
      status: "blocked",
      resume_status: "build",
      alasan_blocked: [
        `tidak ada approval spec efektif (warisan ${induk.id} tidak berlaku)`,
        `tidak ada approval kontrak efektif (warisan ${induk.id} tidak berlaku)`,
      ],
    });
    expect(l.tasks.faktaGerbang(idKe(anak, 1)).setuju).toEqual({ spec: true, kontrak: true });
  });

  test("approval kontrak induk ditolak → anak blocked; spec induk baru menunggu → anak blocked", () => {
    const { l, induk, anak, setujui, tolak, spec, kontrakInduk, anakKeBuild } = siap(1);
    const a = idKe(anak, 0);
    setujui(kontrakInduk());
    anakKeBuild(a);
    const k2 = kontrakInduk();
    tolak(k2);
    expect(l.tasks.get(a).alasan_blocked).toEqual([`${k2} (kontrak, warisan ${induk.id}) ditolak`]);
    setujui(kontrakInduk());
    expect(l.tasks.get(a).status).toBe("build");
    const s2 = spec(induk.id);
    expect(l.tasks.get(a).alasan_blocked).toEqual([
      `${s2} (spec, warisan ${induk.id}) menunggu keputusan`,
    ]);
  });

  test("induk mundur (approval dibatalkan) → anak di build blocked, anak di spec tetap", () => {
    const { l, induk, anak, setujui, kontrakInduk, anakKeBuild, ke } = siap(2);
    setujui(kontrakInduk());
    anakKeBuild(idKe(anak, 0));
    ke(induk.id, "desain");
    expect(l.tasks.get(idKe(anak, 0))).toMatchObject({
      status: "blocked",
      alasan_blocked: [
        `tidak ada approval spec efektif (warisan ${induk.id} tidak berlaku)`,
        `tidak ada approval kontrak efektif (warisan ${induk.id} tidak berlaku)`,
      ],
    });
    expect(l.tasks.get(idKe(anak, 1)).status).toBe("spec");
    expect(l.tasks.faktaGerbang(idKe(anak, 1)).setuju).toEqual({ spec: false, kontrak: false });
  });
});

describe("aturan 7: approval sendiri mengalahkan warisan", () => {
  test("kontrak sendiri disetujui menggantikan kontrak induk yang menunggu", () => {
    const { l, induk, anak, setujui, kontrakInduk } = siap(1);
    const a = idKe(anak, 0);
    const k = kontrakInduk();
    expect(l.tasks.get(a).alasan_blocked).toEqual([
      `${k} (kontrak, warisan ${induk.id}) menunggu keputusan`,
    ]);
    setujui(l.approvals.create(AGENT, { task: a, jenis: "kontrak", kartu: "kontrak anak" }).id);
    expect(l.tasks.get(a).status).toBe("spec");
    // spec tetap warisan (induk setuju), kontrak milik sendiri.
    expect(l.tasks.faktaGerbang(a).setuju).toEqual({ spec: true, kontrak: true });
  });

  test("spec sendiri ditolak mengalahkan spec induk yang disetujui", () => {
    const { l, anak, setujui, tolak, kontrakInduk } = siap(1);
    const a = idKe(anak, 0);
    setujui(kontrakInduk());
    const s = l.approvals.create(AGENT, { task: a, jenis: "spec", kartu: "x" }).id;
    tolak(s);
    expect(l.tasks.get(a).alasan_blocked).toEqual([`${s} (spec) ditolak`]);
    expect(l.tasks.faktaGerbang(a).setuju).toEqual({ spec: false, kontrak: true });
  });
});

describe("aturan 4: urutan dari nomor ID, bukan jam dinding", () => {
  test("approval kontrak baru dengan `dibuat` mundur tetap yang terakhir", () => {
    const { l, jam, induk, anak, setujui, kontrakInduk } = siap(1);
    const k1 = kontrakInduk();
    setujui(k1);
    jam.maju(-3600_000); // NTP mundur
    const k2 = kontrakInduk();
    expect(l.approvals.get(k2).dibuat < l.approvals.get(k1).dibuat).toBe(true);
    expect(l.tasks.get(idKe(anak, 0)).alasan_blocked).toEqual([
      `${k2} (kontrak, warisan ${induk.id}) menunggu keputusan`,
    ]);
  });

  test("`dibuat` seri: anak sela berjam sama dengan approval tetap tidak mewarisi; APR-10 > APR-9", () => {
    const { l, project, induk, setujui, kontrakInduk } = siap(0);
    // Dorong nomor APR melewati 9 agar urutan string ("APR-10" < "APR-9") berbeda dari nomor.
    while (l.core.nextNumber("APR") < 8);
    const a1 = l.tasks.create(AGENT, { project: project.id, judul: "A1", induk: induk.id });
    const k9 = kontrakInduk();
    expect(k9).toBe("APR-9");
    setujui(k9);
    const sela = l.tasks.create(AGENT, { project: project.id, judul: "Sela", induk: induk.id });
    // Semua task dan approval berjam sama (jam palsu tidak maju): hanya ID yang membedakan.
    expect(l.tasks.get(sela.id).dibuat).toBe(l.approvals.get(k9).dibuat);
    expect(l.tasks.faktaGerbang(sela.id).setuju).toEqual({ spec: false, kontrak: false });
    expect(l.tasks.faktaGerbang(a1.id).setuju).toEqual({ spec: true, kontrak: true });
    const k10 = kontrakInduk();
    expect(k10).toBe("APR-10");
    expect(new Set(l.approvals.list().map((a) => a.dibuat)).size).toBe(1);
    for (const t of [a1.id, sela.id]) {
      expect(l.tasks.get(t).alasan_blocked).toEqual([
        `${k10} (kontrak, warisan ${induk.id}) menunggu keputusan`,
      ]);
    }
  });
});

describe("peran tidak berubah", () => {
  test("agent tidak bisa memutus approval kontrak induk atau memindah anak ke merged", () => {
    const { l, anak, kontrakInduk, setujui, anakKeBuild, ke } = siap(1);
    const k = kontrakInduk();
    expect(galat(() => l.approvals.decide(AGENT, k, { keputusan: "setuju" })).kode).toBe(
      "TERLARANG",
    );
    setujui(k);
    anakKeBuild(idKe(anak, 0));
    ke(idKe(anak, 0), "review");
    expect(galat(() => ke(idKe(anak, 0), "merged")).kode).toBe("TERLARANG");
    l.tasks.transisi(SYSTEM, idKe(anak, 0), { status: "merged" });
    expect(l.tasks.get(idKe(anak, 0)).status).toBe("merged");
  });
});

describe("HTTP (in-process): field baru aditif", () => {
  const TOKEN = {
    owner: "owner-token-0123456789abcdef0123456789",
    system: "system-token-0123456789abcdef012345678",
    agent: "agent-token-0123456789abcdef0123456789",
  };
  async function minta(
    app: ReturnType<typeof buatApp>,
    peran: keyof typeof TOKEN,
    method: string,
    path: string,
    body?: unknown,
  ) {
    const res = await app.request(path, {
      method,
      headers: { authorization: `Bearer ${TOKEN[peran]}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // biome-ignore lint/suspicious/noExplicitAny: respons uji dibaca bebas
    return { status: res.status, body: (await res.json()) as any };
  }

  test("induk, warisan_dicabut, anak terekspos; anak_beda → 409 KONFLIK", async () => {
    const { l } = ledgerUji();
    const app = buatApp({ ledger: l, token: TOKEN });
    const p = (await minta(app, "agent", "GET", "/ledger/projects")).body[0].id;
    const induk = await minta(app, "agent", "POST", "/ledger/tasks", {
      project: p,
      judul: "Induk",
    });
    expect(induk.status).toBe(201);
    expect(induk.body).toMatchObject({ induk: null, warisan_dicabut: false });
    const anak = await minta(app, "agent", "POST", "/ledger/tasks", {
      project: p,
      judul: "Anak",
      induk: induk.body.id,
    });
    expect(anak.body).toMatchObject({ induk: induk.body.id, warisan_dicabut: false });

    const beda = await minta(app, "agent", "POST", "/ledger/approvals", {
      task: induk.body.id,
      jenis: "kontrak",
      kartu: "x",
      anak: [],
    });
    expect(beda.status).toBe(409);
    expect(beda.body.error).toMatchObject({
      kode: "KONFLIK",
      detail: { aturan: "anak_beda", tidak_dikirim: [anak.body.id] },
    });

    const ok = await minta(app, "agent", "POST", "/ledger/approvals", {
      task: induk.body.id,
      jenis: "kontrak",
      kartu: "x",
      anak: [{ task: anak.body.id, cakupan: CAKUPAN }],
    });
    expect(ok.status).toBe(201);
    const daftar = await minta(app, "agent", "GET", "/ledger/approvals?status=waiting");
    expect(daftar.body[0].anak).toEqual([{ task: anak.body.id, judul: "Anak", cakupan: CAKUPAN }]);
    const t = await minta(app, "agent", "GET", `/ledger/tasks/${anak.body.id}`);
    expect(t.body.status).toBe("blocked");
    const agentDecide = await minta(
      app,
      "agent",
      "POST",
      `/ledger/approvals/${ok.body.id}/decide`,
      { keputusan: "setuju" },
    );
    expect(agentDecide.status).toBe(403);
  });
});

describe("sisa review MC1", () => {
  test("induk dengan MAKS_ANAK anak menolak anak berikutnya (100 lolos, 101 → 422); snapshot 100 tetap bisa", () => {
    const { l, project, induk, setujui, kontrakInduk } = siap(0);
    for (let i = 0; i < MAKS_ANAK; i++) {
      l.tasks.create(AGENT, { project: project.id, judul: `A${i}`, induk: induk.id });
    }
    expect(l.tasks.anak(induk.id)).toHaveLength(100);
    const e = galat(() =>
      l.tasks.create(AGENT, { project: project.id, judul: "A101", induk: induk.id }),
    );
    expect(e.kode).toBe("VALIDASI");
    expect(e.detail).toEqual({ induk: induk.id, maks: 100 });
    const k = kontrakInduk();
    expect(l.approvals.get(k).anak).toHaveLength(100);
    setujui(k);
  });

  test("aturan 7: kontrak sendiri disetujui → kontrak induk baru waiting tidak memblok anak di build", () => {
    const { l, anak, setujui, kontrakInduk, anakKeBuild } = siap(1);
    const a = idKe(anak, 0);
    setujui(kontrakInduk());
    setujui(l.approvals.create(AGENT, { task: a, jenis: "kontrak", kartu: "kontrak anak" }).id);
    anakKeBuild(a);
    kontrakInduk(); // waiting, anak tetap anggota snapshot baru
    expect(l.tasks.get(a)).toMatchObject({ status: "build", alasan_blocked: [] });
  });

  test("approval sensitif induk tidak memengaruhi anak", () => {
    const { l, induk, anak, setujui, kontrakInduk, anakKeBuild } = siap(1);
    const a = idKe(anak, 0);
    setujui(kontrakInduk());
    anakKeBuild(a);
    const s = l.approvals.create(AGENT, { task: induk.id, jenis: "sensitif", kartu: "migrasi" });
    expect(l.tasks.get(induk.id).status).toBe("blocked");
    expect(l.tasks.get(a)).toMatchObject({ status: "build", alasan_blocked: [] });
    l.approvals.decide(OWNER, s.id, { keputusan: "tolak", catatan: "x" });
    expect(l.tasks.get(a).status).toBe("build");
  });
});
