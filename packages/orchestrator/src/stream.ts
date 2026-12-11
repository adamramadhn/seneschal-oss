import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { RE_UUID } from "./argumen.js";
import { GalatRunner } from "./galat.js";

/** Isi stream TAK TEPERCAYA: hanya field ringkas ini yang diambil. */
export interface HasilAkhir {
  subtype: string;
  isError: boolean;
  hasil?: string;
  numTurns?: number;
  durasiMs?: number;
  biayaUsd?: number;
  /**
   * `structured_output` (keluaran `--json-schema`, perencana/reviewer). TAK TEPERCAYA: pemanggil wajib
   * memvalidasinya sendiri. Hanya objek ≤ `maksTerstruktur` byte JSON; selain itu `terstrukturDitolak`.
   */
  terstruktur?: Record<string, unknown>;
  terstrukturDitolak?: boolean;
}

/**
 * Event stream-json `rate_limit_event` (riset ToS M5b): `status` (`allowed`, `allowed_warning`, `rejected`,
 * …), `resetsAt` (detik epoch), `rateLimitType`. Field boleh di akar event atau di `rate_limit_info`.
 * TAK TEPERCAYA (stdout sesi): hanya dipakai untuk MENUNDA kerja, tak pernah untuk melonggarkan apa pun.
 */
export interface BatasLajuStream {
  /** Ada event berstatus `rejected` (limit kena) di stream ini. */
  ditolak: boolean;
  /** `resetsAt` terbesar dari event yang ditolak (ms epoch), bila sah. */
  resetsAtMs?: number;
  /** `rateLimitType` event ditolak terakhir (≤ 64 karakter, `[A-Za-z0-9_]`). */
  jenis?: string;
}

export interface RingkasanStream {
  sessionId?: string;
  /** Rate limit dari `rate_limit_event` (hanya bila ada event). */
  batasLaju?: BatasLajuStream;
  /** `model` dari baris `system/init` pertama (≤ 128 karakter); bukti, bukan otorisasi. */
  modelInit?: string;
  /** Result PERTAMA; hanya bermakna bila `jumlahHasil === 1`. */
  hasil?: HasilAkhir;
  /** Semua baris `type:"result"`, termasuk yang cacat. Stdout diwarisi keturunan, jadi lebih dari satu = tak tepercaya. */
  jumlahHasil: number;
  sesiTidakCocok: boolean;
  baris: number;
  barisRusak: number;
  barisTerlaluPanjang: number;
  /** Berhenti karena batas byte/baris total, bukan karena akhir berkas. */
  terpotong: boolean;
  /**
   * Titik lanjut tail: awal baris yang belum utuh, ATAU ujung bagian yang sudah dibuang bila tail berhenti
   * di tengah baris raksasa (`buangBerlanjut`). Simpan seluruh ringkasan untuk tail ulang (`lanjutDari`).
   */
  offsetAkhir: number;
  /** Offset awal tail PERTAMA: anggaran `maksByte` dihitung dari sini (absolut, lintas tail ulang). */
  offsetAwal: number;
  /** Tail berhenti di tengah baris yang sedang dibuang (lebih panjang dari `maksBaris`/`maksByte`). */
  buangBerlanjut: boolean;
  /** Awalan baris yang sedang dibuang memuat `"type":"result"` (Q2): dihitung sebagai result saat baris berakhir. */
  buangResult: boolean;
  /** Identitas berkas (dev, ino) saat dibaca; tail ulang wajib berkas yang sama. */
  identitas?: { dev: number; ino: number };
  /**
   * `sesiDiminta` yang dipakai SEMUA tail ringkasan ini (tak ada = `session_id` tak dicocokkan, jadi
   * `sesiTidakCocok` tak bermakna untuk sesi tertentu). Tail ulang wajib memakai nilai yang sama.
   */
  sesiDiminta?: string;
  /**
   * Ringkasan FINAL (review #95 W1): dibaca dengan `selesai: true`, tidak terpotong, dan sampai akhir berkas
   * saat dibaca (bukan berhenti di `sampaiOffset` yang lebih kecil dari ukuran). Hanya ringkasan final yang
   * boleh menjadi bukti `--resume` (`jejakDariStream`). Final hanya berlaku SAAT dibaca: penulis wajib sudah
   * berhenti sebelum pembacaan (unit inactive/failed, cgroup kosong).
   */
  final: boolean;
  /**
   * Dibaca dengan `selesai: true` (review #95 W2): sisa baris di `sampaiOffset` sudah diproses sebagai baris
   * utuh dan status buang dilepas, jadi ringkasan ini TIDAK bisa dilanjutkan (final atau tidak); lanjutan
   * hanya dari tail tanpa `selesai`, agar rantai tail sama dengan satu kali baca.
   */
  ditutup: boolean;
}

