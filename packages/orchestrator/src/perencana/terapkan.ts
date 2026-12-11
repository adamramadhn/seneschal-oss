import { createHash } from "node:crypto";
import type { KlienApproval } from "../kartu/cairn.js";
import { bangunKartuRencana, tiruanTask } from "./kartu-rencana.js";
import type { BuktiRencana } from "./rencana.js";
import { type Rencana, validasiRencana } from "./skema.js";

/**
 * ID Cairn tercatat (`idAda`) berbentuk salah = status daemon rusak (review #86 S3), BUKAN galat jaringan
 * (`GalatCairn(0)` dulu → diulang selamanya). Pemanggil menolak permanen dengan kode ini (lapor pemilik).
 */
export class GalatIdTercatat extends Error {
  readonly kode = "ID_TERCATAT_RUSAK";
  constructor() {
    super("ID_TERCATAT_RUSAK");
    this.name = "GalatIdTercatat";
  }
}
export interface OpsiTerapkan {
  /** Cairn dengan token `system` (R3): kartu spec/kontrak buatan daemon. */
  cairn: KlienApproval;
  project: string;
  repo: string;
  /** Rencana yang SUDAH lolos `jalankanPerencanaan`/`validasiRencana`, beserta buktinya. */
  rencana: Rencana;
  bukti: BuktiRencana;
  /**
   * Epoch (bawaan 0), masuk SEMUA Idempotency-Key: pemanggilan ulang dengan epoch sama melanjutkan
   * penerapan yang terputus tanpa task/approval ganda; epoch baru = penerapan baru (desain M5a2).
   */
  percobaan?: number;
  /**
   * #70 C2: ID Cairn yang SUDAH tercatat untuk epoch ini (`StatusDaemon.idEpoch`): bagian `induk`,
   * `anak:<i>`, `spec`, `kontrak` dipakai ulang tanpa memanggil Cairn (Idempotency-Key Cairn hanya 30
   * hari; penerapan yang terputus lebih lama tetap tanpa task ganda).
   */
  idAda?: Readonly<Record<string, string>>;
  /** Dipanggil SEGERA sesudah tiap ID baru diterima, sebelum langkah berikutnya (`StatusDaemon.catatIdEpoch`). */
  catatId?: (bagian: string, id: string) => void;
}

export interface HasilTerapkan {
  induk: string;
  anak: string[];
  spec: string;
  kontrak: string;
}

export type HasilTerapkanRencana =
  | { ok: true; hasil: HasilTerapkan }
  | {
      ok: false;
      kode: "KARTU_MASUKAN_TIDAK_VALID" | "KARTU_TERLALU_BESAR" | "ARGUMEN_TIDAK_VALID";
    };

/**
 * Terapkan rencana tervalidasi ke Cairn (M4, §3): task induk (judul rencana), task anak (`induk` =
 * induk), kartu spec induk (kriteria + rincian rencana ber-escape + bukti rencana) dan kartu kontrak
 * induk (cakupan induk + `anak[]` dengan cakupan per anak; snapshot dicocokkan Cairn). Semua permintaan
 * memakai Idempotency-Key turunan sidik (project, repo, rencana, bukti, percobaan), jadi pengulangan
 * sesudah putus melanjutkan tanpa duplikat. Rencana divalidasi ULANG dulu (tak sah →
 * `ARGUMEN_TIDAK_VALID` tanpa memanggil Cairn), lalu kartu dibangun dan diperiksa ukurannya SEBELUM
 * task dibuat. Galat Cairn diteruskan (`GalatCairn`).
 */
