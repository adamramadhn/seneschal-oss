import { appendFileSync, mkdtempSync, renameSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bacaStream } from "../src/index.js";
import { UUID_A } from "./helpers.js";

function tulis(isi: string) {
  const p = join(mkdtempSync(join(tmpdir(), "seneschal-str-")), "s.jsonl");
  writeFileSync(p, isi);
  return p;
}
const init = (id: unknown) => JSON.stringify({ type: "system", subtype: "init", session_id: id });

describe("bacaStream", () => {
  it("baris terakhir tanpa newline baru diproses bila proses sudah selesai", async () => {
    const p = tulis(`${init(UUID_A)}\n{"type":"result","subtype":"success","is_error":false}`);
    const a = await bacaStream(p, { sesiDiminta: UUID_A });
    expect(a.hasil).toBeUndefined();
    expect(a.offsetAkhir).toBe(init(UUID_A).length + 1);
    const b = await bacaStream(p, { sesiDiminta: UUID_A, selesai: true });
    expect(b.hasil?.isError).toBe(false);
  });

  it("memvalidasi tipe field; result tanpa is_error boolean dianggap rusak", async () => {
    const salah = await bacaStream(
      tulis(`${JSON.stringify({ type: "result", subtype: "success", is_error: "false" })}\n`),
    );
    expect(salah.barisRusak).toBe(1);
    expect(salah.hasil).toBeUndefined();
    const p = tulis(
      `${JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: "9", total_cost_usd: -1, duration_ms: 5, result: 7 })}\n`,
    );
    const r = await bacaStream(p);
    expect(r.hasil).toEqual({
      subtype: "success",
      isError: false,
      hasil: undefined,
      numTurns: undefined,
      durasiMs: 5,
      biayaUsd: undefined,
    });
  });

  it("session_id bukan string/bukan UUID tidak diambil", async () => {
    const r = await bacaStream(tulis(`${init(42)}\n${init("../../etc")}\n`));
    expect(r.sessionId).toBeUndefined();
    expect(r.barisRusak).toBe(1);
    expect(r.sesiTidakCocok).toBe(true); // ada tapi bukan string = tidak cocok
  });

  it("session_id hilang tidak mengisi sessionId (runner menolak sebagai tak terbukti)", async () => {
    const r = await bacaStream(tulis(`${init(undefined)}\n`), { sesiDiminta: UUID_A });
    expect(r.sessionId).toBeUndefined();
    expect(r.sesiTidakCocok).toBe(false);
  });

  it("batas jumlah baris dan byte menandai terpotong", async () => {
    const p = tulis("{}\n".repeat(10));
    const a = await bacaStream(p, { batas: { maksJumlahBaris: 4 } });
    expect(a).toMatchObject({ terpotong: true, baris: 4, offsetAkhir: 12 });
    const b = await bacaStream(p, { batas: { maksByte: 9 } });
    expect(b.terpotong).toBe(true);
    expect(b.baris).toBe(3);
  });

  it("baris raksasa lintas banyak chunk dibuang tanpa menggagalkan baris sesudahnya", async () => {
    const raksasa = `{"x":"${"a".repeat(300_000)}"}`;
    const r = await bacaStream(tulis(`${raksasa}\n${init(UUID_A)}\n`), {
      batas: { maksBaris: 1000 },
      sesiDiminta: UUID_A,
    });
    expect(r).toMatchObject({ barisTerlaluPanjang: 1, sessionId: UUID_A, baris: 2 });
  });

  it("menghitung semua baris result (termasuk cacat); yang pertama dipertahankan", async () => {
    const hasil = (x: object) =>
      JSON.stringify({ type: "result", subtype: "success", is_error: false, ...x });
    const satu = await bacaStream(tulis(`${init(UUID_A)}\n${hasil({ result: "A" })}\n`));
    expect(satu.jumlahHasil).toBe(1);
    const dua = await bacaStream(tulis(`${hasil({ result: "A" })}\n${hasil({ result: "B" })}\n`));
    expect(dua.jumlahHasil).toBe(2);
    expect(dua.hasil?.hasil).toBe("A");
    const cacat = await bacaStream(
      tulis(`${hasil({ result: "A" })}\n{"type":"result","subtype":1}\n`),
    );
    expect(cacat.jumlahHasil).toBe(2);
    expect((await bacaStream(tulis(`${init(UUID_A)}\n`))).jumlahHasil).toBe(0);
  });
});

