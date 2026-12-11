import { type HasilKartu, kartuKontrak, kartuSpec } from "../kartu/kartu.js";
import type { Rencana } from "./skema.js";

/**
 * Kartu spec + kontrak untuk rencana (M4), dipakai `terapkanRencana` DAN `validasiRencana` (pra-periksa
 * ukuran, review #68 B1). Teks daemon (kontrak `MasukanKartuUmum`): `konteks`/`dampak` TIDAK memuat data
 * rencana; data rencana hanya lewat kunci terstruktur yang dirender ber-escape.
 */
const KONTEKS_SPEC =
  "Perencana (sesi terpisah, sandbox slot plan) menyusun rencana dari permintaan pemilik. Kriteria dan rincian di bawah adalah data perencana yang sudah divalidasi daemon dan ditampilkan ber-escape.";
const DAMPAK_SPEC =
  "Setuju: task induk dan anak boleh lanjut ke desain/kontrak; anak mewarisi spec ini selama tercantum di snapshot kontrak. Tolak: task tertahan.";
const KONTEKS_KONTRAK =
  "Cakupan berkas dan batas baris per task dari rencana perencana (glob tervalidasi daemon). Diff di luar cakupan atau di atas batas memerlukan approval kontrak baru.";
const DAMPAK_KONTRAK =
  "Setuju: pekerja boleh membangun dalam cakupan ini; anak di snapshot mewarisi spec + kontrak. Cakupan sensitif tetap memerlukan approval sensitif per SHA.";

/** Bukti rencana yang ditulis di kartu spec (`bukti_rencana`). */
export interface BuktiKartuRencana {
  hash_brief: string;
  hash_skema: string;
  basis: string;
  sesi: string;
}

export function bangunKartuRencana(
  rencana: Rencana,
  bukti: BuktiKartuRencana,
  induk: string,
  anak: readonly string[],
): { spec: HasilKartu; kontrak: HasilKartu } {
  const spec = kartuSpec({
    keputusan: `Setujui spesifikasi ${induk}?`,
    konteks: KONTEKS_SPEC,
    dampak: DAMPAK_SPEC,
    kriteria: rencana.kriteria,
    rencana: {
      judul: rencana.judul,
      ringkasan: rencana.ringkasan,
      sensitif: rencana.sensitif,
      anak: rencana.anak.map((a, i) => ({
        task: anak[i] as string,
        judul: a.judul,
        kriteria: a.kriteria,
        sensitif: a.sensitif,
      })),
      bukti,
    },
  });
  const kontrak = kartuKontrak({
    keputusan: `Setujui kontrak (cakupan) ${induk}?`,
    konteks: KONTEKS_KONTRAK,
    dampak: DAMPAK_KONTRAK,
    cakupan: rencana.cakupan,
    anak: rencana.anak.map((a, i) => ({
      task: anak[i] as string,
      judul: a.judul,
      cakupan: a.cakupan,
    })),
  });
  return { spec, kontrak };
}

/** ID task tiruan berpanjang maksimum (`T-` + 9 digit): kartu tiruan ≥ kartu sebenarnya. */
export const tiruanTask = (i: number) => `T-${900_000_000 + i}`;
/** Bukti tiruan berpanjang maksimum yang diterima `kartuSpec` (sesi ≤ 256). */
const BUKTI_TERBESAR: BuktiKartuRencana = {
  hash_brief: "f".repeat(64),
  hash_skema: "f".repeat(64),
  basis: "f".repeat(40),
  sesi: "s".repeat(256),
};

/**
 * Periksa kartu spec dan kontrak rencana ini untuk ID task dan bukti apa pun yang sah: dibangun dengan ID
 * tiruan dan bukti berpanjang maksimum. `null` = keduanya muat; selain itu kode kartu yang gagal.
 */
export function periksaKartuRencana(
  rencana: Rencana,
): null | "KARTU_TERLALU_BESAR" | "KARTU_MASUKAN_TIDAK_VALID" {
  const k = bangunKartuRencana(
    rencana,
    BUKTI_TERBESAR,
    tiruanTask(0),
    rencana.anak.map((_, i) => tiruanTask(i)),
  );
  for (const h of [k.spec, k.kontrak]) if (!h.ok) return h.kode;
  return null;
}
