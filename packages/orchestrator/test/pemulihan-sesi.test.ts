import { appendFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bacaStream,
  type HasilGiliran,
  type JejakGiliran,
  type JejakSelesai,
  jejakDariHasil,
  jejakDariStream,
  type PelaksanaSystemctl,
  putuskanGiliranBerikut,
  type RingkasanStream,
} from "../src/index.js";
import { periksaUnitBerhentiDengan } from "../src/pemulihan/unit.js";
import { UUID_A } from "./helpers.js";
import { dirSementara, hapusDirSementara } from "./sementara.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

const LAIN = "11111111-1111-4111-8111-111111111111";
/** systemd palsu: kedua unit sesi inactive, tanpa cgroup → bukti ber-merek asli (M5a3-4). */
const systemdBerhenti: PelaksanaSystemctl = async () => ({
  kode: 0,
  stdout: "ActiveState=inactive\nControlGroup=\n",
});
const buktiUntuk = async (id: string) => {
  const h = await periksaUnitBerhentiDengan("p1", id, { jalankan: systemdBerhenti });
  if (!h.berhenti) throw new Error("bukti tak terbentuk");
  return h.bukti;
};
const BUKTI = await buktiUntuk(UUID_A);
const BUKTI_LAIN = await buktiUntuk(LAIN);
const putuskan = (jejak: readonly JejakGiliran[]) => putuskanGiliranBerikut(UUID_A, jejak, BUKTI);
const selesai = (o: Partial<JejakSelesai> = {}): JejakSelesai => ({
  tahap: "selesai",
  kode: null,
  sesiStream: UUID_A,
  subtype: "success",
  isError: false,
  jumlahHasil: 1,
  terpotong: false,
  sesiTidakCocok: false,
  ...o,
});
const MULAI: JejakGiliran = { tahap: "mulai" };
const LANJUT = { jenis: "lanjut", sesiId: UUID_A };
const ulang = (alasan: string) => ({ jenis: "ulang", alasan });

afterAll(hapusDirSementara);