describe("bacaStream: structured_output (M3b)", () => {
  const hasil = (so: unknown) =>
    `${init(UUID_A)}\n${JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: UUID_A, structured_output: so })}\n`;
  it("objek diambil apa adanya (validasi milik pemanggil)", async () => {
    const r = await bacaStream(tulis(hasil({ putusan: "aman" })));
    expect(r.hasil?.terstruktur).toEqual({ putusan: "aman" });
    expect(r.hasil?.terstrukturDitolak).toBeUndefined();
  });
  it.each([
    ["string", "AMAN"],
    ["larik", [1]],
    ["null", null],
    ["angka", 1],
  ])("%s ditolak", async (_n, so) => {
    const r = await bacaStream(tulis(hasil(so)));
    expect(r.hasil?.terstruktur).toBeUndefined();
    expect(r.hasil?.terstrukturDitolak).toBe(true);
  });
  it("lebih besar dari maksTerstruktur ditolak; tanpa field → tak ada keduanya", async () => {
    const besar = await bacaStream(tulis(hasil({ x: "a".repeat(200) })), {
      batas: { maksTerstruktur: 100 },
    });
    expect(besar.hasil?.terstrukturDitolak).toBe(true);
    const tanpa = await bacaStream(
      tulis(`${init(UUID_A)}\n{"type":"result","subtype":"success","is_error":false}\n`),
    );
    expect(tanpa.hasil).not.toHaveProperty("terstruktur");
    expect(tanpa.hasil).not.toHaveProperty("terstrukturDitolak");
  });
});

describe("bacaStream: model dari system/init (M3b-3)", () => {
  it("diambil dari init pertama, dipotong 128; bukan string diabaikan", async () => {
    const r = await bacaStream(
      tulis(
        `${JSON.stringify({ type: "system", subtype: "init", session_id: UUID_A, model: "m".repeat(200) })}\n${JSON.stringify({ type: "system", subtype: "init", session_id: UUID_A, model: "kedua" })}\n`,
      ),
    );
    expect(r.modelInit).toBe("m".repeat(128));
    const n = await bacaStream(
      tulis(
        `${JSON.stringify({ type: "system", subtype: "init", session_id: UUID_A, model: 7 })}\n`,
      ),
    );
    expect(n.modelInit).toBeUndefined();
  });
});

