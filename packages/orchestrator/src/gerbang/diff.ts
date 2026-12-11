import { GalatGit, keGalatGit } from "../git/galat.js";
import { gitOk, type KonfigGit } from "../git/jalankan.js";

const RE_SHA = /^[0-9a-f]{40}$/;
/** Mode git yang dianggap berkas biasa. 120000 (symlink), 160000 (gitlink/submodule), lainnya = aneh. */
const MODE_BIASA = new Set(["100644", "100755"]);
const MODE_KOSONG = "000000";

/**
 * Alasan entri diff dianggap aneh. Entri aneh SELALU dihitung sensitif (§5.1 butir 5, fail-closed).
 * `BINER` = git tetap menulis "Binary files differ" walau `--text` (tak semestinya terjadi).
 */
export type AlasanAneh =
  | "PATH_BUKAN_UTF8"
  | "PATH_KONTROL"
  /** Segmen `.`/`..`/`.git` (tanpa membedakan huruf) atau backslash di path (review r5 S2). */
  | "PATH_TIDAK_SAH"
  | "SYMLINK"
  | "SUBMODULE"
  | "MODE_LAIN"
  | "GANTI_TIPE"
  /** 100644 ↔ 100755 (bit eksekusi berubah). */
  | "MODE_BERUBAH"
  | "BINER"
  /** Isi ber-NUL (biner sungguhan, UTF-16/UTF-32): baris dan TODO tak bisa dinilai dengan benar. */
  | "ISI_NUL"
  /** Isi bukan UTF-8 sah (byte tak sah → U+FFFD saat dekode): baris dan TODO tak bisa dinilai. */
  | "ISI_BUKAN_UTF8";

export interface EntriDiff {
  path: string;
  /** A = tambah, D = hapus, M = ubah, T = ganti tipe. Rename = D + A (`--no-renames`): kedua path dinilai. */
  status: "A" | "D" | "M" | "T";
  modeLama: string;
  modeBaru: string;
  /** Baris tambah/hapus dari patch `--text` (atribut `binary`/`-diff` tak menyembunyikannya). */
  tambah: number;
  hapus: number;
  /** Isi baris yang ditambahkan (tanpa awalan `+`), untuk pemindai TODO. */
  barisTambah: string[];
  /** Total panjang isi baris tambah + hapus (unit kode UTF-16), untuk ukuran (baris raksasa). */
  byteBerubah: number;
  aneh: AlasanAneh[];
}

/** Entri berbentuk sah: path string, daftar, dan angka bulat aman ≥ 0 (fakta rusak = gagal-tertutup). */
export function entriSah(e: unknown): e is EntriDiff {
  const x = e as EntriDiff | null;
  return (
    typeof x?.path === "string" &&
    Array.isArray(x.aneh) &&
    Array.isArray(x.barisTambah) &&
    [x.tambah, x.hapus, x.byteBerubah].every((n) => Number.isSafeInteger(n) && n >= 0)
  );
}

/** Fakta diff `basis...head` di mirror; deterministik untuk (basis, head) yang sama. */
export interface FaktaDiff {
  /** Merge-base tunggal `basis` dan `head` (diff tiga titik). */
  mergeBase: string;
  head: string;
  /** Urut menurut path (urutan git). */
  entri: EntriDiff[];
}

/** Opsi `diff-tree` gerbang (N3b): `.gitattributes` (`binary`, `-diff`, textconv, diff eksternal) tak berpengaruh. */
const OPSI_DIFF = ["-r", "--no-renames", "--no-ext-diff", "--no-textconv", "--text"];

function sha(s: string): string {
  if (!RE_SHA.test(s)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
  return s;
}

function alasanPath(p: string): AlasanAneh[] {
  const a: AlasanAneh[] = [];
  // stdout didekode UTF-8 secara lossy: byte tak sah menjadi U+FFFD.
  if (p.includes("\uFFFD")) a.push("PATH_BUKAN_UTF8");
  // Kontrol (C0/C1), format (bidi 202A–202E/2066–2069, zero-width 200B–200F, FEFF), pemisah baris.
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(p)) a.push("PATH_KONTROL");
  const segmen = p.split("/");
  if (p.includes("\\") || segmen.some((x) => x === "." || x === ".." || x.toLowerCase() === ".git"))
    a.push("PATH_TIDAK_SAH");
  return a;
}