describe("putuskanGiliranBerikut (M5a3, P3/P4): --session-id hanya sekali, --resume hanya bila bersih", () => {
  const tabel: [string, JejakGiliran[], Apa][] = [
    ["belum ada giliran → sesi baru dengan id itu", [], { jenis: "baru", sesiId: UUID_A }],
    ["giliran sukses → lanjut (--resume)", [MULAI, selesai()], LANJUT],
    ["dua giliran sukses → lanjut", [MULAI, selesai(), MULAI, selesai()], LANJUT],
    [
      "P4: crash sesudah mulai, hasil tak pernah dibaca → ulang (id TIDAK dipakai ulang)",
      [MULAI],
      ulang("GILIRAN_TERPUTUS"),
    ],
    [
      "giliran lama sukses tetapi giliran terakhir terputus → ulang",
      [MULAI, selesai(), MULAI],
      ulang("GILIRAN_TERPUTUS"),
    ],
    ...(
      [
        "HASIL_GANDA",
        "SESI_TIDAK_COCOK",
        "PENULIS_TERSISA",
        "STREAM_TERPOTONG",
        "BERKAS_STREAM_TIDAK_VALID",
        "BARIS_TERLALU_PANJANG",
      ] as const
    ).map((kode): [string, JejakGiliran[], Apa] => [
      `stream tercemar ${kode} → ulang`,
      [MULAI, selesai({ kode })],
      ulang("STREAM_TERCEMAR"),
    ]),
    // review #85 S-1: kode null tetapi ringkasan tercemar tetap ulang (tak bergantung pada kode saja).
    ...(
      [
        ["jumlahHasil 2", { jumlahHasil: 2 }],
        ["terpotong", { terpotong: true }],
        ["sesiTidakCocok", { sesiTidakCocok: true }],
      ] as [string, Partial<JejakSelesai>][]
    ).map(([n, o]): [string, JejakGiliran[], Apa] => [
      `S-1: kode null tetapi ${n} → ulang`,
      [MULAI, selesai(o)],
      ulang("STREAM_TERCEMAR"),
    ]),
    [
      "P3: session_id stream lain → ulang",
      [MULAI, selesai({ sesiStream: LAIN })],
      ulang("SESI_TAK_TERBUKTI"),
    ],
    [
      "P3: sesi tak terbukti (tanpa session_id) → ulang",
      [MULAI, selesai({ sesiStream: undefined })],
      ulang("SESI_TAK_TERBUKTI"),
    ],
    ...(
      [
        ["success + is_error", { isError: true }],
        ["isError tak ada", { isError: undefined }],
        ["success tetapi keluar non-nol", { kode: "KELUAR_NON_NOL" }],
        ["tanpa result (jumlahHasil 0)", { jumlahHasil: 0 }],
        [
          "error_during_execution",
          { subtype: "error_during_execution", isError: true, kode: "HASIL_GAGAL" },
        ],
        // review #85 C4: daemon tak memakai --max-turns → tak ada pengecualian error_max_turns.
        ["error_max_turns", { subtype: "error_max_turns", isError: true, kode: "HASIL_GAGAL" }],
        ["error_max_turns tanpa kode", { subtype: "error_max_turns", isError: true }],
        ["tanpa result", { subtype: undefined, isError: undefined, kode: "TANPA_HASIL" }],
        ["dibatalkan", { kode: "DIBATALKAN" }],
        ["kode asing", { kode: "KODE_LAIN" as Apa }],
      ] as [string, Partial<JejakSelesai>][]
    ).map(([n, o]): [string, JejakGiliran[], Apa] => [
      `P3: hasil tidak bersih (${n}) → ulang`,
      [MULAI, selesai(o)],
      ulang("HASIL_TIDAK_BERSIH"),
    ]),
    // review #85 C2: seluruh riwayat diperiksa, bukan hanya entri terakhir.
    ["C2: selesai tanpa mulai → ulang", [selesai()], ulang("RIWAYAT_TERCEMAR")],
    ["C2: mulai dua kali → ulang", [MULAI, MULAI, selesai()], ulang("RIWAYAT_TERCEMAR")],
    ["C2: selesai dua kali → ulang", [MULAI, selesai(), selesai()], ulang("RIWAYAT_TERCEMAR")],
    [
      "C2: giliran sebelumnya tercemar, terakhir bersih → ulang",
      [MULAI, selesai({ jumlahHasil: 2 }), MULAI, selesai()],
      ulang("RIWAYAT_TERCEMAR"),
    ],
    [
      "C2: giliran sebelumnya gagal, terakhir bersih → ulang",
      [MULAI, selesai({ kode: "BATAS_WAKTU" }), MULAI, selesai()],
      ulang("RIWAYAT_TERCEMAR"),
    ],
    [
      "C2: giliran sebelumnya sesi lain, terakhir terputus → ulang",
      [MULAI, selesai({ sesiStream: LAIN }), MULAI],
      ulang("RIWAYAT_TERCEMAR"),
    ],
  ];
  it.each(tabel)("%s", (_, jejak, harapan) => {
    expect(putuskan(jejak)).toEqual(harapan);
  });

  it.each([
    ["id bukan UUID", "abc", [], BUKTI],
    ["id huruf besar", UUID_A.toUpperCase(), [], BUKTI],
    ["jejak bukan array", UUID_A, null, BUKTI],
    ["tahap asing", UUID_A, [{ tahap: "jalan" }], BUKTI],
    ["entri null", UUID_A, [null], BUKTI],
    // C3: slot bolong dilewati `every`; di sini entri rusak.
    ["array bolong", UUID_A, Object.assign([MULAI], { 2: selesai() }), BUKTI],
    ["array bolong di akhir", UUID_A, new Array(2), BUKTI],
    // S-1: kode wajib (tak ada ≠ sukses).
    ["selesai tanpa kode", UUID_A, [MULAI, { ...selesai(), kode: undefined }], BUKTI],
    ["kode angka", UUID_A, [MULAI, selesai({ kode: 0 as Apa })], BUKTI],
    ["jumlahHasil tak ada", UUID_A, [MULAI, { ...selesai(), jumlahHasil: undefined }], BUKTI],
    ["jumlahHasil negatif", UUID_A, [MULAI, selesai({ jumlahHasil: -1 })], BUKTI],
    ["jumlahHasil pecahan", UUID_A, [MULAI, selesai({ jumlahHasil: 0.5 })], BUKTI],
    ["terpotong bukan boolean", UUID_A, [MULAI, selesai({ terpotong: 0 as Apa })], BUKTI],
    ["sesiTidakCocok tak ada", UUID_A, [MULAI, { ...selesai(), sesiTidakCocok: undefined }], BUKTI],
    ["isError string", UUID_A, [MULAI, selesai({ isError: "false" as Apa })], BUKTI],
    ["subtype angka", UUID_A, [MULAI, selesai({ subtype: 1 as Apa })], BUKTI],
    ["sesiStream angka", UUID_A, [MULAI, selesai({ sesiStream: 1 as Apa })], BUKTI],
    // S-3: bukti unit berhenti wajib.
    ["tanpa bukti", UUID_A, [MULAI], undefined],
    ["bukti false", UUID_A, [MULAI], { unitBerhenti: false }],
    ["bukti truthy bukan true", UUID_A, [MULAI], { unitBerhenti: 1 }],
    ["bukti kosong pada jejak kosong", UUID_A, [], {}],
    // M5a3-4: bukti ber-merek — literal/salinan/sesi lain ditolak.
    ["bukti literal", UUID_A, [MULAI], { unitBerhenti: true, slot: "p1", sesiId: UUID_A }],
    ["salinan bukti asli", UUID_A, [MULAI], { ...BUKTI }],
    ["bukti untuk sesi lain", UUID_A, [MULAI], BUKTI_LAIN],
  ] as [string, Apa, Apa, Apa][])(
    "argumen rusak (%s) → ARGUMEN_TIDAK_VALID",
    (_, id, jejak, bukti) => {
      expect(() => putuskanGiliranBerikut(id, jejak, bukti)).toThrow(
        expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
      );
    },
  );
});