describe("bacaStream: tail ulang dan tepi (M5a3: P4, P6, Q2)", () => {
  const hasil = (o: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: UUID_A,
      ...o,
    });

  it("P4: tail ulang membawa hitungan; result sebelum dan sesudah restart → jumlahHasil 2", async () => {
    const p = tulis(`${init(UUID_A)}\n${hasil({ result: "A" })}\n`);
    const a = await bacaStream(p, { sesiDiminta: UUID_A });
    expect(a).toMatchObject({ jumlahHasil: 1, baris: 2, offsetAwal: 0, buangBerlanjut: false });
    appendFileSync(p, `${hasil({ result: "B" })}\n`);
    const b = await bacaStream(p, { sesiDiminta: UUID_A, lanjutDari: a, selesai: true });
    expect(b).toMatchObject({ jumlahHasil: 2, baris: 3, sessionId: UUID_A });
    expect(b.hasil?.hasil).toBe("A");
    // Ringkasan sebelumnya tak dimutasi.
    expect(a.jumlahHasil).toBe(1);
  });

  it("P4: baris belum utuh dibaca ulang dari awalnya pada tail berikutnya", async () => {
    const p = tulis(`${init(UUID_A)}\n{"type":"res`);
    const a = await bacaStream(p);
    expect(a.offsetAkhir).toBe(init(UUID_A).length + 1);
    appendFileSync(p, `ult","subtype":"success","is_error":false}\n`);
    const b = await bacaStream(p, { lanjutDari: a });
    expect(b).toMatchObject({ jumlahHasil: 1, baris: 2, barisRusak: 0 });
  });

  it("P4: baris lebih panjang dari maksBaris yang terputus antar-tail tetap dibuang, tak macet", async () => {
    const p = tulis(`${init(UUID_A)}\n{"x":"${"a".repeat(5000)}`);
    const opsi = { batas: { maksBaris: 1000 } };
    const a = await bacaStream(p, opsi);
    expect(a.buangBerlanjut).toBe(true);
    expect(a.offsetAkhir).toBeGreaterThan(init(UUID_A).length + 1000); // maju melewati bagian buangan
    // Sisa baris PENDEK: tanpa status buang yang dibawa, sisa ini akan terurai sebagai baris rusak.
    appendFileSync(p, `"}\n${hasil()}\n`);
    const b = await bacaStream(p, { ...opsi, lanjutDari: a });
    expect(b).toMatchObject({
      barisTerlaluPanjang: 1,
      barisRusak: 0,
      baris: 3,
      jumlahHasil: 1,
      buangBerlanjut: false,
    });
  });

  it("P4: anggaran maksByte absolut lintas tail (tak diperbarui oleh tail ulang)", async () => {
    const p = tulis("{}\n{}\n");
    const a = await bacaStream(p, { batas: { maksByte: 9 } });
    expect(a.terpotong).toBe(false);
    appendFileSync(p, "{}\n{}\n");
    const b = await bacaStream(p, { batas: { maksByte: 9 }, lanjutDari: a });
    expect(b).toMatchObject({ terpotong: true, baris: 3 });
    await expect(bacaStream(p, { lanjutDari: b })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });

  it("P4: tail ulang wajib berkas yang sama (dev+ino); offset + lanjutDari ditolak", async () => {
    const p = tulis(`${init(UUID_A)}\n`);
    const a = await bacaStream(p);
    const lain = tulis(`${init(UUID_A)}\n${hasil()}\n`);
    await expect(bacaStream(lain, { lanjutDari: a })).rejects.toMatchObject({
      kode: "BERKAS_STREAM_TIDAK_VALID",
    });
    // Berkas diganti di path yang sama (inode baru) juga ditolak.
    renameSync(lain, p);
    await expect(bacaStream(p, { lanjutDari: a })).rejects.toMatchObject({
      kode: "BERKAS_STREAM_TIDAK_VALID",
    });
    await expect(bacaStream(p, { lanjutDari: a, offset: 0 })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });

  it("P6: sampaiOffset == offset + maksByte bukan pemotongan; berkas berakhir tepat di batas juga bukan", async () => {
    const p = tulis("{}\n{}\n{}\n");
    expect((await bacaStream(p, { batas: { maksByte: 6 }, sampaiOffset: 6 })).terpotong).toBe(
      false,
    );
    expect((await bacaStream(p, { batas: { maksByte: 9 } })).terpotong).toBe(false);
    expect((await bacaStream(p, { batas: { maksByte: 6 } })).terpotong).toBe(true);
    expect((await bacaStream(p, { batas: { maksByte: 6 }, sampaiOffset: 9 })).terpotong).toBe(true);
  });

  it("Q2: result asli yang dibuang (baris > maksBaris) tetap dihitung → result palsu kecil jadi ganda", async () => {
    const asli = hasil({ structured_output: { x: "y".repeat(5000) } });
    const palsu = hasil({ result: "PALSU" });
    const r = await bacaStream(tulis(`${init(UUID_A)}\n${palsu}\n${asli}\n`), {
      batas: { maksBaris: 1000 },
      selesai: true,
    });
    expect(r).toMatchObject({ jumlahHasil: 2, barisTerlaluPanjang: 1 });
    // Spasi di sekitar titik dua juga dikenali; baris raksasa tanpa result tidak dihitung.
    const spasi = `{"type" : "result","pad":"${"z".repeat(5000)}"}`;
    const biasa = `{"type":"assistant","pad":"${"z".repeat(5000)}"}`;
    const s2 = await bacaStream(tulis(`${spasi}\n${biasa}\n`), { batas: { maksBaris: 1000 } });
    expect(s2).toMatchObject({ jumlahHasil: 1, barisTerlaluPanjang: 2 });
  });
});

describe("bacaStream: susulan review #82 (S1, S2, C2)", () => {
  const hasil = (o: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: UUID_A,
      ...o,
    });

  it("S1: result yang mulai di tail-1 (belum > maksBaris), dibuang di tail-2, berakhir di tail-3 → dihitung", async () => {
    const opsi = { batas: { maksBaris: 1000 } };
    const p = tulis(`${init(UUID_A)}\n${hasil({ result: "PALSU" })}\n{"type":"result","x":"`);
    const t1 = await bacaStream(p, opsi);
    expect(t1).toMatchObject({ jumlahHasil: 1, buangBerlanjut: false });
    appendFileSync(p, "a".repeat(2000)); // kini > maksBaris, belum ada newline
    const t2 = await bacaStream(p, { ...opsi, lanjutDari: t1 });
    expect(t2).toMatchObject({ buangBerlanjut: true, buangResult: true, jumlahHasil: 1 });
    appendFileSync(p, `${"a".repeat(2000)}"}\n`);
    const t3 = await bacaStream(p, { ...opsi, lanjutDari: t2 });
    expect(t3).toMatchObject({ jumlahHasil: 2, barisTerlaluPanjang: 1, buangBerlanjut: false });
  });

  it("S2: berkas dipotong (inode sama) di bawah offset → BERKAS_STREAM_TIDAK_VALID", async () => {
    const p = tulis(`${init(UUID_A)}\n${hasil()}\n`);
    const a = await bacaStream(p);
    truncateSync(p, 0);
    writeFileSync(p, `${init(UUID_A)}\n`);
    await expect(bacaStream(p, { lanjutDari: a })).rejects.toMatchObject({
      kode: "BERKAS_STREAM_TIDAK_VALID",
    });
  });

  it("C2: tepat maksJumlahBaris baris lalu berkas habis → bukan terpotong; lebih → terpotong", async () => {
    const p = tulis("{}\n{}\n{}\n");
    expect(await bacaStream(p, { batas: { maksJumlahBaris: 3 } })).toMatchObject({
      terpotong: false,
      baris: 3,
    });
    expect(await bacaStream(p, { batas: { maksJumlahBaris: 2 } })).toMatchObject({
      terpotong: true,
      baris: 2,
    });
    // Sisa di luar sampaiOffset tak dihitung sebagai data yang terpotong.
    expect(
      (await bacaStream(p, { batas: { maksJumlahBaris: 2 }, sampaiOffset: 6 })).terpotong,
    ).toBe(false);
    // Baris terakhir tanpa newline sesudah baris ke-N = masih ada data → terpotong.
    expect(
      (await bacaStream(tulis("{}\n{}\n{}"), { batas: { maksJumlahBaris: 2 } })).terpotong,
    ).toBe(true);
  });

  it("review #85 S-2: maksJumlahBaris berlaku lintas tail ulang (lanjutDari)", async () => {
    const opsi = { batas: { maksJumlahBaris: 2 } };
    const p = tulis(`${init(UUID_A)}\n{}\n`);
    const t1 = await bacaStream(p, opsi);
    expect(t1).toMatchObject({ baris: 2, terpotong: false, offsetAkhir: init(UUID_A).length + 4 });
    // Belum ada data baru: tetap tak terpotong, tak maju.
    expect(await bacaStream(p, { ...opsi, lanjutDari: t1 })).toMatchObject({
      baris: 2,
      terpotong: false,
      offsetAkhir: t1.offsetAkhir,
    });
    // Result sesudah baris ke-N TIDAK diproses; ringkasan terpotong (runner → STREAM_TERPOTONG).
    appendFileSync(p, `${hasil()}\n`);
    const t2 = await bacaStream(p, { ...opsi, lanjutDari: t1, selesai: true });
    expect(t2).toMatchObject({
      baris: 2,
      jumlahHasil: 0,
      terpotong: true,
      offsetAkhir: t1.offsetAkhir,
    });
    expect(t2.hasil).toBeUndefined();
  });

  it("review #95 S2: tiga tail, masing-masing satu baris baru (batas 2) → tail ke-3 terpotong", async () => {
    const opsi = { batas: { maksJumlahBaris: 2 } };
    const p = tulis(`${init(UUID_A)}\n`);
    const t1 = await bacaStream(p, opsi);
    expect(t1).toMatchObject({ baris: 1, terpotong: false });
    appendFileSync(p, "{}\n");
    const t2 = await bacaStream(p, { ...opsi, lanjutDari: t1 });
    expect(t2).toMatchObject({ baris: 2, terpotong: false, offsetAkhir: init(UUID_A).length + 4 });
    appendFileSync(p, `${hasil()}\n`);
    const t3 = await bacaStream(p, { ...opsi, lanjutDari: t2 });
    expect(t3).toMatchObject({
      baris: 2,
      jumlahHasil: 0,
      terpotong: true,
      offsetAkhir: t2.offsetAkhir,
    });
  });
});

