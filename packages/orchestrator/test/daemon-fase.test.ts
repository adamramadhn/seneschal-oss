import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  type Alur,
  alurBaru,
  alurSah,
  FASE_ALUR,
  KODE_TASK_DIBATALKAN,
  MAKS_COBA_ALUR,
  MAKS_PUTARAN_ALUR,
  NAMA_DB_STATUS,
  type PeristiwaAlur,
  RE_KODE_STATUS,
  StatusDaemon,
  transisiAlur,
} from "../src/index.js";
import { dirSementara } from "./penjadwal-bantu.js";

const X = "a".repeat(40);
const Y = "b".repeat(40);
const jalan = (a: Alur, ...p: PeristiwaAlur[]) =>
  p.reduce<Alur>((s, e) => {
    const b = transisiAlur(s, e);
    if (!b) throw new Error(`tak berlaku: ${s.fase} ${e.jenis}`);
    return b;
  }, a);
const kodeDari = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return (e as { kode?: string }).kode;
  }
};

describe("transisiAlur (§3)", () => {
  it("alur bahagia: pekerja → ci → review → pemilik → antre → selesai", () => {
    const a = jalan(
      alurBaru("T-1", "o/r"),
      { jenis: "pr", pr: 7, head: X },
      { jenis: "ci_hijau", head: X },
      { jenis: "putusan", head: X, putusan: "aman" },
      { jenis: "antre" },
      { jenis: "merged" },
    );
    expect(a).toEqual({
      task: "T-1",
      repo: "o/r",
      fase: "selesai",
      putaran: 0,
      head: X,
      pr: 7,
      kode: null,
      coba: 0,
    });
  });

  it("perlu perbaikan / CI gagal → putaran baru (basis head X); putaran 0..3 = 4 sesi pekerja, lalu berhenti", () => {
    let a = jalan(
      alurBaru("T-1", "o/r"),
      { jenis: "pr", pr: 7, head: X },
      { jenis: "ci_gagal", head: X, kode: "CI_GAGAL" },
    );
    expect(a).toMatchObject({ fase: "pekerja", putaran: 1, head: X, kode: "CI:CI_GAGAL" });
    for (let i = 2; i <= MAKS_PUTARAN_ALUR; i++) {
      const h = String(i).repeat(40); // tiap putaran perbaikan = commit baru (#89 N3)
      a = jalan(
        a,
        { jenis: "pr", pr: 7, head: h },
        { jenis: "ci_hijau", head: h },
        { jenis: "putusan", head: h, putusan: "perlu_perbaikan" },
      );
      expect(a).toMatchObject({ fase: "pekerja", putaran: i, kode: "REVIEW:PERLU_PERBAIKAN" });
    }
    a = jalan(
      a,
      { jenis: "pr", pr: 7, head: X },
      { jenis: "ci_hijau", head: X },
      { jenis: "putusan", head: X, putusan: "perlu_perbaikan" },
    );
    expect(a).toMatchObject({ fase: "berhenti", kode: "PUTARAN_HABIS" });
    expect(transisiAlur(a, { jenis: "pr", pr: 7, head: X })).toBeNull(); // terminal
  });

  it("#90 N1: ci_hijau/ci_gagal/putusan TANPA head / head bukan SHA → null (wajib dari sumber)", () => {
    const ci = jalan(alurBaru("T-1", "o/r"), { jenis: "pr", pr: 7, head: X });
    const rv = jalan(ci, { jenis: "ci_hijau", head: X });
    for (const [a, p] of [
      [ci, { jenis: "ci_hijau" }],
      [ci, { jenis: "ci_gagal", kode: "CI_GAGAL" }],
      [ci, { jenis: "ci_hijau", head: "x" }],
      [ci, { jenis: "ci_hijau", head: 7 }],
      [rv, { jenis: "putusan", putusan: "aman" }],
      [rv, { jenis: "putusan", head: null, putusan: "aman" }],
    ] as const)
      expect(transisiAlur(a, p as never)).toBeNull();
  });

  it("#90 N2: bentuk peristiwa divalidasi — kunci kurang/lebih, tipe salah → null", () => {
    const a = alurBaru("T-1", "o/r");
    for (const p of [
      { jenis: "pr", pr: 7 },
      { jenis: "pr", pr: "7", head: X },
      { jenis: "pr", pr: 7, head: X, ekstra: 1 },
      { jenis: "pekerja_gagal" },
      { jenis: "pekerja_gagal", kode: "X", head: X },
      [],
      "pr",
    ])
      expect(transisiAlur(a, p as never)).toBeNull();
  });

  it("#90 N3: putaran perbaikan dengan head SAMA (tanpa commit baru) → berhenti HEAD_SAMA", () => {
    const p1 = jalan(
      alurBaru("T-1", "o/r"),
      { jenis: "pr", pr: 7, head: X },
      { jenis: "ci_gagal", head: X, kode: "CI_GAGAL" },
    );
    expect(p1).toMatchObject({ fase: "pekerja", putaran: 1, head: X });
    expect(transisiAlur(p1, { jenis: "pr", pr: 7, head: X })).toMatchObject({
      fase: "berhenti",
      kode: "HEAD_SAMA",
    });
    expect(transisiAlur(p1, { jenis: "pr", pr: 7, head: Y })).toMatchObject({
      fase: "ci",
      head: Y,
    });
  });

  it("#90: gagal_permanen dari setiap fase non-terminal → berhenti dengan kodenya; terminal/antre tak berlaku", () => {
    const ci = jalan(alurBaru("T-1", "o/r"), { jenis: "pr", pr: 7, head: X });
    const rv = jalan(ci, { jenis: "ci_hijau", head: X });
    const pm = jalan(rv, { jenis: "putusan", head: X, putusan: "aman" });
    for (const a of [alurBaru("T-1", "o/r"), ci, rv, pm])
      expect(transisiAlur(a, { jenis: "gagal_permanen", kode: "APPROVAL_DITOLAK" })).toMatchObject({
        fase: "berhenti",
        kode: "APPROVAL_DITOLAK",
      });
    const antre = jalan(pm, { jenis: "antre" });
    expect(transisiAlur(antre, { jenis: "gagal_permanen", kode: "X" })).toBeNull();
  });

  it("#90 S2: pulih — baca CI berhasil sesudah galat baca CI mereset coba; selain galat CI tak berlaku", () => {
    const ci = jalan(alurBaru("T-1", "o/r"), { jenis: "pr", pr: 7, head: X });
    const g1 = jalan(ci, { jenis: "galat_sementara", kode: "CI:MASUKAN_TIDAK_VALID" });
    expect(g1).toMatchObject({ coba: 1 });
    expect(transisiAlur(g1, { jenis: "pulih" })).toMatchObject({ fase: "ci", coba: 0, kode: null });
    expect(transisiAlur(ci, { jenis: "pulih" })).toBeNull(); // coba 0: tak ada yang dipulihkan
    const pm = jalan(
      ci,
      { jenis: "ci_hijau", head: X },
      { jenis: "putusan", head: X, putusan: "aman" },
    );
    const g2 = jalan(pm, { jenis: "galat_sementara", kode: "CAIRN_GAGAL" });
    expect(transisiAlur(g2, { jenis: "pulih" })).toBeNull(); // bukan galat baca CI
  });

  it("#89 C2: putusan `tolak` → berhenti REVIEW:TOLAK (lapor pemilik), bukan putaran perbaikan", () => {
    const r = jalan(
      alurBaru("T-1", "o/r"),
      { jenis: "pr", pr: 7, head: X },
      { jenis: "ci_hijau", head: X },
    );
    expect(transisiAlur(r, { jenis: "putusan", head: X, putusan: "tolak" })).toMatchObject({
      fase: "berhenti",
      putaran: 0,
      kode: "REVIEW:TOLAK",
    });
  });

  it("#89 S3: hasil CI/putusan untuk head LAIN (basi) tak berlaku", () => {
    const ci = jalan(alurBaru("T-1", "o/r"), { jenis: "pr", pr: 7, head: X });
    expect(transisiAlur(ci, { jenis: "ci_hijau", head: Y })).toBeNull();
    expect(transisiAlur(ci, { jenis: "ci_gagal", head: Y, kode: "CI_GAGAL" })).toBeNull();
    const rv = jalan(ci, { jenis: "ci_hijau", head: X });
    expect(transisiAlur(rv, { jenis: "putusan", head: Y, putusan: "aman" })).toBeNull();
    expect(transisiAlur(rv, { jenis: "putusan", head: X, putusan: "aman" })).toMatchObject({
      fase: "pemilik",
    });
  });

  it("#89 S1: kode berawalan dipotong 128 (CI: maupun HALTED:)", () => {
    const panjang = "K".repeat(128);
    const ci = jalan(alurBaru("T-1", "o/r"), { jenis: "pr", pr: 7, head: X });
    expect(transisiAlur(ci, { jenis: "ci_gagal", head: X, kode: panjang })?.kode).toHaveLength(128);
    const antre = jalan(
      ci,
      { jenis: "ci_hijau", head: X },
      { jenis: "putusan", head: X, putusan: "aman" },
      { jenis: "antre" },
    );
    expect(transisiAlur(antre, { jenis: "halted", kode: panjang })?.kode).toHaveLength(128);
  });

  it("task dibatalkan di Cairn: setiap fase non-terminal → berhenti TASK_DIBATALKAN; terminal tak berlaku", () => {
    expect(KODE_TASK_DIBATALKAN).toMatch(RE_KODE_STATUS);
    const ci = jalan(alurBaru("T-1", "o/r"), { jenis: "pr", pr: 7, head: X });
    const rv = jalan(ci, { jenis: "ci_hijau", head: X });
    const pm = jalan(rv, { jenis: "putusan", head: X, putusan: "aman" });
    const antre = jalan(pm, { jenis: "antre" });
    for (const a of [alurBaru("T-1", "o/r"), ci, rv, pm, antre]) {
      const b = transisiAlur(a, { jenis: "dibatalkan" });
      expect(b).toMatchObject({ fase: "berhenti", kode: KODE_TASK_DIBATALKAN, coba: 0 });
      // Sesudahnya tak ada peristiwa yang berlaku (sesi yang selesai belakangan tak melanjutkan alur).
      for (const p of [
        { jenis: "pr", pr: 7, head: Y },
        { jenis: "ci_hijau", head: X },
        { jenis: "merged" },
        { jenis: "dibatalkan" },
      ] as PeristiwaAlur[])
        expect(transisiAlur(b as Alur, p)).toBeNull();
    }
    const selesai = jalan(antre, { jenis: "merged" });
    expect(transisiAlur(selesai, { jenis: "dibatalkan" })).toBeNull();
    // Bentuk: kunci lebih → tak sah.
    expect(transisiAlur(ci, { jenis: "dibatalkan", kode: "X" } as never)).toBeNull();
  });

  it("#89 S1 (properti): setiap hasil non-null transisiAlur dari setiap fase lolos alurSah + pola kode status", () => {
    const peristiwa: PeristiwaAlur[] = [
      { jenis: "pr", pr: 7, head: X },
      { jenis: "pr", pr: 8, head: Y },
      { jenis: "pekerja_gagal", kode: "BATAS_WAKTU" },
      { jenis: "ci_hijau", head: X },
      { jenis: "ci_gagal", head: X, kode: "K".repeat(128) },
      { jenis: "putusan", head: X, putusan: "aman" },
      { jenis: "putusan", head: X, putusan: "perlu_perbaikan" },
      { jenis: "putusan", head: X, putusan: "tolak" },
      { jenis: "review_gagal", kode: "SPAWN_GAGAL:SLOT_AKTIF" },
      { jenis: "antre" },
      { jenis: "ditolak_pemilik" },
      { jenis: "pasca_gagal", kode: "SENSITIF_BERKAS_BEDA" },
      { jenis: "merged" },
      { jenis: "halted", kode: "Z".repeat(128) },
      { jenis: "galat_sementara", kode: "CI:MASUKAN_TIDAK_VALID" },
      { jenis: "review_ulang" },
      { jenis: "pasca_perbaikan", kode: "P".repeat(128) },
      { jenis: "gagal_permanen", kode: "KELUARAN_SHA_BEDA" },
      { jenis: "pulih" },
      { jenis: "dibatalkan" },
    ];
    let n = 0;
    for (const fase of FASE_ALUR)
      for (const putaran of [0, MAKS_PUTARAN_ALUR])
        for (const coba of [0, MAKS_COBA_ALUR - 1])
          for (const pr of [null, 7])
            for (const p of peristiwa) {
              const a: Alur = {
                ...alurBaru("T-1", "o/r"),
                fase,
                putaran,
                coba,
                pr,
                head: pr ? X : null,
              };
              const b = transisiAlur(a, p);
              if (!b) continue;
              n++;
              expect(alurSah(b), JSON.stringify([a, p, b])).toBe(true);
              if (b.kode !== null) expect(b.kode).toMatch(RE_KODE_STATUS);
              expect(b.putaran).toBeGreaterThanOrEqual(a.putaran); // tak pernah mundur
              if (a.pr !== null) expect(b.pr).toBe(a.pr); // PR tak berganti diam-diam
            }
    expect(n).toBeGreaterThan(20);
  });

  it("kegagalan infrastruktur berturut-turut → berhenti sesudah MAKS_COBA (3, #89 S4); PR lain → PR_BEDA", () => {
    expect(MAKS_COBA_ALUR).toBe(3);
    let a = alurBaru("T-1", "o/r");
    for (let i = 1; i < MAKS_COBA_ALUR; i++)
      a = jalan(a, { jenis: "pekerja_gagal", kode: "BATAS_WAKTU" });
    expect(a).toMatchObject({ fase: "pekerja", coba: MAKS_COBA_ALUR - 1 });
    expect(jalan(a, { jenis: "pekerja_gagal", kode: "BATAS_WAKTU" })).toMatchObject({
      fase: "berhenti",
      kode: "BATAS_WAKTU",
    });
    const b = jalan(
      alurBaru("T-1", "o/r"),
      { jenis: "pr", pr: 7, head: X },
      { jenis: "ci_gagal", head: X, kode: "X" },
    );
    expect(jalan(b, { jenis: "pr", pr: 8, head: Y })).toMatchObject({
      fase: "berhenti",
      kode: "PR_BEDA",
    });
  });

  it("#81: galat_sementara (CI tak terbaca / pasca sementara) ulang terbatas; review_ulang; pasca_perbaikan", () => {
    const ci = jalan(alurBaru("T-1", "o/r"), { jenis: "pr", pr: 7, head: X });
    // W2: galat CI tak menghabiskan putaran pekerja; berhenti sesudah MAKS_COBA.
    let c = ci;
    for (let i = 1; i < MAKS_COBA_ALUR; i++)
      c = jalan(c, { jenis: "galat_sementara", kode: "CI:MASUKAN_TIDAK_VALID" });
    expect(c).toMatchObject({ fase: "ci", putaran: 0, coba: MAKS_COBA_ALUR - 1 });
    expect(jalan(c, { jenis: "galat_sementara", kode: "CI:MASUKAN_TIDAK_VALID" })).toMatchObject({
      fase: "berhenti",
      kode: "CI:MASUKAN_TIDAK_VALID",
    });
    const p = jalan(
      ci,
      { jenis: "ci_hijau", head: X },
      { jenis: "putusan", head: X, putusan: "aman" },
    );
    expect(jalan(p, { jenis: "galat_sementara", kode: "CAIRN_GAGAL" })).toMatchObject({
      fase: "pemilik",
      coba: 1,
    });
    // W1: review basi → kembali ke review (putaran sama).
    expect(jalan(p, { jenis: "review_ulang" })).toMatchObject({
      fase: "review",
      putaran: 0,
      kode: "REVIEW_BASI",
      coba: 0,
    });
    // S3: butir gerbang yang bisa diperbaiki pekerja → putaran perbaikan dengan basis head X.
    expect(
      jalan(p, { jenis: "pasca_perbaikan", kode: "PENERIMAAN:PENERIMAAN_TAK_DINAMAI:KP-1" }),
    ).toMatchObject({
      fase: "pekerja",
      putaran: 1,
      head: X,
      kode: "GERBANG:PENERIMAAN:PENERIMAAN_TAK_DINAMAI:KP-1",
    });
    // Kode hasil transisi baru lolos validasi kode status (tersimpan di tabel alur).
    for (const e of [
      { jenis: "review_ulang" },
      { jenis: "galat_sementara", kode: "CI:MASUKAN_TIDAK_VALID" },
      { jenis: "pasca_perbaikan", kode: "CAKUPAN:CAKUPAN_KELUAR" },
    ] as PeristiwaAlur[])
      expect(transisiAlur(p, e)?.kode).toMatch(/^[A-Z0-9_:.-]{1,128}$/);
    // Di fase lain tak berlaku.
    expect(transisiAlur(ci, { jenis: "review_ulang" })).toBeNull();
    expect(transisiAlur(ci, { jenis: "pasca_perbaikan", kode: "X" })).toBeNull();
  });

  it("pemilik menolak / pasca gagal / halted → berhenti dengan kode", () => {
    const p = jalan(
      alurBaru("T-1", "o/r"),
      { jenis: "pr", pr: 7, head: X },
      { jenis: "ci_hijau", head: X },
      { jenis: "putusan", head: X, putusan: "aman" },
    );
    expect(jalan(p, { jenis: "ditolak_pemilik" })).toMatchObject({
      fase: "berhenti",
      kode: "SENSITIF_DITOLAK",
    });
    expect(jalan(p, { jenis: "pasca_gagal", kode: "SENSITIF_BUKAN_SYSTEM" })).toMatchObject({
      kode: "SENSITIF_BUKAN_SYSTEM",
    });
    expect(
      jalan(p, { jenis: "antre" }, { jenis: "halted", kode: "UPDATE_MERGE_KONFLIK" }),
    ).toMatchObject({
      fase: "berhenti",
      kode: "HALTED:UPDATE_MERGE_KONFLIK",
    });
  });

  it.each([
    ["peristiwa di fase salah", alurBaru("T-1", "o/r"), { jenis: "ci_hijau", head: X }],
    ["head bukan SHA", alurBaru("T-1", "o/r"), { jenis: "pr", pr: 7, head: "x" }],
    ["pr 0", alurBaru("T-1", "o/r"), { jenis: "pr", pr: 0, head: X }],
    ["kode teks bebas", alurBaru("T-1", "o/r"), { jenis: "pekerja_gagal", kode: "a b\\n" }],
    ["kode huruf kecil (#89 S1)", alurBaru("T-1", "o/r"), { jenis: "pekerja_gagal", kode: "abc" }],
    ["kode bukan string (#89 S1)", alurBaru("T-1", "o/r"), { jenis: "pekerja_gagal", kode: 123 }],
    ["jenis tak dikenal", alurBaru("T-1", "o/r"), { jenis: "__proto__" }],
    [
      "putusan ngawur",
      { ...alurBaru("T-1", "o/r"), fase: "review", head: X },
      { jenis: "putusan", head: X, putusan: "ok" },
    ],
    // #89 C4: alur masukan tak sah.
    [
      "putaran NaN",
      { ...alurBaru("T-1", "o/r"), putaran: Number.NaN },
      { jenis: "pekerja_gagal", kode: "X" },
    ],
    ["coba -1", { ...alurBaru("T-1", "o/r"), coba: -1 }, { jenis: "pekerja_gagal", kode: "X" }],
    ["fase asing", { ...alurBaru("T-1", "o/r"), fase: "x" }, { jenis: "pekerja_gagal", kode: "X" }],
    ["alur null", null, { jenis: "pekerja_gagal", kode: "X" }],
  ])("%s → null (tak menebak)", (_n, a, p) => {
    expect(transisiAlur(a as Alur, p as never)).toBeNull();
  });
});