const ringkasan = (o: Partial<RingkasanStream> = {}): RingkasanStream => ({
  sessionId: UUID_A,
  hasil: { subtype: "success", isError: false },
  jumlahHasil: 1,
  sesiTidakCocok: false,
  baris: 2,
  barisRusak: 0,
  barisTerlaluPanjang: 0,
  terpotong: false,
  offsetAkhir: 10,
  offsetAwal: 0,
  buangBerlanjut: false,
  buangResult: false,
  final: true,
  ditutup: true,
  sesiDiminta: UUID_A,
  ...o,
});

describe("jejakDariHasil: dari HasilGiliran runner", () => {
  const dasar = (o: Partial<HasilGiliran> = {}): HasilGiliran => ({
    task: "T-1",
    sessionId: UUID_A,
    status: "selesai",
    berkasStream: "/x",
    berkasStderr: "/y",
    durasiMs: 1,
    stream: ringkasan(),
    ...o,
  });
  it("hasil sukses → lanjut; kode null + ringkasan ikut", () => {
    const j = jejakDariHasil(dasar());
    expect(j).toEqual(selesai());
    expect(putuskan([MULAI, j])).toEqual(LANJUT);
  });
  it("hasil gagal tanpa stream (spawn gagal) → ulang", () => {
    const j = jejakDariHasil(dasar({ status: "gagal", kode: "SPAWN_GAGAL", stream: undefined }));
    expect(j).toEqual({
      tahap: "selesai",
      kode: "SPAWN_GAGAL",
      jumlahHasil: 0,
      terpotong: false,
      sesiTidakCocok: false,
    });
    expect(putuskan([MULAI, j])).toMatchObject({ jenis: "ulang" });
  });
  it.each([
    ["status selesai + kode", { kode: "HASIL_GANDA" }],
    ["status gagal tanpa kode", { status: "gagal" }],
  ] as [string, Partial<HasilGiliran>][])(
    "hasil tak konsisten (%s) → ARGUMEN_TIDAK_VALID",
    (_, o) => {
      expect(() => jejakDariHasil(dasar(o))).toThrow(
        expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
      );
    },
  );
});