describe("review #95 W1: penanda final + sesiDiminta di ringkasan", () => {
  it("final hanya bila selesai, tak terpotong, dan sampai akhir berkas", async () => {
    const isi = `${init(UUID_A)}\n{}`;
    const p = tulis(isi);
    expect((await bacaStream(p)).final).toBe(false);
    expect((await bacaStream(p, { selesai: true })).final).toBe(true);
    expect((await bacaStream(p, { selesai: true, sampaiOffset: 5 })).final).toBe(false);
    expect((await bacaStream(p, { selesai: true, sampaiOffset: isi.length })).final).toBe(true);
    expect((await bacaStream(p, { selesai: true, batas: { maksJumlahBaris: 1 } })).final).toBe(
      false,
    );
    expect((await bacaStream(p, { selesai: true, batas: { maksByte: 4 } })).final).toBe(false);
  });

  it("ringkasan final tak bisa dilanjutkan; sesiDiminta wajib sama lintas tail", async () => {
    const p = tulis(`${init(UUID_A)}\n`);
    const f = await bacaStream(p, { selesai: true, sesiDiminta: UUID_A });
    expect(f).toMatchObject({ final: true, sesiDiminta: UUID_A });
    await expect(bacaStream(p, { lanjutDari: f, sesiDiminta: UUID_A })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    const t = await bacaStream(p, { sesiDiminta: UUID_A });
    expect(t.sesiDiminta).toBe(UUID_A);
    for (const sesiDiminta of [undefined, "11111111-1111-4111-8111-111111111111"])
      await expect(bacaStream(p, { lanjutDari: t, sesiDiminta })).rejects.toMatchObject({
        kode: "ARGUMEN_TIDAK_VALID",
      });
    const tanpa = await bacaStream(p);
    expect(tanpa.sesiDiminta).toBeUndefined();
    await expect(bacaStream(p, { lanjutDari: tanpa, sesiDiminta: UUID_A })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });
});
