// Helper root sesi Seneschal (MS1a, T4): ExecStartPre= / ExecStopPost= unit LUAR seneschal-sesi-<slot>@ (root,
// tanpa opsi namespace dan tanpa awalan "+"; sandbox ada di unit kotak terpisah, MS1b-5), TANPA sandbox.
// Argumen hanya: pra|pasca <slot> <id> (%j %i, divalidasi regex). Semua operasi relatif fd direktori
// (`/proc/self/fd/<fd>/<nama>` + O_NOFOLLOW = openat tanpa mengikuti symlink), idempoten, dan tidak
// menulis ke stdout (stdout unit = berkas stream sesi).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fchownSync,
  fstatSync,
  futimesSync,
  constants as K,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { pathToFileURL } from "node:url";
import {
  barisStatus,
  CONFIG_RO,
  GalatSesi,
  isiMcpSesi,
  JALUR,
  MAKS,
  mountDi,
  pohonSesi,
  SLOT,
  validasiDeps,
  validasiSlotId,
} from "./sesi-lib.mjs";

/** Project id XFS per slot (satu sesi per slot); batasnya diatur sekali saat pasang (README). */
export const PROJID = Object.freeze({ p1: 1001, p2: 1002, rev: 1003, plan: 1004 });
const DI = (fd, nama) => `/proc/self/fd/${fd}/${nama}`;

/** Konteks produksi; tes mengganti path, pemilik, dan aksi eksternal. */
export function konteksProduksi() {
  return {
    spool: JALUR.spool,
    logSesi: JALUR.logSesi,
    uidRoot: 0,
    fsSpool: "xfs",
    mountinfo: () => readFileSync("/proc/self/mountinfo", "utf8"),
    akun: (slot) => {
      const ag = akunGetent(`seneschal-agent-${slot}`);
      const sen = akunGetent("seneschal");
      if (ag.uid === sen.uid || ag.gid === sen.gid) throw new GalatSesi("AKUN_TIDAK_ADA");
      return { ag, sen };
    },
    /**
     * Project id (+ PROJINHERIT untuk direktori, agar isi barunya mewarisi project) lewat ioctl
     * FS_IOC_FSGETXATTR/FSSETXATTR langsung pada fd 3 (python3 fcntl.ioctl; Node tak punya ioctl). Bukan
     * xfs_io: sejak xfsprogs 6.18 `chattr` memakai file_getattr/file_setattr pada JALUR dengan
     * AT_SYMLINK_NOFOLLOW, sehingga /proc/self/fd/3 = magic link procfs itu sendiri → EOPNOTSUPP (MS2 p3).
     */
    setProject: (fd, projid, dir = true) =>
      jalankan(
        "/usr/bin/python3",
        ["-I", "-S", "-c", SKRIP_PROJECT, String(projid), dir ? "1" : "0"],
        fd,
        "XFS_GAGAL",
      ),
    hapus: (fdInduk, nama, batasMs) =>
      jalankan(
        "/usr/bin/rm",
        ["-rf", "--one-file-system", "--", `/proc/self/fd/3/${nama}`],
        fdInduk,
        "HAPUS_GAGAL",
        batasMs,
      ),
    sekarang: () => new Date().toISOString(),
    cacheDeps: JALUR.cacheDeps,
    bangunDeps: bangunDepsProduksi,
    ekstrakDeps: (fdCache, tar, tujuan) =>
      jalankan(
        "/usr/bin/python3",
        [
          "-I",
          "-S",
          "-c",
          SKRIP_EKSTRAK_DEPS,
          tar,
          tujuan,
          String(DEPS.maksByte),
          String(DEPS.maksBerkas),
        ],
        fdCache,
        "DEPS_TIDAK_VALID",
        DEPS.batasEkstrakMs,
      ),
    catat: (baris) => process.stderr.write(baris),
    /**
     * Hasil unit kotak (S2): Result/ExecMainCode/ExecMainStatus dibaca sebelum reset-failed. Kotak tanpa
     * CollectMode, jadi unit yang gagal tetap termuat sampai dibaca di sini; yang sukses boleh sudah di-GC
     * (systemctl show lalu memberi nilai bawaan "success"/0).
     */
    hasilKotak: (slot, id) => {
      const unit = `seneschal-kotak-${slot}@${id}.service`;
      const r = spawnSync(
        "/usr/bin/systemctl",
        ["show", unit, "-p", "Result", "-p", "ExecMainCode", "-p", "ExecMainStatus"],
        { encoding: "utf8", env: {}, timeout: 30_000 },
      );
      const p = Object.fromEntries(
        (r.status === 0 ? r.stdout : "")
          .split("\n")
          .map((b) => [b.split("=")[0], b.slice(b.indexOf("=") + 1)]),
      );
      spawnSync("/usr/bin/systemctl", ["reset-failed", unit], { env: {}, timeout: 30_000 });
      return { hasil: p.Result, kode: p.ExecMainCode, status: p.ExecMainStatus };
    },
  };
}

/**
 * fsxattr (28 B: xflags, extsize, nextents, projid, cowextsize, pad[8]) pada fd 3: set projid (+ FS_XFLAG_
 * PROJINHERIT 0x200 bila argv[2] == "1"), lalu baca ulang dan verifikasi. _IOR/_IOW('X', 31/32, 28).
 */
export const SKRIP_PROJECT = `import fcntl, struct, sys
GET, SET, INHERIT = 0x801C581F, 0x401C5820, 0x200
proj, inherit = int(sys.argv[1]), sys.argv[2] == "1"
def io(nama, req, buf, ubah=False):
    try:
        fcntl.ioctl(3, req, buf, ubah)
    except OSError as e:
        sys.exit(f"{nama}: errno {e.errno} ({e.strerror})")
buf = bytearray(28)
io("FS_IOC_FSGETXATTR", GET, buf, True)
xf, ext, nx, _, cow = struct.unpack_from("=5I", buf)
struct.pack_into("=5I", buf, 0, xf | (INHERIT if inherit else 0), ext, nx, proj, cow)
io("FS_IOC_FSSETXATTR", SET, buf)
cek = bytearray(28)
io("FS_IOC_FSGETXATTR", GET, cek, True)
xf2, _, _, p2, _ = struct.unpack_from("=5I", cek)
if p2 != proj or (inherit and not xf2 & INHERIT):
    sys.exit(f"verifikasi: projid {p2} xflags {xf2:#x}")
`;

/**
 * Program eksternal tanpa shell; fd diwariskan sebagai fd 3 sehingga path tak di-resolve ulang. stderr-nya
 * (dipotong) ikut di galat agar tampil di log/journal.
 */
export function jalankan(biner, argv, fd, kode, batasMs = 120_000) {
  const r = spawnSync(biner, argv, {
    stdio: ["ignore", "ignore", "pipe", fd],
    env: {},
    timeout: batasMs,
    encoding: "utf8",
    maxBuffer: 64 * 1024,
  });
  if (r.status !== 0) {
    const ekor = (r.stderr ?? "").slice(-240);
    throw new GalatSesi(kode, `${biner}: ${r.error?.code ?? `status ${r.status}`}: ${ekor}`);
  }
}

function akunGetent(nama) {
  const r = spawnSync("/usr/bin/getent", ["passwd", nama], {
    encoding: "utf8",
    env: {},
    timeout: 10_000,
  });
  const f = r.status === 0 ? r.stdout.trim().split(":") : [];
  const [uid, gid] = [Number(f[2]), Number(f[3])];
  if (f[0] !== nama || !(uid > 0 && gid > 0 && Number.isInteger(uid) && Number.isInteger(gid))) {
    throw new GalatSesi("AKUN_TIDAK_ADA");
  }
  return { uid, gid };
}

/**
 * Buka direktori (O_NOFOLLOW) dan periksa pemilik ∈ `uid`; `cekTulis`: tanpa izin tulis g/o (direktori
 * milik root/daemon). Direktori milik uid slot tak dicek modenya (dipaksa ulang oleh helper).
 */
function bukaDir(fds, path, uid, kode = "DIR_TIDAK_VALID", cekTulis = true) {
  let fd;
  try {
    fd = openSync(path, K.O_RDONLY | K.O_DIRECTORY | K.O_NOFOLLOW);
  } catch {
    throw new GalatSesi(kode);
  }
  fds.push(fd);
  const st = fstatSync(fd);
  if (!uid.includes(st.uid) || (cekTulis && (st.mode & 0o022) !== 0)) throw new GalatSesi(kode);
  return fd;
}