describe("jejakDariStream (review #85 S-1): stream dibaca ulang sesudah restart, aturan runner", () => {
  const init = (id: string) => JSON.stringify({ type: "system", subtype: "init", session_id: id });
  const res = (o: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: UUID_A,
      ...o,
    });
  const baca = (isi: string, o: Apa = {}) => {
    const p = join(dirSementara("seneschal-jejak-"), "s.jsonl");
    writeFileSync(p, isi);
    return bacaStream(p, { selesai: true, sesiDiminta: UUID_A, ...o });
  };
  const BERSIH = `${init(UUID_A)}\n${res()}\n`;
  const opsi = (keluarNol = true) => ({ sesiId: UUID_A, keluarNol });

  it("stream bersih + keluar 0 → kode null → lanjut", async () => {
    const j = jejakDariStream(await baca(BERSIH), opsi(), BUKTI);
    expect(j).toEqual(selesai());
    expect(putuskan([MULAI, j])).toEqual(LANJUT);
  });
  it.each([
    ["HASIL_GANDA", `${BERSIH}${res()}\n`],
    ["SESI_TIDAK_COCOK", `${init(UUID_A)}\n${res({ session_id: LAIN })}\n`],
    ["SESI_TIDAK_COCOK", '{"type":"result","subtype":"success","is_error":false}\n'],
    ["TANPA_HASIL", `${init(UUID_A)}\n`],
    ["BARIS_TERLALU_PANJANG", `${init(UUID_A)}\n{"x":"${"a".repeat(300)}"}\n`],
    ["HASIL_GAGAL", `${init(UUID_A)}\n${res({ is_error: true })}\n`],
    ["HASIL_GAGAL", `${init(UUID_A)}\n${res({ subtype: "error_max_turns", is_error: true })}\n`],
  ])("%s (sama dengan runner) → ulang", async (kode, isi) => {
    const j = jejakDariStream(await baca(isi, { batas: { maksBaris: 200 } }), opsi(), BUKTI);
    expect(j.kode).toBe(kode);
    expect(putuskan([MULAI, j])).toMatchObject({ jenis: "ulang" });
  });
  it("stream bersih tetapi keluar non-nol → KELUAR_NON_NOL → ulang", async () => {
    const j = jejakDariStream(await baca(BERSIH), opsi(false), BUKTI);
    expect(j.kode).toBe("KELUAR_NON_NOL");
    expect(putuskan([MULAI, j])).toEqual(ulang("HASIL_TIDAK_BERSIH"));
  });
  it("#108 S3: aturan BATAS_LAJU sama dengan runner (keluar 0 + limit + hasil kosong; keluar non-nol + limit)", async () => {
    const limit = (status: string) =>
      JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status } });
    const isi = `${init(UUID_A)}\n${limit("rejected")}\n${res()}\n`;
    expect(jejakDariStream(await baca(isi), opsi(), BUKTI).kode).toBe("BATAS_LAJU");
    expect(jejakDariStream(await baca(isi), opsi(false), BUKTI).kode).toBe("BATAS_LAJU");
    // Result bersih berisi → tetap lanjut; status tak dikenal bukan limit.
    const bersih = `${init(UUID_A)}\n${limit("rejected")}\n${res({ result: "selesai" })}\n`;
    expect(jejakDariStream(await baca(bersih), opsi(), BUKTI).kode).toBeNull();
    const zzz = `${init(UUID_A)}\n${limit("zzz")}\n${res()}\n`;
    expect(jejakDariStream(await baca(zzz), opsi(false), BUKTI).kode).toBe("KELUAR_NON_NOL");
  });

  it("stream terpotong (tidak final) → ARGUMEN_TIDAK_VALID", async () => {
    const r = await baca(`${BERSIH}${res()}\n`, { batas: { maksJumlahBaris: 2 } });
    expect(r).toMatchObject({ terpotong: true, final: false });
    expect(() => jejakDariStream(r, opsi(), BUKTI)).toThrow(
      expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
    );
  });
  it("argumen rusak → ARGUMEN_TIDAK_VALID", async () => {
    const R = await baca(BERSIH);
    for (const [r, o] of [
      [R, { sesiId: "x", keluarNol: true }],
      [R, { sesiId: UUID_A, keluarNol: 0 }],
      [R, undefined],
      [null, opsi()],
    ] as [Apa, Apa][])
      expect(() => jejakDariStream(r, o, BUKTI)).toThrow(
        expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
      );
  });
  it("review #95 C1 (M5a3-4): ringkasan rakitan/salinan ditolak; ringkasan asli beku", async () => {
    const R = await baca(BERSIH);
    for (const palsu of [{ ...R }, ringkasan(), JSON.parse(JSON.stringify(R))])
      expect(() => jejakDariStream(palsu, opsi(), BUKTI)).toThrow(
        expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
      );
    const tidakFinal = await baca(BERSIH, { selesai: false });
    expect(Object.isFrozen(tidakFinal)).toBe(true);
    expect(() => {
      (tidakFinal as Apa).final = true;
    }).toThrow(TypeError);
    expect(() => {
      (R.hasil as Apa).isError = true;
    }).toThrow(TypeError);
  });
  it("review #105 B1: ringkasan rakitan tak bisa dicuci lewat bacaStream({ lanjutDari })", async () => {
    const p = join(dirSementara("seneschal-jejak-"), "s.jsonl");
    writeFileSync(p, "");
    const st = statSync(p);
    const rakitan = {
      ...ringkasan({ final: false, ditutup: false, offsetAkhir: 0 }),
      identitas: { dev: Number(st.dev), ino: Number(st.ino) },
    };
    await expect(
      bacaStream(p, { selesai: true, sesiDiminta: UUID_A, lanjutDari: rakitan }),
    ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    // Salinan dari ringkasan ASLI juga bukan ringkasan asli.
    const asli = await bacaStream(p, { sesiDiminta: UUID_A });
    await expect(
      bacaStream(p, { selesai: true, sesiDiminta: UUID_A, lanjutDari: { ...asli } }),
    ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    // Pembacaan jujur berkas kosong: tanpa result → TANPA_HASIL → ulang.
    const j = jejakDariStream(
      await bacaStream(p, { selesai: true, sesiDiminta: UUID_A }),
      opsi(),
      BUKTI,
    );
    expect(j.kode).toBe("TANPA_HASIL");
  });
  it.each([
    ["tanpa bukti", undefined],
    ["bukti literal", { unitBerhenti: true, slot: "p1", sesiId: UUID_A }],
    ["bukti truthy bukan true", { unitBerhenti: 1 }],
  ] as [string, Apa][])("bukti tak sah (%s) → ARGUMEN_TIDAK_VALID", async (_, bukti) => {
    const R = await baca(BERSIH);
    expect(() => jejakDariStream(R, opsi(), bukti)).toThrow(
      expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
    );
  });
  it("bukti untuk sesi lain → ARGUMEN_TIDAK_VALID", async () => {
    const R = await baca(BERSIH);
    expect(() => jejakDariStream(R, opsi(), BUKTI_LAIN)).toThrow(
      expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
    );
  });
});