describe("StatusDaemon: alur", () => {
  it("mulaiAlur idempoten, urut masuk; terapkanAlur menghitung transisi sendiri; repo lain → STATUS_KONFLIK", () => {
    let t = 0;
    const s = StatusDaemon.memori(() => ++t);
    expect(s.mulaiAlur("T-2", "o/r")).toBe(true);
    expect(s.mulaiAlur("T-1", "o/r")).toBe(true);
    expect(s.mulaiAlur("T-2", "o/r")).toBe(false);
    // #89 C1: task yang sama untuk repo lain = konflik, bukan `false` diam-diam.
    expect(kodeDari(() => s.mulaiAlur("T-2", "o/lain"))).toBe("STATUS_KONFLIK");
    expect(s.daftarAlur("pekerja").map((a) => a.task)).toEqual(["T-2", "T-1"]);
    const h = s.terapkanAlur("T-1", { jenis: "pr", pr: 7, head: X });
    expect(h?.baru).toMatchObject({ fase: "ci", pr: 7, head: X });
    expect(s.alur("T-1")).toMatchObject({ fase: "ci", pr: 7, head: X });
    // Peristiwa tak berlaku di fase itu → null, status tak berubah.
    expect(s.terapkanAlur("T-1", { jenis: "merged" })).toBeNull();
    expect(s.alur("T-1")).toMatchObject({ fase: "ci" });
    expect(kodeDari(() => s.terapkanAlur("T-9", { jenis: "merged" }))).toBe("STATUS_KONFLIK");
    expect(s.daftarAlur("ci").map((a) => a.task)).toEqual(["T-1"]);
    expect(() => s.daftarAlur("ngawur" as never)).toThrow();
  });

  it("#89 W1: transisi tak sah tak bisa ditulis — terminal tak bergerak, putaran tak mundur, PR tak berganti", () => {
    const s = StatusDaemon.memori();
    s.mulaiAlur("T-1", "o/r");
    s.terapkanAlur("T-1", { jenis: "pr", pr: 7, head: X });
    s.terapkanAlur("T-1", { jenis: "ci_gagal", head: X, kode: "CI_GAGAL" }); // putaran 1
    // PoC lama (berhenti → pekerja putaran 0 tanpa pr/head; ci → berhenti putaran 3): tak ada lagi jalur
    // yang menulis `baru` bebas dari pemanggil.
    expect("simpanAlur" in s).toBe(false);
    s.terapkanAlur("T-1", { jenis: "pr", pr: 8, head: Y }); // PR lain → berhenti PR_BEDA
    expect(s.alur("T-1")).toMatchObject({ fase: "berhenti", kode: "PR_BEDA", putaran: 1, pr: 7 });
    for (const p of [
      { jenis: "pr", pr: 7, head: X },
      { jenis: "pekerja_gagal", kode: "X" },
      { jenis: "merged" },
    ] as PeristiwaAlur[])
      expect(s.terapkanAlur("T-1", p)).toBeNull();
    expect(s.alur("T-1")).toMatchObject({ fase: "berhenti", putaran: 1, pr: 7, head: X });
  });

  it("#89 W1/S3: baris diubah penulis lain di sela (head) → hasil untuk head lama tak berlaku", () => {
    const d = dirSementara();
    const s = StatusDaemon.buka(d);
    s.mulaiAlur("T-1", "o/r");
    s.terapkanAlur("T-1", { jenis: "pr", pr: 7, head: X });
    const lain = new DatabaseSync(join(d, NAMA_DB_STATUS));
    lain.exec(`UPDATE alur SET head = '${Y}' WHERE task = 'T-1'`);
    lain.close();
    expect(s.terapkanAlur("T-1", { jenis: "ci_hijau", head: X })).toBeNull();
    expect(s.terapkanAlur("T-1", { jenis: "ci_hijau", head: Y })?.baru).toMatchObject({
      fase: "review",
      head: Y,
    });
    s.tutup();
  });

  it("#89 S2: DB v1 lama tanpa tabel alur → STATUS_VERSI_TAK_DIKENAL (bukan STATUS_SQL_GAGAL tiap siklus)", () => {
    const d = dirSementara();
    StatusDaemon.buka(d).tutup();
    const db = new DatabaseSync(join(d, NAMA_DB_STATUS));
    db.exec("DROP TABLE alur");
    db.close();
    expect(kodeDari(() => StatusDaemon.buka(d))).toBe("STATUS_VERSI_TAK_DIKENAL");
  });
});