/** Buka berkas biasa (O_NOFOLLOW|O_NONBLOCK) berpemilik `uid`, satu tautan keras; null bila tak ada. */
function bukaBerkas(fds, path, uid, kode, flag = K.O_RDONLY, buat = false) {
  let fd;
  try {
    fd = openSync(path, flag | K.O_NOFOLLOW | K.O_NONBLOCK | (buat ? K.O_CREAT : 0), 0o640);
  } catch (e) {
    if (e.code === "ENOENT" && !buat) return null;
    throw new GalatSesi(kode);
  }
  fds.push(fd);
  const st = fstatSync(fd);
  if (!st.isFile() || st.uid !== uid || st.nlink !== 1) throw new GalatSesi(kode);
  return fd;
}

/**
 * Rantai spool → sesi → <id>; null bila <id> belum/tidak ada (pasca). Spool harus titik mount XFS dengan
 * project quota aktif. `sesi/` = root:seneschal 1770: daemon bisa membuat <id> baru, tetapi sticky bit
 * mencegahnya mengganti nama/menghapus <id> setelah pra menjadikannya milik root. <id> milik seneschal
 * (sebelum giliran pertama) atau root (sesudahnya), tanpa tulis g/o.
 */
function bukaPohon(c, fds, id, sen, wajib) {
  const m = mountDi(c.mountinfo(), c.spool);
  if (!m || m.fstype !== c.fsSpool) throw new GalatSesi("SPOOL_BUKAN_XFS");
  if (!m.superOpsi.some((o) => o === "prjquota" || o === "pquota")) {
    throw new GalatSesi("SPOOL_TANPA_KUOTA");
  }
  const fdSesi = bukaDir(
    fds,
    DI(bukaDir(fds, c.spool, [c.uidRoot]), "sesi"),
    [c.uidRoot],
    "DIR_TIDAK_VALID",
    false,
  );
  const st = fstatSync(fdSesi);
  if (st.gid !== sen.gid || (st.mode & 0o7777) !== 0o1770) throw new GalatSesi("DIR_TIDAK_VALID");
  try {
    return { fdSesi, fdId: bukaDir(fds, DI(fdSesi, id), [c.uidRoot, sen.uid]) };
  } catch (e) {
    if (wajib) throw e;
    return null;
  }
}

/** Buat (bila belum ada) dan buka subdirektori milik uid slot; mode/grup dipaksa tiap giliran. */
function subdir(c, fds, fdId, nama, ag, gid, mode) {
  let baru = false;
  try {
    mkdirSync(DI(fdId, nama), 0o700);
    baru = true;
  } catch (e) {
    if (e.code !== "EEXIST") throw new GalatSesi("DIR_TIDAK_VALID");
  }
  // Baru dibuat → milik root; sudah ada → harus milik uid slot ini (bukan slot lain dengan id sama).
  const fd = bukaDir(fds, DI(fdId, nama), [baru ? c.uidRoot : ag.uid], "DIR_TIDAK_VALID", false);
  fchownSync(fd, ag.uid, gid);
  fchmodSync(fd, mode);
  return { fd, baru };
}

const BERKAS_RO = ["settings.json", "CLAUDE.md"];

/** Titik bind berkas pengendali di config: dibuat milik root; yang sudah ada harus milik root, jenis sama. */
function placeholder(c, fds, fdConfig) {
  for (const nama of CONFIG_RO) {
    const dir = !BERKAS_RO.includes(nama);
    const p = DI(fdConfig, nama);
    try {
      if (dir) mkdirSync(p, 0o555);
      else closeSync(openSync(p, K.O_WRONLY | K.O_CREAT | K.O_EXCL | K.O_NOFOLLOW, 0o444));
    } catch (e) {
      if (e.code !== "EEXIST") throw new GalatSesi("CONFIG_TIDAK_VALID");
    }
    const fd = dir
      ? bukaDir(fds, p, [c.uidRoot], "CONFIG_TIDAK_VALID")
      : bukaBerkas(fds, p, c.uidRoot, "CONFIG_TIDAK_VALID");
    if (fd === null) throw new GalatSesi("CONFIG_TIDAK_VALID");
    fchmodSync(fd, dir ? 0o555 : 0o444);
  }
}

/** Berkas log sesi di direktori milik root: root:seneschal 0640 agar daemon bisa membaca. */
function berkasLog(c, fds, id, sen, akhiran, flag) {
  const fdLog = bukaDir(fds, c.logSesi, [c.uidRoot], "LOG_TIDAK_VALID");
  const fd = bukaBerkas(
    fds,
    DI(fdLog, `${id}${akhiran}`),
    c.uidRoot,
    "LOG_TIDAK_VALID",
    flag,
    true,
  );
  fchownSync(fd, c.uidRoot, sen.gid);
  fchmodSync(fd, 0o640);
  return fd;
}

const SLOT_SEMUA = Object.keys(PROJID);

/** akar/<slot> (root, tanpa tulis g/o; dibuat siapkan-spool, daemon tak bisa membuat entri di sana). */
function bukaAkarSlot(c, fds, slot) {
  const fdAkar = bukaDir(fds, DI(bukaDir(fds, c.spool, [c.uidRoot]), "akar"), [c.uidRoot]);
  return bukaDir(fds, DI(fdAkar, slot), [c.uidRoot]);
}

function adaEntri(fd, nama) {
  try {
    lstatSync(DI(fd, nama));
    return true;
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw new GalatSesi("DIR_TIDAK_VALID");
  }
}

/**
 * Klaim slot atas <id> SEBELUM mutasi apa pun (W1/S5 review #56 r2): sumber kotak `akar/<slot>/<id>`
 * (root:seneschal 0750) dibuat hanya oleh pra slot ini. Slot lain sudah punya `akar/<lain>/<id>` →
 * SLOT_BEDA; <id> sudah terkunci (giliran berikut) tetapi sumber slot ini belum ada → SLOT_BEDA. Pemeriksaan
 * diulang sesudah mkdir: dua pra slot berbeda yang berlomba sama-sama gagal (direktori kosongnya dihapus).
 */
function klaimSlot(c, fds, slot, id, terkunci) {
  const lain = () => SLOT_SEMUA.some((s) => s !== slot && adaEntri(bukaAkarSlot(c, fds, s), id));
  if (lain()) throw new GalatSesi("SLOT_BEDA");
  const fdSlot = bukaAkarSlot(c, fds, slot);
  let baru = false;
  try {
    mkdirSync(DI(fdSlot, id), 0o700);
    baru = true;
  } catch (e) {
    if (e.code !== "EEXIST") throw new GalatSesi("DIR_TIDAK_VALID");
  }
  const batal = () => {
    if (baru) rmdirSync(DI(fdSlot, id));
    throw new GalatSesi("SLOT_BEDA");
  };
  if (baru && terkunci) batal();
  const fd = bukaDir(fds, DI(fdSlot, id), [c.uidRoot]);
  if (lain()) batal();
  return fd;
}

/** <id> milik daemon hanya boleh berisi `masuk` (sumber lain tak pernah di-bind; tanaman = tanda bahaya). */
function periksaIsiId(fdId) {
  for (const nama of readdirSync(`/proc/self/fd/${fdId}`)) {
    if (nama !== "masuk") throw new GalatSesi("POHON_TIDAK_VALID");
  }
}

/**
 * Kunci <id> sebelum apa pun (model ancaman: daemon disusupi tak boleh membuat root mem-bind jalur host).
 * systemd me-resolve sumber dan tujuan BindPaths (`sesi/<id>/{masuk,siap,kerja,keluar,config}`) saat unit
 * kotak start, SETELAH pra (unit luar tanpa namespace menjalankan pra lalu start kotak); bila daemon masih
 * memiliki <id>, ia bisa menukar entri itu dengan symlink ke jalur host di sela pra dan mount.
 * Setelah fchown root:seneschal 0750 (pada fd yang sudah diperiksa) daemon hanya bisa membaca <id>, dan
 * sticky bit `sesi/` mencegahnya mengganti nama <id>. Nama `sesi/<id>` lalu dibuka ulang dan harus inode
 * yang sama (daemon bisa saja mengganti nama sebelum fchown). `masuk/` tetap milik daemon: isinya boleh
 * diubah antar giliran (bukan sumber bind yang bisa dibelokkan; wrapper menolak symlink di dalamnya).
 */