describe("review #95 W1: PoC e–g dengan bacaStream asli", () => {
  const init = (id: string) => JSON.stringify({ type: "system", subtype: "init", session_id: id });
  const hasil = (id: string) =>
    JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: id });
  const tulis = (isi: string) => {
    const p = join(dirSementara("seneschal-pulih-"), "s.jsonl");
    writeFileSync(p, isi);
    return p;
  };
  const opsi = { sesiId: UUID_A, keluarNol: true };
  const tolak = (r: RingkasanStream) =>
    expect(() => jejakDariStream(r, opsi, BUKTI)).toThrow(
      expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
    );

  it("(e) dibaca tanpa sesiDiminta: result session_id lain → ditolak; dibaca benar → SESI_TIDAK_COCOK", async () => {
    const p = tulis(`${init(UUID_A)}\n${hasil(LAIN)}\n`);
    tolak(await bacaStream(p, { selesai: true }));
    const j = jejakDariStream(
      await bacaStream(p, { selesai: true, sesiDiminta: UUID_A }),
      opsi,
      BUKTI,
    );
    expect(j.kode).toBe("SESI_TIDAK_COCOK");
    expect(putuskan([MULAI, j])).toEqual(ulang("STREAM_TERCEMAR"));
  });

  it("(f) tanpa selesai: result kedua di baris terakhir tanpa newline → ditolak; selesai → HASIL_GANDA", async () => {
    const p = tulis(`${init(UUID_A)}\n${hasil(UUID_A)}\n${hasil(UUID_A)}`);
    const tail = await bacaStream(p, { sesiDiminta: UUID_A });
    expect(tail).toMatchObject({ jumlahHasil: 1, final: false });
    tolak(tail);
    const j = jejakDariStream(
      await bacaStream(p, { selesai: true, sesiDiminta: UUID_A }),
      opsi,
      BUKTI,
    );
    expect(j.kode).toBe("HASIL_GANDA");
    expect(putuskan([MULAI, j])).toEqual(ulang("STREAM_TERCEMAR"));
  });

  it("(g) sampaiOffset sebelum result kedua → tidak final, ditolak; sampai akhir → HASIL_GANDA", async () => {
    const awal = `${init(UUID_A)}\n${hasil(UUID_A)}\n`;
    const p = tulis(`${awal}${hasil(UUID_A)}\n`);
    const potong = await bacaStream(p, {
      selesai: true,
      sesiDiminta: UUID_A,
      sampaiOffset: Buffer.byteLength(awal),
    });
    expect(potong).toMatchObject({ jumlahHasil: 1, terpotong: false, final: false });
    tolak(potong);
    const j = jejakDariStream(
      await bacaStream(p, { selesai: true, sesiDiminta: UUID_A }),
      opsi,
      BUKTI,
    );
    expect(j.kode).toBe("HASIL_GANDA");
  });

  it("stream bersih dibaca final dengan sesiDiminta (lintas tail ulang) → lanjut", async () => {
    const p = tulis(`${init(UUID_A)}\n`);
    const t1 = await bacaStream(p, { sesiDiminta: UUID_A });
    appendFileSync(p, `${hasil(UUID_A)}\n`);
    const t2 = await bacaStream(p, { sesiDiminta: UUID_A, selesai: true, lanjutDari: t1 });
    expect(t2).toMatchObject({ final: true, sesiDiminta: UUID_A });
    expect(putuskan([MULAI, jejakDariStream(t2, opsi, BUKTI)])).toEqual(LANJUT);
  });
});