export interface BatasStream {
  maksBaris: number;
  maksByte: number;
  maksJumlahBaris: number;
  maksHasil: number;
  maksTerstruktur: number;
}
export const BATAS_BAWAAN: BatasStream = {
  maksBaris: 1024 * 1024,
  maksByte: 256 * 1024 * 1024,
  maksJumlahBaris: 500_000,
  maksHasil: 2000,
  maksTerstruktur: 64 * 1024,
};

export interface OpsiBaca {
  offset?: number;
  /**
   * Tail ulang (P4, mis. sesudah daemon restart): lanjutkan dari ringkasan sebelumnya. Offset, hitungan
   * (result, baris, sesi), anggaran byte absolut, dan status baris yang sedang dibuang dibawa; berkas
   * wajib sama (dev+ino) → selain itu `BERKAS_STREAM_TIDAK_VALID`. Tak boleh bersama `offset`.
   * Berkas yang dipotong di bawah `offsetAkhir` juga ditolak, tetapi truncate lalu tulis ulang MELEWATI
   * offset tak terdeteksi (inode sama): rotasi log sesi wajib rename/`create`, **tanpa `copytruncate`**
   * (review #85 C1, `deploy/README.md`).
   */
  lanjutDari?: RingkasanStream;
  /** Bila diberikan, session_id stream harus sama persis (UUID yang diminta daemon). */
  sesiDiminta?: string;
  /** Jangan baca melewati offset ini (ukuran berkas saat pemimpin proses keluar). */
  sampaiOffset?: number;
  /** Proses itu sudah berakhir: baris terakhir tanpa newline ikut diproses. */
  selesai?: boolean;
  batas?: Partial<BatasStream>;
}

/** `"type":"result"` di awal baris JSON (spasi bebas); dipakai untuk baris yang dibuang (Q2). */
const RE_TIPE_RESULT = /"type"\s*:\s*"result"/;

const angka = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

/** Ringkasan yang dikembalikan `bacaStream` (dibekukan). Objek rakitan/cast tak pernah terdaftar. */
const terdaftar = new WeakSet<object>();

/**
 * `true` hanya untuk objek ringkasan yang dikembalikan `bacaStream` (review #95 C1, M5a3-4): bukti `--resume`
 * (`jejakDariStream`) tak bisa dirakit/di-cast. Ringkasan dibekukan (dangkal + `hasil`/`identitas`), jadi
 * `final`/hitungan tak bisa diubah sesudahnya; `lanjutDari` menyalin.
 */
export function ringkasanAsli(r: unknown): r is RingkasanStream {
  return typeof r === "object" && r !== null && terdaftar.has(r);
}