function kunciPohon(c, fds, fdSesi, fdId, id, sen) {
  fchownSync(fdId, c.uidRoot, sen.gid);
  fchmodSync(fdId, 0o750);
  const a = fstatSync(fdId);
  const b = fstatSync(bukaDir(fds, DI(fdSesi, id), [c.uidRoot]));
  if (a.ino !== b.ino || a.dev !== b.dev) throw new GalatSesi("POHON_BERUBAH");
}

/**
 * Hapus pohon sesi: `masuk/akhir` dihapus lebih dulu, lalu <id> di-rename atomik ke nama UNIK
 * `.hapus-<id>-<acak>` (rename = O(1), jadi nama sesi hilang sebelum pekerjaan berat; `.hapus-*` lain,
 * termasuk tanaman daemon, tak disentuh), lalu dihapus. Bila `rm` terputus `TimeoutStopSec`, sisanya
 * tidak disapu helper: itu tugas M5a3 (S1).
 */
function hapusPohon(c, fdSesi, fdMasuk, id, fdSlot) {
  unlinkSync(DI(fdMasuk, "akhir"));
  const sampah = `.hapus-${id}-${randomBytes(8).toString("hex")}`;
  renameSync(DI(fdSesi, id), DI(fdSesi, sampah));
  renameSync(DI(fdSlot, id), DI(fdSlot, sampah));
  c.hapus(fdSesi, sampah);
  c.hapus(fdSlot, sampah);
  hapusStagingKlon(c, fdSlot, id); // Z15 #116: sisa staging clone id ini (pra terbunuh di tengah clone)
}

/** Isi berkas dari fd (≤ maks byte; lebih → galat). */
function bacaFd(fd, maks, kode) {
  const buf = Buffer.alloc(maks + 1);
  let n = 0;
  for (let r = 1; r > 0 && n <= maks; n += r) r = readSync(fd, buf, n, maks + 1 - n, null);
  if (n > maks) throw new GalatSesi(kode);
  return buf.subarray(0, n);
}

/** Tulis berkas baru milik root:grup slot 0640 di direktori fd (yang lama diganti; O_EXCL|O_NOFOLLOW). */
function tulisSiap(c, fds, fdSiap, nama, isi, gid) {
  try {
    unlinkSync(DI(fdSiap, nama));
  } catch (e) {
    if (e.code !== "ENOENT") throw new GalatSesi("SIAP_TIDAK_VALID");
  }
  const fd = openSync(DI(fdSiap, nama), K.O_WRONLY | K.O_CREAT | K.O_EXCL | K.O_NOFOLLOW, 0o600);
  fds.push(fd);
  writeSync(fd, isi);
  fchownSync(fd, c.uidRoot, gid);
  fchmodSync(fd, 0o640);
}

/** Bundle yang diantar pra (Z15): basis untuk pekerja/perencana, review untuk reviewer. */
export const BUNDLE = Object.freeze(["basis.bundle", "review.bundle"]);

/**
 * Salin `masuk/<nama>` (berkas biasa milik seneschal, nlink 1, ≤ `MAKS.bundle`) ke `siap/<nama>` milik
 * root:grup slot 0640 berpotongan 1 MiB; tak ada → salinan lama dihapus. Lebih besar dari batas (juga bila
 * tumbuh saat disalin) → `BUNDLE_TIDAK_VALID`, salinan parsial dihapus.
 */
function salinBesar(c, fds, fdMasuk, fdSiap, nama, sen, gid) {
  const src = bukaBerkas(fds, DI(fdMasuk, nama), sen.uid, "BUNDLE_TIDAK_VALID");
  try {
    unlinkSync(DI(fdSiap, nama));
  } catch (e) {
    if (e.code !== "ENOENT") throw new GalatSesi("SIAP_TIDAK_VALID");
  }
  if (src === null) return false;
  if (fstatSync(src).size > MAKS.bundle) throw new GalatSesi("BUNDLE_TIDAK_VALID");
  const dst = openSync(DI(fdSiap, nama), K.O_WRONLY | K.O_CREAT | K.O_EXCL | K.O_NOFOLLOW, 0o600);
  fds.push(dst);
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let total = 0;
    for (let r = readSync(src, buf, 0, buf.length, null); r > 0; ) {
      total += r;
      if (total > MAKS.bundle) throw new GalatSesi("BUNDLE_TIDAK_VALID");
      for (let o = 0; o < r; ) o += writeSync(dst, buf, o, r - o);
      r = readSync(src, buf, 0, buf.length, null);
    }
    fchownSync(dst, c.uidRoot, gid);
    fchmodSync(dst, 0o640);
  } catch (e) {
    try {
      unlinkSync(DI(fdSiap, nama));
    } catch {}
    throw e instanceof GalatSesi ? e : new GalatSesi("BUNDLE_TIDAK_VALID");
  }
  return true;
}

/**
 * L6: berkas yang dibaca/dieksekusi claude di luar validasi wrapper tidak boleh dipilih daemon. `siap/`
 * (root:grup slot 0750, di <id> yang sudah terkunci, di-bind read-only) berisi salinan root dari
 * `masuk/prompt.txt` dan kapabilitas jembatan (dibaca lewat fd tanpa mengikuti symlink, berkas biasa
 * milik seneschal, nlink 1, berbatas), dan `mcp.json` dari templat tetap (`isiMcpSesi`: hanya shim
 * jembatan milik root). Daemon tak bisa menukar isinya dengan symlink ke $CREDENTIALS_DIRECTORY atau
 * memasang perintah MCP sendiri.
 */
function siapkanSiap(c, fds, slot, id, fdId, fdMasuk, ag, sen, tanpaBundle = false) {
  c.sebelumSiap?.(); // titik kait tes: siap/ yang sudah ada harus milik root
  try {
    mkdirSync(DI(fdId, "siap"), 0o700);
  } catch (e) {
    if (e.code !== "EEXIST") throw new GalatSesi("SIAP_TIDAK_VALID");
  }
  const fdSiap = bukaDir(fds, DI(fdId, "siap"), [c.uidRoot], "SIAP_TIDAK_VALID", false);
  fchownSync(fdSiap, c.uidRoot, ag.gid);
  fchmodSync(fdSiap, 0o750);
  const salin = (asal, tujuan, maks, kode) => {
    const fd = bukaBerkas(fds, DI(fdMasuk, asal), sen.uid, kode);
    if (fd === null) {
      try {
        unlinkSync(DI(fdSiap, tujuan));
      } catch (e) {
        if (e.code !== "ENOENT") throw new GalatSesi("SIAP_TIDAK_VALID");
      }
      return false;
    }
    tulisSiap(c, fds, fdSiap, tujuan, bacaFd(fd, maks, kode), ag.gid);
    return true;
  };
  salin("prompt.txt", "prompt.txt", MAKS.prompt, "PROMPT_TIDAK_VALID");
  // Z15/S17: bundle basis (pekerja/perencana) dan review (reviewer) diantar sebagai salinan root, bukan
  // bind masuk/. Disalin berpotongan (tanpa memuat 64 MiB ke memori), batas sendiri, kuota slot.
  // C5: rev/plan yang clone-nya selesai tak memakai bundle lagi → tak disalin (salinan lama dihapus).
  for (const nama of BUNDLE) {
    if (!tanpaBundle) salinBesar(c, fds, fdMasuk, fdSiap, nama, sen, ag.gid);
    else
      try {
        unlinkSync(DI(fdSiap, nama));
      } catch (e) {
        if (e.code !== "ENOENT") throw new GalatSesi("SIAP_TIDAK_VALID");
      }
  }
  // S-1 review #56: kotak tak lagi mem-bind masuk/ milik daemon; parameter dan penanda akhir ikut disalin.
  salin("parameter.json", "parameter.json", MAKS.parameter, "PARAMETER_TIDAK_VALID");
  salin("akhir", "akhir", MAKS.parameter, "MASUK_TIDAK_VALID");
  const kap = salin(`jembatan.${id}.kap`, "jembatan.kap", MAKS.kapabilitas, "KAP_TIDAK_VALID");
  tulisSiap(c, fds, fdSiap, "mcp.json", isiMcpSesi(slot, pohonSesi(c.spool, id), kap), ag.gid);
  return fdSiap;
}