describe("review #95 W2: ringkasan `selesai: true` tak bisa dilanjutkan (rantai tail = satu baca jujur)", () => {
  const init = JSON.stringify({ type: "system", subtype: "init", session_id: UUID_A });
  const RESULT_A = JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: UUID_A,
  });
  const tulis = (isi: string) => {
    const p = join(dirSementara("seneschal-pulih-"), "s.jsonl");
    writeFileSync(p, isi);
    return p;
  };
  const opsi = { sesiId: UUID_A, keluarNol: true };
  const inti = (r: RingkasanStream) => ({
    baris: r.baris,
    barisRusak: r.barisRusak,
    barisTerlaluPanjang: r.barisTerlaluPanjang,
    jumlahHasil: r.jumlahHasil,
    hasil: r.hasil,
    sessionId: r.sessionId,
    offsetAkhir: r.offsetAkhir,
    final: r.final,
  });
  const ditolak = { kode: "ARGUMEN_TIDAK_VALID" };

  it("(h) result terpotong di sampaiOffset lalu dilanjutkan → ditolak; rantai tanpa selesai = baca jujur", async () => {
    const p = tulis(`${init}\n${RESULT_A},"x":1}\n`);
    const potong = Buffer.byteLength(`${init}\n${RESULT_A}`);
    const jujur = await bacaStream(p, { selesai: true, sesiDiminta: UUID_A });
    expect(jujur).toMatchObject({ jumlahHasil: 0, barisRusak: 1, final: true });
    expect(putuskan([MULAI, jejakDariStream(jujur, opsi, BUKTI)])).toMatchObject({
      jenis: "ulang",
    });
    // Seperti runner saat penulis tersisa: selesai + sampaiOffset tepat sesudah RESULT_A.
    const t1 = await bacaStream(p, { selesai: true, sesiDiminta: UUID_A, sampaiOffset: potong });
    expect(t1).toMatchObject({ jumlahHasil: 1, final: false, ditutup: true });
    await expect(
      bacaStream(p, { selesai: true, sesiDiminta: UUID_A, lanjutDari: t1 }),
    ).rejects.toMatchObject(ditolak);
    // Tail tanpa selesai di titik yang sama lalu dilanjutkan = hasil satu kali baca.
    const a = await bacaStream(p, { sesiDiminta: UUID_A, sampaiOffset: potong });
    expect(a.ditutup).toBe(false);
    const b = await bacaStream(p, { selesai: true, sesiDiminta: UUID_A, lanjutDari: a });
    expect(inti(b)).toEqual(inti(jujur));
  });

  it("(h2) baris raksasa terpotong di sampaiOffset → status buang tak hilang lewat lanjutan", async () => {
    const batas = { maksBaris: 200 };
    const raksasa = `{"type":"result","x":"${"a".repeat(1000)}"}`;
    const p = tulis(`${init}\n${raksasa}\n${RESULT_A}\n`);
    const potong = Buffer.byteLength(`${init}\n`) + 500;
    const jujur = await bacaStream(p, { selesai: true, sesiDiminta: UUID_A, batas });
    expect(jujur).toMatchObject({ jumlahHasil: 2, barisTerlaluPanjang: 1, final: true });
    expect(jejakDariStream(jujur, opsi, BUKTI).kode).toBe("HASIL_GANDA");
    const t1 = await bacaStream(p, {
      selesai: true,
      sesiDiminta: UUID_A,
      sampaiOffset: potong,
      batas,
    });
    expect(t1).toMatchObject({ ditutup: true, buangBerlanjut: false });
    await expect(
      bacaStream(p, { selesai: true, sesiDiminta: UUID_A, lanjutDari: t1, batas }),
    ).rejects.toMatchObject(ditolak);
    const a = await bacaStream(p, { sesiDiminta: UUID_A, sampaiOffset: potong, batas });
    expect(a).toMatchObject({ ditutup: false, buangBerlanjut: true, buangResult: true });
    const b = await bacaStream(p, { selesai: true, sesiDiminta: UUID_A, lanjutDari: a, batas });
    expect(inti(b)).toEqual(inti(jujur));
  });
});
