import { parseArgs } from "node:util";
import { GalatPenjadwal } from "./galat.js";
import { bacaMaksHarian, type HasilHarian, PenghitungHarian } from "./harian.js";
import { KendaliJeda } from "./jeda.js";
import { periksaDirStatus } from "./statusatomik.js";

export const PERINTAH_KENDALI = ["jeda", "lanjut", "status-jeda", "reset-harian"] as const;

/**
 * Maks harian daemon; `null` bila `harian-maks.json` tak bisa dipakai. `bacaMaksHarian` memetakan SEMUA
 * kegagalan baca/urai berkas itu (rusak, symlink, tak terbaca) ke `KONFIG_TIDAK_VALID`, jadi semuanya `null`
 * di sini; direktori status sudah diperiksa `periksaDirStatus` sebelumnya (susulan #94/#99). Lemparan lain
 * (tak terduga) tetap diteruskan.
 */
function bacaMaksAman(dir: string): number | null {
  try {
    return bacaMaksHarian(dir);
  } catch (e) {
    if (e instanceof GalatPenjadwal && e.kode === "KONFIG_TIDAK_VALID") return null;
    throw e;
  }
}

/** `seneschal jeda|lanjut|status-jeda|reset-harian --status-dir <dir>`. Kode keluar: 0 ok, 1 galat, 2 salah pakai.
 * `harian-maks.json` rusak: jeda/lanjut/status-jeda tetap 0 dengan `harian` = `BATAS_HARIAN_RUSAK`;
 * reset-harian → 1 (`MAKS_HARIAN_RUSAK`), tanpa menulis apa pun. */
export function jalankanKendali(
  perintah: string,
  argv: readonly string[],
  io: { keluar(t: string): void; galat(t: string): void },
): number {
  try {
    const dir = parseArgs({ args: [...argv], options: { "status-dir": { type: "string" } } })
      .values["status-dir"];
    if (!dir) throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "--status-dir wajib");
    // Susulan #94: direktori diperiksa PALING AWAL (0700, milik uid, kanonik): direktori tak sah →
    // DIR_STATUS_TIDAK_VALID (1), tak pernah disamarkan jadi maks harian rusak / tampilan BATAS_HARIAN_RUSAK.
    periksaDirStatus(dir);
    // Maks harian = angka daemon yang sama (harian-maks.json, review #73 C4), bukan bawaan CLI. Dibaca
    // SEBELUM menulis apa pun (#91 S3): berkas rusak tak boleh membuat jeda/lanjut berubah lalu keluar 2.
    const maks = bacaMaksAman(dir);
    // reset-harian dengan maks tak diketahui: tak menulis apa pun, galat tetap (bukan salah pakai).
    if (perintah === "reset-harian" && maks === null)
      throw new GalatPenjadwal("MAKS_HARIAN_RUSAK", "harian-maks.json tidak valid");
    const k = new KendaliJeda(dir);
    // jeda/lanjut tetap berlaku walau harian-maks.json rusak (jeda = tombol pengaman); harian tampil rusak.
    if (perintah === "jeda") k.jeda();
    else if (perintah === "lanjut") k.lanjut();
    let harian: HasilHarian = { boleh: false, alasan: "BATAS_HARIAN_RUSAK" };
    if (maks !== null) {
      const penghitung = new PenghitungHarian(dir, maks);
      if (perintah === "reset-harian") penghitung.reset();
      // Harian dibaca tanpa menyegel (tampilan saja); berkas rusak/hilang tetap tampil sebagai tidak boleh.
      harian = penghitung.intip();
    }
    io.keluar(`${JSON.stringify({ perintah, jeda: k.baca(), harian })}\n`);
    return 0;
  } catch (e) {
    const kode = e instanceof GalatPenjadwal ? e.kode : "KONFIG_TIDAK_VALID";
    io.galat(`${JSON.stringify({ kode_galat: kode })}\n`);
    return kode === "KONFIG_TIDAK_VALID" ? 2 : 1;
  }
}