/**
 * Z15: slot tanpa git di sesi (reviewer: tanpa Bash, Z11; perencana: alat baca saja) mendapat clone yang
 * disiapkan pra dari bundle di siap/. Slot lain: pekerja meng-clone sendiri (brief aturan 2).
 */
export const KLON = Object.freeze({ rev: "review.bundle", plan: "basis.bundle" });
const RE_KEPALA = /^([0-9a-f]{40}) (refs\/[A-Za-z0-9._/-]{1,200}|HEAD)$/;
/** Env git N3a: tanpa config sistem/global, hook, LFS smudge, prompt. */
const ENV_GIT = Object.freeze({
  PATH: "/usr/bin:/bin",
  HOME: "/nonexistent",
  LANG: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_LFS_SKIP_SMUDGE: "1",
});
const OPSI_GIT = Object.freeze(
  [
    "core.hooksPath=/dev/null",
    "core.symlinks=false",
    "core.fsmonitor=false",
    "gc.auto=0",
    // Review #116: fetch menjalankan `maintenance run --auto --detach` (git 2.53) walau gc.auto=0 → proses
    // git uid slot terlepas masih hidup saat root me-rename staging.
    "maintenance.auto=false",
    "protocol.allow=never",
    "protocol.file.allow=always",
    "transfer.fsckObjects=true",
  ].flatMap((x) => ["-c", x]),
);

/**
 * Clone sesi (produksi): git berjalan sebagai uid SLOT (bukan root: kerentanan git saat checkout isi PR
 * tak berjalan dengan hak root), cwd = fd kerja (3), bundle = fd 4 (siap/, salinan root), env N3a,
 * `core.symlinks=false` (symlink PR jadi berkas biasa). Bundle wajib TEPAT satu ref selain HEAD;
 * checkout lepas pada ujungnya dan HEAD diverifikasi. Galat apa pun → `KLON_GAGAL`. `tenggat` (epoch ms) dari
 * klonSesi, sehingga penghapusan sisa clone lama ikut anggaran yang sama.
 */
export function klonProduksi(fdKerja, fdBundle, ag, tenggat = Date.now() + BATAS_KLON_MS) {
  // S2: SATU anggaran untuk penghapusan sisa + semua perintah git (di bawah TimeoutStartSec=300 unit luar, yang
  // juga mencakup penyalinan bundle dan langkah pra lain).
  const git = (argv) => {
    const sisa = tenggat - Date.now();
    if (sisa <= 0) throw new GalatSesi("KLON_GAGAL", "anggaran waktu clone habis");
    const r = spawnSync("/usr/bin/git", [...OPSI_GIT, ...argv], {
      stdio: ["ignore", "pipe", "pipe", fdKerja, fdBundle],
      cwd: "/proc/self/fd/3",
      uid: ag.uid,
      gid: ag.gid,
      env: ENV_GIT,
      timeout: sisa,
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
    });
    if (r.status !== 0) throw new GalatSesi("KLON_GAGAL", `git ${argv[0]}: ${r.stderr ?? r.error}`);
    return r.stdout;
  };
  const kepala = git(["bundle", "list-heads", "/proc/self/fd/4"])
    .split("\n")
    .filter((b) => b !== "")
    .map((b) => RE_KEPALA.exec(b));
  if (kepala.some((m) => m === null)) throw new GalatSesi("KLON_GAGAL", "kepala bundle");
  const ref = kepala.filter((m) => m[2] !== "HEAD");
  if (ref.length !== 1) throw new GalatSesi("KLON_GAGAL", "bundle wajib satu ref");
  const [, sha, nama] = ref[0];
  git(["init", "--quiet", "--initial-branch=kosong", "."]);
  git(["fetch", "--quiet", "--no-tags", "--", "/proc/self/fd/4", `+${nama}:refs/heads/sesi`]);
  git(["checkout", "--quiet", "--detach", sha]);
  if (git(["rev-parse", "--verify", "HEAD^{commit}"]).trim() !== sha)
    throw new GalatSesi("KLON_GAGAL", "HEAD bukan ujung bundle");
}

/** Awalan staging clone di `akar/<slot>/` (Z15 #116): dicakup ke id sesi. */
const awalanStaging = (id) => `.klon-${id}-`;

/** Buang sisa staging clone id ini di `akar/<slot>/` (dibuat root; isinya milik slot, `rm` tanpa ikut symlink). */
function hapusStagingKlon(c, fdSlot, id, batas) {
  for (const n of readdirSync(`/proc/self/fd/${fdSlot}`)) {
    if (n.startsWith(awalanStaging(id))) c.hapus(fdSlot, n, batas?.());
  }
}

/** Anggaran total satu clone: penghapusan sisa clone lama + semua perintah git (S2 review #88). */
export const BATAS_KLON_MS = 240_000;
/** Penanda clone selesai, milik root di akar/<slot>/<id>/ (bukan di kerja/, yang milik slot). */
export const PENANDA_KLON = "klon.selesai";

/**
 * W1 review #88: clone hanya dilewati bila penanda root `akar/<slot>/<id>/klon.selesai` ada, bukan karena
 * kerja/ tak kosong (git yang gagal sesudah `init` meninggalkan `.git` → giliran berikut start dengan HEAD
 * unborn). Clone dikerjakan di `.klon-<acak>` (dibuat root, milik slot), baru di-rename menjadi `kerja`
 * sesudah HEAD terverifikasi, lalu penanda ditulis (O_EXCL). Tanpa penanda: sisa `.klon-*` dan kerja/
 * lama dihapus dulu, jadi bundle yang diperbaiki di-clone ulang dan bundle rusak tetap gagal. kerja/ lama
 * tanpa penanda = sisa clone gagal (kotak tak start) ATAU kerja/ giliran rev/plan sebelumnya yang berjalan
 * TANPA bundle (dibuat kosong oleh subdir, kotak sempat start dan bisa menulis ke dalamnya); keduanya dibuang
 * dan diganti clone. Penghapusan ini memakai anggaran BATAS_KLON_MS yang sama dengan git: anggaran habis
 * sebelum suatu langkah → KLON_GAGAL; `rm` yang terputus batas sisa anggarannya → HAPUS_GAGAL (dari c.hapus,
 * diteruskan apa adanya). Mengembalikan true bila penanda sudah ada.
 *
 * Z15 #116 (gagal di deploy pertama, git 2.53): git yang dijalankan sebagai uid slot me-resolve cwd ke jalur
 * ABSOLUT (setup.c: `stat` getcwd saat discovery bila GIT_DISCOVERY_ACROSS_FILESYSTEM tak diset; `init` dan
 * semua perintah di repo: `strbuf_realpath` gitdir/work tree), dan `/proc/self/fd/3` pun di-resolve ke jalur
 * aslinya. `akar/<slot>/<id>` = root:seneschal 0750 tak bisa ditelusuri uid slot → "failed to stat …:
 * Permission denied". Env git tak bisa menghindarinya (diuji: GIT_DIR/GIT_WORK_TREE/GIT_CEILING_DIRECTORIES
 * tetap lewat realpath). Maka staging clone di `akar/<slot>/.klon-<id>-<acak>`: `/var/spool/seneschal` (0755),
 * `akar/` dan `akar/<slot>` (root 0711: bisa ditelusuri, tak bisa di-list) dapat ditelusuri uid slot; direktori
 * staging dibuat root, diberi project XFS slot (PROJINHERIT, kuota slot) lalu di-chown ke slot 0700, dan
 * sesudah HEAD terverifikasi di-rename root ke `<id>/kerja` (project sama → rename XFS sah). Uid slot tak
 * mendapat izin tambahan apa pun pada `<id>` (penanda, `klon.head`, `siap/` tetap tertutup baginya).
 */