function alasanMode(lama: string, baru: string, status: string): AlasanAneh[] {
  const a: AlasanAneh[] = [];
  const mode = [lama, baru].filter((m) => m !== MODE_KOSONG);
  if (mode.includes("120000")) a.push("SYMLINK");
  if (mode.includes("160000")) a.push("SUBMODULE");
  if (mode.some((m) => !MODE_BIASA.has(m) && m !== "120000" && m !== "160000")) a.push("MODE_LAIN");
  if (status === "T") a.push("GANTI_TIPE");
  if (lama !== MODE_KOSONG && baru !== MODE_KOSONG && lama !== baru && status !== "T")
    a.push("MODE_BERUBAH");
  return a;
}

type EntriRaw = Omit<EntriDiff, "tambah" | "hapus" | "barisTambah" | "byteBerubah">;

/** Parse `diff-tree --raw -z`: `:<mode> <mode> <sha> <sha> <status>\0<path>\0`. Bentuk lain → galat. */
function parseRaw(out: string): EntriRaw[] {
  const bagian = out.split("\0");
  if (bagian.pop() !== "") throw new GalatGit("GIT_GAGAL", "raw tak diakhiri NUL");
  if (bagian.length % 2 !== 0) throw new GalatGit("GIT_GAGAL", "raw ganjil");
  const hasil: EntriRaw[] = [];
  for (let i = 0; i < bagian.length; i += 2) {
    const m = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([ADMT])$/.exec(
      bagian[i] ?? "",
    );
    const path = bagian[i + 1] ?? "";
    // R/C (rename/copy) tak mungkin dengan `--no-renames`; U/X/status lain → bentuk tak dikenal.
    if (!m || path === "") throw new GalatGit("GIT_GAGAL", "entri raw tak dikenali");
    const [, modeLama, modeBaru, , , status] = m as unknown as string[];
    const aneh = [...alasanPath(path), ...alasanMode(modeLama ?? "", modeBaru ?? "", status ?? "")];
    hasil.push({
      path,
      status: status as EntriDiff["status"],
      modeLama: modeLama ?? "",
      modeBaru: modeBaru ?? "",
      aneh,
    });
  }
  return hasil;
}

/**
 * Patch `-p --text -U0` → satu bagian per berkas (urutan sama dengan raw). Bagian dimulai baris
 * `diff --git ` (baris isi selalu berawalan ` `, `+`, `-`, atau `\\`, jadi tak bisa menyamar);
 * setelah `@@` pertama, baris `+`/`-` dihitung. Jumlah bagian ≠ jumlah entri raw → galat.
 */
type BagianPatch = {
  tambah: number;
  hapus: number;
  barisTambah: string[];
  byteBerubah: number;
  biner: boolean;
  nul: boolean;
  bukanUtf8: boolean;
};

function parsePatch(out: string, n: number): BagianPatch[] {
  const bagian: BagianPatch[] = [];
  let kini: (typeof bagian)[number] | undefined;
  let dalamHunk = false;
  for (const baris of out.split("\n")) {
    if (baris.startsWith("diff --git ")) {
      kini = {
        tambah: 0,
        hapus: 0,
        barisTambah: [],
        byteBerubah: 0,
        biner: false,
        nul: false,
        bukanUtf8: false,
      };
      bagian.push(kini);
      dalamHunk = false;
    } else if (!kini) {
      if (baris !== "") throw new GalatGit("GIT_GAGAL", "patch tak diawali header");
    } else if (baris.startsWith("@@")) {
      dalamHunk = true;
    } else if (!dalamHunk) {
      if (/^(Binary files|GIT binary patch)/.test(baris)) kini.biner = true;
    } else if (baris.startsWith("+") || baris.startsWith("-")) {
      if (baris[0] === "+") {
        kini.tambah++;
        kini.barisTambah.push(baris.slice(1));
      } else kini.hapus++;
      kini.byteBerubah += baris.length - 1;
      if (baris.includes("\u0000")) kini.nul = true;
      // stdout didekode UTF-8 secara lossy: byte tak sah menjadi U+FFFD.
      if (baris.includes("\uFFFD")) kini.bukanUtf8 = true;
    }
  }
  if (bagian.length !== n) throw new GalatGit("GIT_GAGAL", "patch dan raw tak cocok");
  return bagian;
}