/** Baca stream dari `offset`, per baris, memori terbatas (baris raksasa dibuang tanpa di-buffer). */
export async function bacaStream(path: string, opsi: OpsiBaca = {}): Promise<RingkasanStream> {
  const b = { ...BATAS_BAWAAN, ...opsi.batas };
  const lanjut = opsi.lanjutDari;
  // Review #105 B1: `lanjutDari` rakitan akan disebar, dibekukan, lalu didaftarkan sebagai ringkasan asli
  // (brand tercuci). Hanya ringkasan yang dikembalikan `bacaStream` boleh dilanjutkan.
  if (lanjut !== undefined && !terdaftar.has(lanjut as object))
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "lanjutDari bukan hasil bacaStream");
  if (lanjut !== undefined && opsi.offset !== undefined)
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "offset dan lanjutDari tak boleh bersamaan");
  if (lanjut?.terpotong)
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "stream sudah terpotong: tak bisa dilanjutkan");
  if (lanjut !== undefined && lanjut.ditutup !== false)
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "stream sudah ditutup: tak bisa dilanjutkan");
  // `sessionId`/`sesiTidakCocok` yang dibawa dihitung dengan `sesiDiminta` tail sebelumnya.
  if (lanjut !== undefined && lanjut.sesiDiminta !== opsi.sesiDiminta)
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "tail ulang: sesiDiminta berbeda");
  const offset = lanjut?.offsetAkhir ?? opsi.offset ?? 0;
  const r: RingkasanStream = lanjut
    ? { ...lanjut, ...(lanjut.hasil && { hasil: { ...lanjut.hasil } }) }
    : {
        jumlahHasil: 0,
        sesiTidakCocok: false,
        baris: 0,
        barisRusak: 0,
        barisTerlaluPanjang: 0,
        terpotong: false,
        offsetAkhir: offset,
        offsetAwal: offset,
        buangBerlanjut: false,
        buangResult: false,
        final: false,
        ditutup: false,
        ...(opsi.sesiDiminta !== undefined && { sesiDiminta: opsi.sesiDiminta }),
      };
  const catatSesi = (v: unknown) => {
    if (v === undefined) return; // hilang: runner menolak karena sessionId tak terbukti
    if (typeof v !== "string") {
      r.sesiTidakCocok = true; // ada tapi bukan string = tidak cocok
      return;
    }
    if (opsi.sesiDiminta !== undefined) {
      if (v === opsi.sesiDiminta) r.sessionId = v;
      else r.sesiTidakCocok = true;
    } else if (RE_UUID.test(v)) r.sessionId ??= v;
    else r.barisRusak++;
  };
  const catatBatasLaju = (x: Record<string, unknown>) => {
    const info =
      typeof x.rate_limit_info === "object" && x.rate_limit_info !== null
        ? (x.rate_limit_info as Record<string, unknown>)
        : x;
    const status = info.status;
    if (typeof status !== "string") return;
    const bl: BatasLajuStream = r.batasLaju ? { ...r.batasLaju } : { ditolak: false };
    // Review #108 S1: HANYA `rejected` = limit kena; status lain/tak dikenal tak menutupi kode lain.
    if (status === "rejected") {
      bl.ditolak = true;
      const s = info.resetsAt;
      // Detik epoch masuk akal (2020..2100); selain itu diabaikan (pemanggil memakai jeda bawaan).
      if (
        typeof s === "number" &&
        Number.isSafeInteger(s) &&
        s > 1_577_836_800 &&
        s < 4_102_444_800
      )
        bl.resetsAtMs = Math.max(bl.resetsAtMs ?? 0, s * 1000);
      const j = info.rateLimitType;
      if (typeof j === "string" && /^[A-Za-z0-9_]{1,64}$/.test(j)) bl.jenis = j;
    }
    r.batasLaju = bl;
  };
  const proses = (teks: string) => {
    let o: unknown;
    try {
      o = JSON.parse(teks);
    } catch {
      r.barisRusak++;
      return;
    }
    if (typeof o !== "object" || o === null || Array.isArray(o)) {
      r.barisRusak++;
      return;
    }
    const x = o as Record<string, unknown>;
    if (x.type === "system" && x.subtype === "init") {
      catatSesi(x.session_id);
      if (r.modelInit === undefined && typeof x.model === "string")
        r.modelInit = x.model.slice(0, 128);
    } else if (x.type === "rate_limit_event") {
      catatBatasLaju(x);
    } else if (x.type === "result") {
      r.jumlahHasil++;
      if (typeof x.subtype !== "string" || typeof x.is_error !== "boolean") {
        r.barisRusak++;
        return;
      }
      if (r.jumlahHasil > 1) return; // ganda: yang pertama dipertahankan, runner menolak seluruhnya
      r.hasil = {
        subtype: x.subtype.slice(0, 64),
        isError: x.is_error,
        hasil: typeof x.result === "string" ? x.result.slice(0, b.maksHasil) : undefined,
        numTurns: angka(x.num_turns),
        durasiMs: angka(x.duration_ms),
        biayaUsd: angka(x.total_cost_usd),
      };
      const so = x.structured_output;
      if (so !== undefined) {
        const objek = typeof so === "object" && so !== null && !Array.isArray(so);
        if (objek && JSON.stringify(so).length <= b.maksTerstruktur) {
          r.hasil.terstruktur = so as Record<string, unknown>;
        } else r.hasil.terstrukturDitolak = true;
      }
      catatSesi(x.session_id);
    }
  };

  let fh: Awaited<ReturnType<typeof open>>;
  try {
    fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new GalatRunner("BERKAS_STREAM_TIDAK_VALID", "berkas stream tidak bisa dibuka");
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) {
      throw new GalatRunner("BERKAS_STREAM_TIDAK_VALID", "stream bukan berkas biasa");
    }
    const identitas = { dev: Number(st.dev), ino: Number(st.ino) };
    if (
      lanjut &&
      (lanjut.identitas?.dev !== identitas.dev || lanjut.identitas?.ino !== identitas.ino)
    )
      throw new GalatRunner("BERKAS_STREAM_TIDAK_VALID", "tail ulang: berkas stream berbeda");
    // Inode sama tetapi berkas DIPOTONG (truncate lalu tulis ulang): isi sebelum offset yang sudah
    // dihitung tak lagi sama → jangan lanjutkan (review #82 S2).
    if (lanjut && st.size < lanjut.offsetAkhir)
      throw new GalatRunner("BERKAS_STREAM_TIDAK_VALID", "tail ulang: berkas stream dipotong");
    r.identitas = identitas;
    let potongan: Buffer[] = [];
    let panjang = 0;
    // Baris raksasa yang mulai di tail sebelumnya tetap dibuang sampai newline berikutnya (P4).
    let buang = r.buangBerlanjut;
    let buangResult = r.buangResult;
    const akhiri = () => {
      r.baris++;
      if (buang) {
        r.barisTerlaluPanjang++;
        // Q2: result yang dibuang tetap dihitung (tak bisa menyembunyikan result kedua/asli).
        if (buangResult) {
          r.jumlahHasil++;
          r.barisRusak++;
        }
      } else if (panjang > 0) proses(Buffer.concat(potongan).toString("utf8"));
      potongan = [];
      panjang = 0;
      buang = false;
      buangResult = false;
    };
    const buf = Buffer.allocUnsafe(64 * 1024);
    let pos = offset;
    const sampai = opsi.sampaiOffset ?? Number.POSITIVE_INFINITY;
    // Anggaran byte ABSOLUT dari awal tail pertama: tail ulang tak mendapat anggaran baru.
    const batasMaks = r.offsetAwal + b.maksByte;
    const batasPos = Math.min(batasMaks, sampai);
    baca: while (true) {
      // Batas jumlah baris diperiksa SEBELUM baris berikut diproses, juga di awal tail ulang
      // (`lanjutDari`, review #85 S-2): ringkasan yang sudah mencapai N baris tak menerima baris ke-N+1.
      // Terpotong hanya bila memang masih ada data (dalam `sampaiOffset`) sesudah baris ke-N (#82 C2).
      if (r.baris >= b.maksJumlahBaris) {
        r.terpotong = Math.min((await fh.stat()).size, sampai) > pos;
        break;
      }
      if (pos >= batasPos) {
        // P6: terpotong hanya bila batas byte yang mengikat DAN memang masih ada data sesudahnya (bukan
        // sekadar `sampaiOffset == batas` atau berkas berakhir tepat di batas).
        if (batasMaks < sampai) r.terpotong = Math.min((await fh.stat()).size, sampai) > pos;
        break;
      }
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, batasPos - pos), pos);
      if (bytesRead === 0) break;
      let mulai = 0;
      const tambah = (akhir: number) => {
        const n = akhir - mulai;
        if (buang || n <= 0) return;
        if (panjang + n > b.maksBaris) {
          // Q2: periksa AWALAN baris yang akan dibuang (≤ 1 KiB) untuk `"type":"result"`.
          const awal = Buffer.concat([...potongan, buf.subarray(mulai, akhir)]).subarray(0, 1024);
          buangResult = RE_TIPE_RESULT.test(awal.toString("latin1"));
          buang = true;
          potongan = [];
        } else {
          potongan.push(Buffer.from(buf.subarray(mulai, akhir)));
          panjang += n;
        }
      };
      for (let i = 0; i < bytesRead; i++) {
        if (buf[i] !== 10) continue;
        tambah(i);
        akhiri();
        mulai = i + 1;
        r.offsetAkhir = pos + i + 1;
        if (r.baris >= b.maksJumlahBaris) {
          pos += i + 1; // potongan/panjang sudah kosong (akhiri); batas diperiksa di awal loop
          continue baca;
        }
      }
      tambah(bytesRead);
      pos += bytesRead;
    }
    if (opsi.selesai && !r.terpotong && (panjang > 0 || buang)) {
      akhiri();
      r.offsetAkhir = pos;
    } else if (buang && !r.terpotong) {
      // Berhenti di tengah baris yang sedang dibuang: lanjutkan SESUDAH bagian yang sudah dibuang (tak
      // membaca ulang; baris lebih panjang dari anggaran baca tak membuat tail macet).
      r.offsetAkhir = pos;
    }
    r.buangBerlanjut = buang && !r.terpotong && !opsi.selesai;
    r.buangResult = r.buangBerlanjut && buangResult;
    // Final hanya bila seluruh berkas (saat ini) sudah diproses: `sampaiOffset` < ukuran = sisa tak terbaca.
    r.final = opsi.selesai === true && !r.terpotong && r.offsetAkhir >= (await fh.stat()).size;
    r.ditutup = opsi.selesai === true;
  } finally {
    await fh.close();
  }
  if (r.hasil) Object.freeze(r.hasil);
  if (r.identitas) Object.freeze(r.identitas);
  Object.freeze(r);
  terdaftar.add(r);
  return r;
}