export function klonSesi(c, fds, fdSumber, fdSiap, nama, ag, fdSlot, id, projid) {
  if (bukaBerkas(fds, DI(fdSumber, PENANDA_KLON), c.uidRoot, "KLON_GAGAL") !== null) return true;
  const fdBundle = bukaBerkas(fds, DI(fdSiap, nama), c.uidRoot, "BUNDLE_TIDAK_VALID");
  if (fdBundle === null) return false; // tanpa bundle: tak ada clone (kerja dibuat subdir), tanpa penanda
  const tenggat = Date.now() + BATAS_KLON_MS;
  const sisa = () => {
    const ms = tenggat - Date.now();
    if (ms <= 0) throw new GalatSesi("KLON_GAGAL", "anggaran waktu clone habis");
    return ms;
  };
  // Sisa staging id INI saja (slot bisa memuat pohon <id> lain yang belum dihapus); `.klon-*` lama di <id>
  // (sebelum #116) juga dibuang.
  hapusStagingKlon(c, fdSlot, id, sisa);
  for (const n of readdirSync(`/proc/self/fd/${fdSumber}`)) {
    if (n.startsWith(".klon-")) c.hapus(fdSumber, n, sisa());
  }
  if (adaEntri(fdSumber, "kerja")) {
    const lama = `.klon-lama-${randomBytes(8).toString("hex")}`;
    renameSync(DI(fdSumber, "kerja"), DI(fdSumber, lama));
    c.hapus(fdSumber, lama, sisa());
  }
  sisa();
  const tmp = `${awalanStaging(id)}${randomBytes(8).toString("hex")}`;
  mkdirSync(DI(fdSlot, tmp), 0o700);
  try {
    const fdTmp = bukaDir(fds, DI(fdSlot, tmp), [c.uidRoot]);
    // Project slot SEBELUM chown/isi: semua yang ditulis git ikut kuota slot (N6) dan rename ke <id> sah.
    c.setProject(fdTmp, projid);
    fchownSync(fdTmp, ag.uid, ag.gid);
    (c.klon ?? klonProduksi)(fdTmp, fdBundle, ag, tenggat);
    renameSync(DI(fdSlot, tmp), DI(fdSumber, "kerja"));
  } catch (e) {
    try {
      // Dibatasi agar total pra tetap di bawah TimeoutStartSec; sisa yang tak terhapus dibuang pra berikut.
      c.hapus(fdSlot, tmp, Math.max(5_000, tenggat - Date.now()));
    } catch {}
    throw e;
  }
  const fdP = openSync(
    DI(fdSumber, PENANDA_KLON),
    K.O_WRONLY | K.O_CREAT | K.O_EXCL | K.O_NOFOLLOW,
    0o400,
  );
  fds.push(fdP);
  fchmodSync(fdP, 0o400); // milik root (proses pra); tak bisa dibuat/diganti slot (induk milik root)
  return false;
}

/**
 * W2 review #111 (Z18): HEAD clone rev/plan sesudah giliran, dicatat ROOT di `akar/<slot>/<id>/klon.head`
 * (root:seneschal 0440; induk milik root, jadi sesi tak bisa menanam/mengganti). Daemon TIDAK menjalankan git
 * pada clone milik slot (`.git/config` bisa ditulis sesi: `safe.directory` + baca grup = eksekusi perintah
 * sebagai daemon lewat `extensions.partialClone`/`remote.*.uploadpack`), dan memang tak bisa membacanya
 * (`kerja/.git` 0700 milik slot). Di sini pun git TIDAK dijalankan: `kerja/.git/HEAD` dibaca langsung lewat fd
 * (O_NOFOLLOW tiap komponen, pemilik uid slot, berkas biasa satu tautan, ≤ 64 byte) dan hanya HEAD LEPAS
 * (`<40 hex>\n`) yang dicatat. Selainnya (ref simbolik, symlink, gitfile, tak terbaca) → tak ada berkas →
 * daemon menolak (`KLON_BERUBAH`). Berkas lama selalu dihapus lebih dulu (juga di pra), jadi tak pernah basi.
 */
export const HEAD_KLON = "klon.head";