/** Bagian patch per entri raw: ganti tipe (`T`) ditulis git sebagai DUA bagian (hapus + tambah). */
function gabungPatch(r: EntriRaw[], p: ReturnType<typeof parsePatch>) {
  let i = 0;
  return r.map((e) => {
    const n = e.status === "T" ? 2 : 1;
    const bagian = p.slice(i, i + n);
    i += n;
    return {
      tambah: bagian.reduce((a, b) => a + b.tambah, 0),
      hapus: bagian.reduce((a, b) => a + b.hapus, 0),
      barisTambah: bagian.flatMap((b) => b.barisTambah),
      byteBerubah: bagian.reduce((a, b) => a + b.byteBerubah, 0),
      biner: bagian.some((b) => b.biner),
      nul: bagian.some((b) => b.nul),
      bukanUtf8: bagian.some((b) => b.bukanUtf8),
    };
  });
}

/**
 * Batas patch bawaan (DoS, #50 S50-1; §10.3 Y8): 4 MiB (patch 5,59 juta baris kosong ±11 MiB butuh ±1,9 dtk
 * diproses). PR antrean dibatasi 400 baris di luar lockfile/tes; `pnpm-lock.yaml` seneschal ±70 KiB.
 * Melebihi → `GIT_KELUARAN_TERLALU_BESAR` (gerbang menolak).
 */
export const BATAS_PATCH_BYTE = 4 << 20;

/**
 * Fakta diff `basis...head` dari mirror milik daemon (bukan clone sesi): `merge-base --all` harus tepat
 * satu, lalu `diff-tree` (plumbing; tak membaca `diff.*` porcelain) `--raw -z` dan patch `-p -U0`,
 * keduanya `--no-renames --text --no-textconv --no-ext-diff` (N3b). `--numstat` tidak dipakai: ia
 * tetap melaporkan biner (`-`) walau `--text`. Keluaran raw dibatasi `batasKeluaranByte`, patch
 * `batasPatchByte` (melebihi = galat, bukan dipotong). Melempar `GalatGit`.
 */
export async function ambilFaktaDiff(
  k: KonfigGit,
  mirror: string,
  basis: string,
  head: string,
  batasPatchByte = BATAS_PATCH_BYTE,
): Promise<FaktaDiff> {
  try {
    const g = { gitDir: mirror };
    // Objek hilang/bukan commit = REF_SALAH, dibedakan dari "tanpa leluhur bersama".
    for (const x of [sha(basis), sha(head)])
      await gitOk(k, ["rev-parse", "--verify", "--quiet", `${x}^{commit}`], "REF_SALAH", g);
    const mb = (await gitOk(k, ["merge-base", "--all", basis, head], "BASIS_BUKAN_LELUHUR", g))
      .split("\n")
      .filter(Boolean);
    // Criss-cross (beberapa merge-base) = basis diff ambigu → tolak.
    if (mb.length !== 1 || !RE_SHA.test(mb[0] ?? "")) throw new GalatGit("BASIS_BUKAN_LELUHUR");
    const dasar = mb[0] as string;
    const [raw, patch] = await Promise.all([
      gitOk(
        k,
        ["diff-tree", ...OPSI_DIFF, "-z", "--raw", "--no-abbrev", dasar, head, "--"],
        "GIT_GAGAL",
        g,
      ),
      gitOk(
        k,
        ["diff-tree", ...OPSI_DIFF, "-p", "-U0", "--no-color", dasar, head, "--"],
        "GIT_GAGAL",
        {
          ...g,
          batasKeluaranByte: batasPatchByte,
        },
      ),
    ]);
    const r = parseRaw(raw);
    const p = gabungPatch(
      r,
      parsePatch(
        patch,
        r.reduce((n, e) => n + (e.status === "T" ? 2 : 1), 0),
      ),
    );
    const entri = r.map((e, i) => {
      const { tambah, hapus, barisTambah, byteBerubah, biner, nul, bukanUtf8 } = p[
        i
      ] as (typeof p)[number];
      const aneh: AlasanAneh[] = [...e.aneh];
      if (biner) aneh.push("BINER");
      if (nul) aneh.push("ISI_NUL");
      if (bukanUtf8) aneh.push("ISI_BUKAN_UTF8");
      return { ...e, tambah, hapus, barisTambah, byteBerubah, aneh };
    });
    return { mergeBase: dasar, head, entri };
  } catch (e) {
    throw keGalatGit(e);
  }
}