export async function terapkanRencana(o: OpsiTerapkan): Promise<HasilTerapkanRencana> {
  const { cairn, project, repo, bukti } = o;
  const percobaan = o.percobaan ?? 0;
  if (!Number.isSafeInteger(percobaan) || percobaan < 0 || percobaan > 1_000_000)
    return { ok: false, kode: "ARGUMEN_TIDAK_VALID" };
  // Validasi ULANG tanpa efek samping (review #70 S2): kartu `system` tak boleh lahir dari rencana yang
  // tak lolos validator (mis. `sensitif: false` di bawah penilaian daemon). Dipakai salinan bersihnya.
  const v = validasiRencana(o.rencana, repo);
  if (!v.sah) return { ok: false, kode: "ARGUMEN_TIDAK_VALID" };
  // Bukti rencana wajib untuk proyek + repo tujuan ini (review #69 C1).
  if (bukti?.project !== project || bukti?.repo !== repo)
    return { ok: false, kode: "ARGUMEN_TIDAK_VALID" };
  const rencana = v.rencana;
  // #70 C3: basis `main` perencana ikut sidik (rencana sama dari basis lain = penerapan lain).
  const sidik = createHash("sha256")
    .update(
      JSON.stringify([
        project,
        repo,
        rencana,
        bukti.hashBrief,
        bukti.hashSkema,
        bukti.sesi,
        bukti.basis,
      ]),
    )
    .digest("hex");
  const RE_ID: Record<string, RegExp> = { T: /^T-[1-9][0-9]{0,8}$/, APR: /^APR-[1-9][0-9]{0,8}$/ };
  /** ID tercatat (C2) atau buat baru lalu catat. ID tercatat berbentuk salah → galat, bukan dipakai. */
  const pakaiAtauBuat = async (bagian: string, jenis: "T" | "APR", buat: () => Promise<string>) => {
    const ada = o.idAda?.[bagian];
    if (ada !== undefined) {
      if (!RE_ID[jenis]?.test(ada)) throw new GalatIdTercatat();
      return ada;
    }
    const id = await buat();
    o.catatId?.(bagian, id);
    return id;
  };
  const kunci = (bagian: string) => `rencana:${sidik.slice(0, 32)}:${percobaan}:${bagian}`;
  const buktiKartu = {
    hash_brief: bukti.hashBrief,
    hash_skema: bukti.hashSkema,
    basis: bukti.basis,
    sesi: bukti.sesi,
  };
  // Pra-periksa kartu dengan ID task tiruan berpanjang maksimum (ukuran ≥ kartu sebenarnya): rencana
  // yang tak muat ditolak sebelum task apa pun dibuat (validator sudah memeriksa dengan bukti terbesar).
  const bangun = (induk: string, anak: readonly string[]) =>
    bangunKartuRencana(rencana, buktiKartu, induk, anak);
  const pra = bangun(
    tiruanTask(0),
    rencana.anak.map((_, i) => tiruanTask(i)),
  );
  if (!pra.spec.ok) return pra.spec;
  if (!pra.kontrak.ok) return pra.kontrak;

  const induk = await pakaiAtauBuat("induk", "T", () =>
    cairn.buatTask({ project, judul: rencana.judul, repo }, kunci("induk")),
  );
  const anak: string[] = [];
  for (const [i, a] of rencana.anak.entries())
    anak.push(
      await pakaiAtauBuat(`anak:${i}`, "T", () =>
        cairn.buatTask({ project, judul: a.judul, repo, induk }, kunci(`anak:${i}`)),
      ),
    );
  const k = bangun(induk, anak);
  if (!k.spec.ok) return k.spec;
  if (!k.kontrak.ok) return k.kontrak;
  const kartuSpec = k.spec.kartu;
  const kartuKontrak = k.kontrak.kartu;
  const spec = await pakaiAtauBuat("spec", "APR", () =>
    cairn.buatApproval({ task: induk, jenis: "spec", kartu: kartuSpec, percobaan }),
  );
  const kontrak = await pakaiAtauBuat("kontrak", "APR", () =>
    cairn.buatApproval({
      task: induk,
      jenis: "kontrak",
      kartu: kartuKontrak,
      anak: rencana.anak.map((a, i) => ({
        task: anak[i] as string,
        judul: a.judul,
        cakupan: a.cakupan,
      })),
      percobaan,
    }),
  );
  return { ok: true, hasil: { induk, anak, spec, kontrak } };
}