function hapusHeadKlon(fdSumber) {
  try {
    unlinkSync(DI(fdSumber, HEAD_KLON));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}

/** Isi `.git/HEAD` clone di `fdSumber/kerja` bila HEAD lepas; null bila tidak/ tak terbaca. */
export function bacaHeadKlon(fds, fdSumber, ag) {
  try {
    const fdKerja = bukaDir(fds, DI(fdSumber, "kerja"), [ag.uid], "KLON_GAGAL", false);
    const fdGit = bukaDir(fds, DI(fdKerja, ".git"), [ag.uid], "KLON_GAGAL", false);
    const fdHead = bukaBerkas(fds, DI(fdGit, "HEAD"), ag.uid, "KLON_GAGAL");
    if (fdHead === null) return null;
    const buf = Buffer.alloc(65);
    const n = readSync(fdHead, buf, 0, 65, 0);
    const isi = buf.subarray(0, n).toString("latin1");
    return /^[0-9a-f]{40}\n?$/.test(isi) ? isi.slice(0, 40) : null;
  } catch {
    return null;
  }
}

function catatHeadKlon(c, fds, fdSumber, ag, sen) {
  hapusHeadKlon(fdSumber);
  const sha = bacaHeadKlon(fds, fdSumber, ag);
  if (sha === null) return;
  const tmp = `.klon.head-${randomBytes(8).toString("hex")}`;
  const fd = openSync(DI(fdSumber, tmp), K.O_WRONLY | K.O_CREAT | K.O_EXCL | K.O_NOFOLLOW, 0o400);
  fds.push(fd);
  writeSync(fd, `${sha}\n`);
  fchownSync(fd, c.uidRoot, sen.gid);
  fchmodSync(fd, 0o440);
  renameSync(DI(fdSumber, tmp), DI(fdSumber, HEAD_KLON));
}

/**
 * Dependensi offline pekerja (tahap 2; deploy/README "Dependensi offline pekerja"). Cache `node_modules` jadi
 * per kunci (sha256 manifest `main`, `validasiDeps`) di `c.cacheDeps/<kunci>/isi` milik root, read-only bagi semua
 * slot; sesi hanya mendapat symlink milik root `akar/<slot>/<id>/deps` (sumber bind read-only kotak, `-`).
 * Entri ≤ 1 GiB / 300 000 berkas (ekstraksi), maks 3 entri tak dirujuk sesi hidup, umur tanpa pakai 14 hari.
 */
export const DEPS = Object.freeze({
  maksEntri: 3,
  maksByte: 1024 * 1024 * 1024,
  maksBerkas: 300_000,
  /** Build + ekstraksi di dalam TimeoutStartSec=300 unit luar (bundle ≤ 2 × 64 MiB dan langkah lain juga). */
  batasBangunMs: 150_000,
  batasEkstrakMs: 60_000,
  batasHapusMs: 30_000,
  umurMaksMs: 14 * 24 * 3600_000,
  /** Sisa `.tmp-*`/`.hapus-*` (pra terbunuh) lebih tua dari ini dibuang. */
  umurSisaMs: 3600_000,
});
const RE_KUNCI_DEPS = /^[0-9a-f]{64}$/;
const PENANDA_DEPS = ".lengkap";
/**
 * Muatan entri (yang di-bind ke sesi) = `<kunci>/isi/` (node_modules akar + `<paket>/node_modules`); penanda di
 * luarnya, jadi `cp -R <deps>/. <kerja>/` (brief) hanya menyalin node_modules ke clone.
 */
const ISI_DEPS = "isi";

/**
 * Di dalam unit build (uid sekali pakai): tulis manifest dari stdin (`deps.json` kanonis) ke cwd dan catat
 * direktori paket ke `.dirs`. Jalur divalidasi ulang (lapis kedua `validasiDeps`).
 */
export const SKRIP_TULIS_DEPS = `import json, os, sys
d = json.load(sys.stdin)
dirs = set()
for j, isi in d["berkas"].items():
    b = j.split("/")
    if j.startswith("/") or any(x in ("", ".", "..") or x.startswith(".") or x == "node_modules" for x in b):
        sys.exit("jalur tak sah")
    p = os.path.dirname(j)
    if p:
        os.makedirs(p, exist_ok=True)
    with open(j, "x", encoding="utf-8") as f:
        f.write(isi)
    if b[-1] == "package.json":
        dirs.add(p)
with open(".dirs", "w") as f:
    f.write("\\n".join(sorted(dirs)))
`;
/** Di dalam unit build: tar (aliran) semua `<dir paket>/node_modules` ke stdout; symlink tetap symlink. */
export const SKRIP_TAR_DEPS = `import os, sys, tarfile
t = tarfile.open(fileobj=sys.stdout.buffer, mode="w|")
for p in open(".dirs").read().split("\\n"):
    nm = os.path.join(p, "node_modules") if p else "node_modules"
    if os.path.isdir(nm) and not os.path.islink(nm):
        t.add(nm)
t.close()
`;
/** Skrip sh unit build: $1 = SKRIP_TULIS_DEPS, $2 = SKRIP_TAR_DEPS; log pnpm hanya ekornya (stderr). */
const SH_BANGUN_DEPS = `set -eu
d=/tmp/s
mkdir -m 0700 "$d"
cd "$d"
python3 -I -c "$1"
export HOME="$d" COREPACK_HOME="$d/.corepack" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1
corepack pnpm install --frozen-lockfile --ignore-scripts --package-import-method=copy >"$d/.log" 2>&1 || { tail -c 4000 "$d/.log" >&2; exit 1; }
python3 -I -c "$2"`;

/**
 * Ekstraksi ROOT dari tar buatan uid sekali pakai (tak tepercaya). fd 3 = direktori cache; argv: tar, tujuan,
 * maks byte, maks berkas. Hanya berkas/direktori/symlink di bawah segmen `node_modules` (awalan tanpa segmen
 * `.`), filter `data` (tanpa jalur absolut/`..`, link keluar tujuan, device, bit setuid/tulis g/o), pemilik
 * dipaksa root, mode 0755/0644, batas total. Galat apa pun → keluar non-nol (pemanggil membuang tujuan).
 */
export const SKRIP_EKSTRAK_DEPS = `import os, sys, tarfile
os.umask(0o022)
os.fchdir(3)
tar, tujuan, maks_byte, maks_n = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
os.mkdir(tujuan, 0o755)
n = total = 0
def saring(m, akar):
    global n, total
    b = m.name.split("/")
    if "node_modules" not in b or any(x in ("", ".", "..") for x in b):
        raise ValueError("jalur " + repr(m.name))
    if any(x.startswith(".") for x in b[:b.index("node_modules")]):
        raise ValueError("awalan " + repr(m.name))
    if not (m.isfile() or m.isdir() or m.issym()):
        raise ValueError("jenis " + repr(m.name))
    m = tarfile.data_filter(m, akar)
    n += 1
    total += m.size
    if n > maks_n or total > maks_byte:
        raise ValueError("batas ukuran/jumlah")
    if m.issym():
        return m.replace(uid=0, gid=0, uname="root", gname="root", deep=False)
    mode = 0o755 if m.isdir() or m.mode & 0o111 else 0o644
    return m.replace(uid=0, gid=0, uname="root", gname="root", mode=mode, deep=False)
with tarfile.open(tar, mode="r:") as t:
    t.extractall(tujuan, filter=saring)
`;

/** Baris `InaccessiblePaths=` unit kotak (deploy/systemd/seneschal-kotak-.service.d/10-sandbox.conf; tes menjaga sama). */
export const INACCESSIBLE_KOTAK = Object.freeze([
  "-/etc/cairn -/etc/seneschal -/etc/seneschal-sesi -/etc/credstore",
  "-/etc/credstore.encrypted -/etc/letsencrypt -/etc/ssh -/etc/sudoers.d",
  "-/etc/postgresql -/etc/redis -/etc/nginx -/etc/docker -/etc/containerd",
  "-/etc/cloud -/etc/oracle-cloud-agent -/etc/insta-waker",
  "-/opt -/root -/srv -/srv.log -/snap -/boot -/media -/mnt -/lost+found -/.local",
  "-/node_modules -/restarts",
]);

/**
 * Pengerasan unit build = kotak (10-sandbox.conf) untuk SEMUA yang bisa dibaca/disalin ke cache (review #128 r2:
 * /run, /proc proses lain, cgroup, /dev/shm, IPC). `/run` tmpfs read-only; hanya stub resolver di-bind (glibc
 * membaca /etc/resolv.conf → ../run/systemd/resolve/stub-resolv.conf, nsswitch `files dns`). Tes menjaga setiap
 * properti ini juga ada di kotak (kecuali bind resolver dan /tmp privat build).
 */
export const PENGERASAN_BANGUN = Object.freeze([
  "ProtectHome=tmpfs",
  "TemporaryFileSystem=/var:ro",
  "TemporaryFileSystem=/var/tmp:ro",
  "TemporaryFileSystem=/run:ro",
  // Review #128 r3 S1: resolv.conf STATIS milik root (tanpa `search` tailnet/VCN host) di jalur symlink.
  "BindReadOnlyPaths=/usr/local/lib/seneschal/resolv-bangun.conf:/run/systemd/resolve/stub-resolv.conf",
  "TemporaryFileSystem=/dev/shm:size=64M,mode=1777,nosuid,nodev,noexec",
  "PrivatePIDs=yes",
  "ProtectProc=invisible",
  "PrivateIPC=yes",
  "ProtectControlGroups=strict",
  "ProtectKernelTunables=yes",
  "ProtectKernelModules=yes",
  "ProtectKernelLogs=yes",
  "ProtectClock=yes",
  "ProtectHostname=yes",
  "KeyringMode=private",
  "LockPersonality=yes",
  "RestrictRealtime=yes",
  "RestrictNamespaces=yes",
  "RestrictSUIDSGID=yes",
  "CapabilityBoundingSet=",
  "SystemCallArchitectures=native",
  "SystemCallFilter=@system-service",
  "SystemCallErrorNumber=EPERM",
]);

/**
 * Build produksi: unit transien `DynamicUser` (pola build m5b): jaringan publik saja (privat, link-local,
 * CGNAT, ULA, multicast, dan loopback kecuali stub DNS 127.0.0.53 ditutup), isolasi berkas sama dengan kotak
 * (`INACCESSIBLE_KOTAK` + `/var` tmpfs read-only), `--ignore-scripts`, tanpa direktori bersama; stdin = manifest, stdout = tar
 * langsung ke fd berkas milik root `fdTar`. Batas waktu → unit dihentikan (`RuntimeMaxSec` juga).
 */
export function argvBangunDeps(unit, batasMs) {
  return [
    "--quiet",
    "--wait",
    "--pipe",
    "--collect",
    "--expand-environment=no",
    "--service-type=exec",
    `--unit=${unit}`,
    ...[
      "DynamicUser=yes",
      "PrivateTmp=yes",
      "ProtectSystem=strict",
      "NoNewPrivileges=yes",
      "PrivateDevices=yes",
      `RuntimeMaxSec=${Math.ceil(batasMs / 1000)}`,
      "MemoryMax=4G",
      "TasksMax=512",
      "IPAddressDeny=169.254.0.0/16 fe80::/10 224.0.0.0/4 ff00::/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fc00::/7",
      // Review #128 W1 (selaras #125): loopback tertutup kecuali stub DNS; nama `localhost` di -p tersendiri.
      "IPAddressDeny=localhost",
      "IPAddressAllow=127.0.0.53/32",
      "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6",
      // Review #128 S3: stdout tar ke berkas root di /var/cache dibatasi ukurannya (ekstraksi membatasi 1 GiB).
      "LimitFSIZE=1536M",
      // Review #128 r1 W: isolasi berkas SAMA dengan kotak (10-sandbox.conf) — tanpa ini `file:/etc/nginx` dsb.
      // menyalin berkas host yang disembunyikan dari kotak ke cache, lalu kotak membacanya.
      ...INACCESSIBLE_KOTAK.map((x) => `InaccessiblePaths=${x}`),
      ...PENGERASAN_BANGUN,
    ].flatMap((x) => ["-p", x]),
    "-E",
    "PATH=/usr/bin:/bin",
    "/bin/sh",
    "-c",
    SH_BANGUN_DEPS,
    "sh",
    SKRIP_TULIS_DEPS,
    SKRIP_TAR_DEPS,
  ];
}

function bangunDepsProduksi(kanonis, fdTar, kunci, batasMs) {
  const unit = `seneschal-deps-${kunci.slice(0, 16)}-${randomBytes(4).toString("hex")}`;
  const r = spawnSync("/usr/bin/systemd-run", argvBangunDeps(unit, batasMs), {
    input: kanonis,
    stdio: ["pipe", fdTar, "pipe"],
    env: { PATH: "/usr/bin:/bin" },
    timeout: batasMs + 10_000,
    encoding: "utf8",
    maxBuffer: 64 * 1024,
  });
  if (r.status !== 0) {
    spawnSync("/usr/bin/systemctl", ["stop", `${unit}.service`], { env: {}, timeout: 30_000 });
    const ekor = (r.stderr ?? "").slice(-240);
    throw new GalatSesi("DEPS_BANGUN_GAGAL", `${r.error?.code ?? `status ${r.status}`}: ${ekor}`);
  }
}

/** Entri `<kunci>` lengkap (direktori root tanpa tulis g/o + penanda root)? Entri cacat dibuang. */
function entriLengkap(c, fds, fdCache, kunci) {
  if (!adaEntri(fdCache, kunci)) return false;
  try {
    const fd = bukaDir(fds, DI(fdCache, kunci), [c.uidRoot], "DEPS_CACHE_TIDAK_VALID");
    if (bukaBerkas(fds, DI(fd, PENANDA_DEPS), c.uidRoot, "DEPS_CACHE_TIDAK_VALID") !== null)
      return true;
  } catch {}
  buangEntri(c, fdCache, kunci);
  return false;
}

/** rename atomik ke `.hapus-<acak>` (nama hilang O(1)), lalu hapus tanpa mengikuti symlink. */
function buangEntri(c, fdCache, nama) {
  const sampah = `.hapus-${randomBytes(8).toString("hex")}`;
  renameSync(DI(fdCache, nama), DI(fdCache, sampah));
  c.hapus(fdCache, sampah, DEPS.batasHapusMs);
}

/** Build → tar milik root → ekstraksi tervalidasi ke `.tmp-*` → penanda → rename atomik ke `<kunci>`. */
function bangunEntri(c, fds, fdCache, kunci, kanonis) {
  const tmp = `.tmp-${kunci}-${randomBytes(8).toString("hex")}`;
  const tar = `${tmp}.tar`;
  try {
    const fdTar = openSync(
      DI(fdCache, tar),
      K.O_WRONLY | K.O_CREAT | K.O_EXCL | K.O_NOFOLLOW,
      0o600,
    );
    fds.push(fdTar);
    c.bangunDeps(kanonis, fdTar, kunci, DEPS.batasBangunMs);
    mkdirSync(DI(fdCache, tmp), 0o755);
    const fdTmp = bukaDir(fds, DI(fdCache, tmp), [c.uidRoot], "DEPS_TIDAK_VALID");
    fchmodSync(fdTmp, 0o755);
    c.ekstrakDeps(fdCache, tar, `${tmp}/${ISI_DEPS}`);
    const fdP = openSync(
      DI(fdTmp, PENANDA_DEPS),
      K.O_WRONLY | K.O_CREAT | K.O_EXCL | K.O_NOFOLLOW,
      0o444,
    );
    fds.push(fdP);
    try {
      renameSync(DI(fdCache, tmp), DI(fdCache, kunci));
    } catch (e) {
      // Pra slot lain menang balapan (entri lengkap sudah ada): pakai miliknya, buang milik sendiri.
      if (e.code !== "ENOTEMPTY" && e.code !== "EEXIST") throw e;
    }
  } finally {
    try {
      unlinkSync(DI(fdCache, tar));
    } catch {}
    if (adaEntri(fdCache, tmp)) c.hapus(fdCache, tmp, DEPS.batasHapusMs);
  }
}

/**
 * Retensi: entri yang dirujuk tautan sesi mana pun (`akar/*\/*\/deps`) dan entri `dipakai` tak disentuh; selain
 * itu dibuang bila di luar 3 terbaru (mtime = pemakaian terakhir) atau tak dipakai 14 hari. Sisa `.tmp-*`/
 * `.hapus-*` tua dibuang. Balapan dengan pra lain yang sedang menautkan entri tua hanya membuat sesi itu
 * kehilangan deps (bind `-`, brief punya jalan keluar), tak pernah membuka akses.
 */
function sapuCache(c, fds, fdCache, dipakai) {
  const rujukan = new Set([dipakai]);
  for (const s of SLOT_SEMUA) {
    const fdS = bukaAkarSlot(c, fds, s);
    for (const n of readdirSync(`/proc/self/fd/${fdS}`)) {
      try {
        const m = /\/([0-9a-f]{64})\/isi$/.exec(readlinkSync(DI(fdS, `${n}/deps`)));
        if (m) rujukan.add(m[1]);
      } catch {}
    }
  }
  const kini = Date.now();
  const entri = readdirSync(`/proc/self/fd/${fdCache}`).map((n) => ({
    n,
    t: lstatSync(DI(fdCache, n)).mtimeMs,
  }));
  entri
    .filter((e) => RE_KUNCI_DEPS.test(e.n))
    .sort((a, b) => b.t - a.t)
    .forEach((e, i) => {
      if (!rujukan.has(e.n) && (i >= DEPS.maksEntri || kini - e.t > DEPS.umurMaksMs))
        buangEntri(c, fdCache, e.n);
    });
  for (const e of entri) {
    if (/^\.(?:tmp|hapus)-/.test(e.n) && kini - e.t > DEPS.umurSisaMs) {
      c.hapus(fdCache, e.n, DEPS.batasHapusMs);
    }
  }
}

/**
 * Pra slot pekerja: tautan lama `deps` selalu dihapus dulu (tak pernah basi); `masuk/deps.json` sah →
 * entri cache (dibangun bila belum ada) → `touch` → symlink root. Galat apa pun di luar penghapusan tautan
 * TIDAK menggagalkan pra: sesi berjalan tanpa deps, satu baris `{"deps":KODE}` ke stderr log sesi.
 */
function siapkanDeps(c, fds, slot, fdSumber, fdMasuk, sen) {
  try {
    const st = lstatSync(DI(fdSumber, "deps"));
    if (!st.isSymbolicLink()) throw new GalatSesi("DIR_TIDAK_VALID");
    unlinkSync(DI(fdSumber, "deps"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (SLOT[slot] !== "pekerja" || !c.cacheDeps) return;
  try {
    const fd = bukaBerkas(fds, DI(fdMasuk, "deps.json"), sen.uid, "DEPS_TIDAK_VALID");
    if (fd === null) return;
    const { kanonis, kunci } = validasiDeps(
      bacaFd(fd, MAKS.deps, "DEPS_TIDAK_VALID").toString("utf8"),
    );
    const fdCache = bukaDir(fds, c.cacheDeps, [c.uidRoot], "DEPS_CACHE_TIDAK_VALID");
    if (!entriLengkap(c, fds, fdCache, kunci)) bangunEntri(c, fds, fdCache, kunci, kanonis);
    const fdEntri = bukaDir(fds, DI(fdCache, kunci), [c.uidRoot], "DEPS_CACHE_TIDAK_VALID");
    bukaDir(fds, DI(fdEntri, ISI_DEPS), [c.uidRoot], "DEPS_CACHE_TIDAK_VALID");
    const kini = Date.now() / 1000;
    futimesSync(fdEntri, kini, kini);
    symlinkSync(`${c.cacheDeps}/${kunci}/${ISI_DEPS}`, DI(fdSumber, "deps"));
    sapuCache(c, fds, fdCache, kunci);
  } catch (e) {
    const kode = e instanceof GalatSesi ? e.kode : "DEPS_GALAT";
    c.catat?.(
      `${JSON.stringify({ deps: kode, errno: e?.code ?? null, detail: e?.detail ?? null })}\n`,
    );
  }
}

/** ExecStartPre: siapkan pohon sesi untuk uid slot. */
export function pra(c, slot, id) {
  validasiSlotId(slot, id);
  const fds = [];
  try {
    const { ag, sen } = c.akun(slot);
    const { fdSesi, fdId } = bukaPohon(c, fds, id, sen, true);
    // Sebelum mutasi apa pun: isi <id> dan klaim slot (pra slot lain tak boleh menyentuh pohon slot aktif).
    periksaIsiId(fdId);
    const stId = fstatSync(fdId);
    const terkunci =
      stId.uid === c.uidRoot && (stId.mode & 0o777) === 0o750 && stId.gid === sen.gid;
    const fdSumber = klaimSlot(c, fds, slot, id, terkunci);
    c.setelahBuka?.(); // titik kait tes: jendela antara pemeriksaan dan penguncian
    kunciPohon(c, fds, fdSesi, fdId, id, sen);
    // Project id + PROJINHERIT pada <id> sebelum subdirektori dibuat: semua isi baru mewarisinya (N6).
    c.setProject(fdId, PROJID[slot]);
    // masuk milik daemon: grup slot r-x, berkas 0640 (J3: kapabilitas hanya terbaca uid slot). masuk
    // dibuat daemon sebelum <id> ber-project, jadi direktori dan isinya ikut di-chproj di sini.
    const fdMasuk = bukaDir(fds, DI(fdId, "masuk"), [sen.uid]);
    c.setProject(fdMasuk, PROJID[slot]);
    for (const nama of readdirSync(`/proc/self/fd/${fdMasuk}`)) {
      const fd = bukaBerkas(fds, DI(fdMasuk, nama), sen.uid, "MASUK_TIDAK_VALID");
      if (fd === null) throw new GalatSesi("MASUK_TIDAK_VALID");
      c.setProject(fd, PROJID[slot], false);
      fchownSync(fd, sen.uid, ag.gid);
      fchmodSync(fd, 0o640);
    }
    fchownSync(fdMasuk, sen.uid, ag.gid);
    fchmodSync(fdMasuk, 0o750);
    // Sumber bind kotak: akar/<slot>/<id> milik root (bukan di <id> milik daemon).
    c.setProject(fdSumber, PROJID[slot]);
    fchownSync(fdSumber, c.uidRoot, sen.gid);
    fchmodSync(fdSumber, 0o750);
    // rev/plan: clone sudah selesai (penanda root) → bundle tak perlu disalin ulang tiap giliran (C5).
    const klon = KLON[slot];
    const sudahKlon =
      !!klon && bukaBerkas(fds, DI(fdSumber, PENANDA_KLON), c.uidRoot, "KLON_GAGAL") !== null;
    const fdSiap = siapkanSiap(c, fds, slot, id, fdSumber, fdMasuk, ag, sen, sudahKlon);
    if (klon && !sudahKlon)
      klonSesi(c, fds, fdSumber, fdSiap, klon, ag, bukaAkarSlot(c, fds, slot), id, PROJID[slot]);
    if (klon) hapusHeadKlon(fdSumber); // W2 #111: catatan HEAD giliran sebelumnya tak pernah terbaca basi
    // rev/plan: kerja terbaca grup seneschal (Z15). HEAD sesudah giliran dibaca daemon dari `klon.head` (W2 #111),
    // bukan dengan menjalankan git pada clone milik slot.
    subdir(c, fds, fdSumber, "kerja", ag, klon ? sen.gid : ag.gid, klon ? 0o750 : 0o700);
    subdir(c, fds, fdSumber, "keluar", ag, sen.gid, 0o750);
    placeholder(c, fds, subdir(c, fds, fdSumber, "config", ag, ag.gid, 0o700).fd);
    siapkanDeps(c, fds, slot, fdSumber, fdMasuk, sen);
    berkasLog(c, fds, id, sen, ".stream.jsonl", K.O_RDONLY);
    berkasLog(c, fds, id, sen, ".stderr.log", K.O_RDONLY);
  } finally {
    for (const fd of fds) closeSync(fd);
  }
}

/** ExecStopPost (semua proses unit sudah mati): catat status, buka keluar untuk daemon, hapus bila akhir. */
export function pasca(c, slot, id, env) {
  validasiSlotId(slot, id);
  const fds = [];
  let galat = null;
  const langkah = (f) => {
    try {
      f();
    } catch (e) {
      galat ??= e;
    }
  };
  try {
    const { ag, sen } = c.akun(slot);
    langkah(() => {
      const fd = berkasLog(c, fds, id, sen, ".status.jsonl", K.O_WRONLY | K.O_APPEND);
      writeSync(fd, barisStatus(env, c.sekarang(), c.hasilKotak?.(slot, id), slot));
    });
    // Hanya pohon slot ini (akar/<slot>/<id>): pasca slot lain (pra-nya gagal SLOT_BEDA) tak menyentuh apa pun.
    const fdSlot = bukaAkarSlot(c, fds, slot);
    if (!adaEntri(fdSlot, id)) return;
    const fdSumber = bukaDir(fds, DI(fdSlot, id), [c.uidRoot]);
    const pohon = bukaPohon(c, fds, id, sen, false);
    // C-1: sisa pra yang gagal sebelum mengunci <id> (sumber kosong, <id> belum milik root) dibuang, agar
    // tak memblok klaim berikutnya. Bila <id> sudah terkunci, sumber kosong dipertahankan (pra berikut slot
    // ini melanjutkannya; tanpa sumber, klaim pada <id> terkunci = SLOT_BEDA).
    const kosong = readdirSync(`/proc/self/fd/${fdSumber}`).length === 0;
    if (kosong) {
      const st = pohon ? fstatSync(pohon.fdId) : null;
      const terkunci =
        st && st.uid === c.uidRoot && (st.mode & 0o777) === 0o750 && st.gid === sen.gid;
      if (!terkunci) {
        rmdirSync(DI(fdSlot, id));
        return;
      }
    }
    if (!kosong)
      langkah(() => {
        const fdKeluar = bukaDir(fds, DI(fdSumber, "keluar"), [ag.uid], "DIR_TIDAK_VALID", false);
        fchownSync(fdKeluar, ag.uid, sen.gid);
        fchmodSync(fdKeluar, 0o750);
        for (const nama of readdirSync(`/proc/self/fd/${fdKeluar}`)) {
          let fd = null;
          try {
            fd = bukaBerkas(fds, DI(fdKeluar, nama), ag.uid, "KELUAR_TIDAK_VALID");
          } catch {}
          if (fd === null) continue; // symlink/FIFO/hardlink dibiarkan; daemon menolaknya (N2)
          fchownSync(fd, ag.uid, sen.gid);
          fchmodSync(fd, 0o640);
        }
      });
    // W2 #111: HEAD clone rev/plan dicatat root untuk daemon (tanpa git; lihat `catatHeadKlon`).
    if (!kosong && KLON[slot]) langkah(() => catatHeadKlon(c, fds, fdSumber, ag, sen));
    if (pohon === null) return;
    langkah(() => {
      const fdMasuk = bukaDir(fds, DI(pohon.fdId, "masuk"), [sen.uid]);
      if (bukaBerkas(fds, DI(fdMasuk, "akhir"), sen.uid, "MASUK_TIDAK_VALID") !== null) {
        hapusPohon(c, pohon.fdSesi, fdMasuk, id, fdSlot);
      }
    });
  } finally {
    for (const fd of fds) closeSync(fd);
  }
  if (galat) throw galat;
}

/**
 * Helper harus berjalan di namespace mount host (PID 1): unit luar seneschal-sesi-* sengaja tanpa opsi
 * namespace (systemd memasang TemporaryFileSystem=/BindPaths= juga untuk "+"). Penjaga bila suatu saat
 * opsi namespace ditambahkan ke unit luar. `baca` dapat diganti tes.
 */
export function nsMountHost(baca = readlinkSync) {
  try {
    return baca("/proc/self/ns/mnt") === baca("/proc/1/ns/mnt");
  } catch {
    return false;
  }
}

function utama() {
  try {
    const [aksi, slot, id, ...sisa] = process.argv.slice(2);
    if (sisa.length > 0 || (aksi !== "pra" && aksi !== "pasca"))
      throw new GalatSesi("ARGUMEN_TIDAK_VALID");
    validasiSlotId(slot, id);
    if (process.getuid() !== 0) throw new GalatSesi("BUKAN_ROOT");
    if (!nsMountHost()) throw new GalatSesi("BUKAN_NS_HOST");
    if (aksi === "pra") pra(konteksProduksi(), slot, id);
    else pasca(konteksProduksi(), slot, id, process.env);
  } catch (e) {
    const kode = e instanceof GalatSesi ? e.kode : "GALAT_INTERNAL";
    const baris = `${JSON.stringify({ helper: kode, errno: e?.code ?? null, detail: e?.detail ?? null })}\n`;
    // stderr = berkas <id>.stderr.log (dibaca daemon/matriks); stdout unit luar = journal (observabilitas).
    process.stderr.write(baris);
    process.stdout.write(baris);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) utama();
