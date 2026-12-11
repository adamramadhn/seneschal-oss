import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buatDir, DIR_LIB, dirSementara, ID, kodeGalat, muat } from "./deploy-helpers.js";

interface Akun {
  uid: number;
  gid: number;
}
interface Konteks {
  spool: string;
  logSesi: string;
  uidRoot: number;
  fsSpool: string;
  mountinfo: () => string;
  akun: (slot: string) => { ag: Akun; sen: Akun };
  setProject: (fd: number, projid: number, dir?: boolean) => void;
  hapus: (fd: number, nama: string, batasMs?: number) => void;
  sekarang: () => string;
  hasilKotak?: (slot: string, id: string) => { hasil?: string; kode?: string; status?: string };
  setelahBuka?: () => void;
  sebelumSiap?: () => void;
  klon?: (fdKerja: number, fdBundle: number, ag: Akun, tenggat: number) => void;
  cacheDeps?: string;
  bangunDeps?: (kanonis: string, fdTar: number, kunci: string, batasMs: number) => void;
  ekstrakDeps?: (fdCache: number, tar: string, tujuan: string) => void;
  catat?: (baris: string) => void;
}
interface Helper {
  PROJID: Record<string, number>;
  konteksProduksi(): Konteks;
  pra(c: Konteks, slot: string, id: string): void;
  pasca(c: Konteks, slot: string, id: string, env: Record<string, string>): void;
  nsMountHost(baca?: (p: string) => string): boolean;
  BATAS_KLON_MS: number;
  klonProduksi(fdKerja: number, fdBundle: number, ag: Akun, tenggat?: number): void;
  jalankan(biner: string, argv: string[], fd: number, kode: string): void;
  DEPS: { maksEntri: number; umurMaksMs: number; umurSisaMs: number };
  SKRIP_TULIS_DEPS: string;
  SKRIP_TAR_DEPS: string;
  SKRIP_EKSTRAK_DEPS: string;
  argvBangunDeps(unit: string, batasMs: number): string[];
}

const H = await muat<Helper>("sesi-helper.mjs");
const ENV_C = { SERVICE_RESULT: "exit-code", EXIT_CODE: "exited", EXIT_STATUS: "1" };
const tmp = dirSementara();
afterAll(tmp.bersihkan);
const SAYA = { uid: process.getuid?.() as number, gid: process.getgid?.() as number };
const mode = (p: string) => lstatSync(p).mode & 0o7777;
let n = 0;

/**
 * Pohon buatan daemon (sesi/<id>/masuk, semua 0700) + direktori log; konteks dengan semua akun = uid
 * proses tes (non-root hanya bisa chown ke dirinya sendiri), xfs_io diganti perekam.
 */
function siapkan(o: { fs?: string; super?: string } = {}) {
  const akar = buatDir(tmp.akar, `k${n++}`);
  const spool = buatDir(akar, "spool");
  const masuk = buatDir(spool, "sesi", ID, "masuk");
  chmodSync(join(spool, "sesi"), 0o1770);
  for (const d of [join(spool, "sesi", ID), masuk]) chmodSync(d, 0o700);
  writeFileSync(join(masuk, "parameter.json"), "{}", { mode: 0o600 });
  writeFileSync(join(masuk, `jembatan.${ID}.kap`), "a".repeat(64), { mode: 0o600 });
  for (const slot of ["p1", "p2", "rev", "plan"]) chmodSync(buatDir(spool, "akar", slot), 0o711);
  chmodSync(join(spool, "akar"), 0o711);
  const logSesi = buatDir(akar, "log");
  chmodSync(logSesi, 0o750);
  const proyek: { projid: number; dir: boolean; kerjaAda: boolean }[] = [];
  const pohon = join(spool, "sesi", ID);
  // Sumber bind kotak (siap/kerja/keluar/config) buatan pra slot p1: akar/p1/<id>.
  const sumber = join(spool, "akar", "p1", ID);
  const c: Konteks = {
    spool,
    logSesi,
    uidRoot: SAYA.uid,
    fsSpool: "xfs",
    mountinfo: () =>
      `40 1 0:50 / ${spool} rw,nosuid - ${o.fs ?? "xfs"} /dev/loop0 ${o.super ?? "rw,attr2,prjquota"}`,
    akun: () => ({ ag: SAYA, sen: SAYA }),
    setProject: (_fd, projid, dir = true) =>
      proyek.push({ projid, dir, kerjaAda: existsSync(join(sumber, "kerja")) }),
    hapus: H.konteksProduksi().hapus,
    sekarang: () => "2026-12-06T00:00:00.000Z",
  };
  return { c, akar, spool, masuk, pohon, sumber, logSesi, proyek };
}

describe("helper: namespace mount host (systemd tetap memasang TemporaryFileSystem=/BindPaths= untuk +)", () => {
  it("sama dengan PID 1 → true; beda atau tak terbaca → false (utama: BUKAN_NS_HOST)", () => {
    expect(H.nsMountHost(() => "mnt:[4026531841]")).toBe(true);
    expect(
      H.nsMountHost((p) => (p.startsWith("/proc/self") ? "mnt:[4026532900]" : "mnt:[4026531841]")),
    ).toBe(false);
    expect(
      H.nsMountHost(() => {
        throw new Error("EACCES");
      }),
    ).toBe(false);
  });
  it("utama memeriksanya sebelum pra/pasca", () => {
    const kode = readFileSync(join(DIR_LIB, "sesi-helper.mjs"), "utf8");
    const utama = kode.slice(kode.indexOf("function utama()"));
    expect(
      utama.indexOf('if (!nsMountHost()) throw new GalatSesi("BUKAN_NS_HOST")'),
    ).toBeGreaterThan(-1);
    expect(utama.indexOf("BUKAN_NS_HOST")).toBeLessThan(utama.indexOf("pra(konteksProduksi()"));
  });
});

describe("helper: setProject produksi (ioctl pada fd, MS2 p3) dan detail galat", () => {
  // MS2 p3: xfs_io 6.18 `chattr` memakai file_getattr(path, AT_SYMLINK_NOFOLLOW) → /proc/self/fd/3 =
  // magic link procfs → EOPNOTSUPP. Kini ioctl FS_IOC_FSGET/SETXATTR langsung pada fd 3 (python3).
  const dirUji = () => {
    const d = buatDir(tmp.akar, `proj${n++}`);
    return openSync(d, constants.O_RDONLY | constants.O_DIRECTORY);
  };
  it("project sama + PROJINHERIT pada direktori (fs runner) → lolos, tanpa xfs_io/jalur", () => {
    const c = H.konteksProduksi();
    const fd = dirUji();
    try {
      c.setProject(fd, 0, true);
      c.setProject(fd, 0, false);
    } finally {
      closeSync(fd);
    }
  });
  it("project tak bisa diganti (fs tanpa kuota project, non-root) → XFS_GAGAL dengan detail stderr", () => {
    const fd = dirUji();
    try {
      let galat: { kode?: string; detail?: string } = {};
      try {
        H.konteksProduksi().setProject(fd, 4242, true);
      } catch (e) {
        galat = e as typeof galat;
      }
      expect(galat.kode).toBe("XFS_GAGAL");
      expect(galat.detail).toMatch(
        /^\/usr\/bin\/python3: status 1: .*(Operation not supported|not permitted|Invalid argument)/,
      );
    } finally {
      closeSync(fd);
    }
  });
  it("jalankan: detail = biner + status + ekor stderr tanpa karakter kontrol", () => {
    const fd = dirUji();
    try {
      let galat: { kode?: string; detail?: string } = {};
      try {
        H.jalankan("/bin/sh", ["-c", "printf 'a\\033[31mb\\nc' >&2; exit 3"], fd, "UJI");
      } catch (e) {
        galat = e as typeof galat;
      }
      expect(galat.kode).toBe("UJI");
      expect(galat.detail).toBe("/bin/sh: status 3: a [31mb c");
    } finally {
      closeSync(fd);
    }
  });
});

describe("helper pasca: sisa pra gagal (C-1) dan label slot (C-3)", () => {
  it("sumber kosong + <id> belum terkunci → dibuang; sumber kosong + <id> terkunci → dipertahankan", () => {
    const s = siapkan();
    const c: Konteks = {
      ...s.c,
      setelahBuka: () => {
        throw new Error("putus");
      },
    };
    expect(() => H.pra(c, "p1", ID)).toThrow();
    expect(readdirSync(s.sumber)).toEqual([]);
    H.pasca(s.c, "p1", ID, ENV_C);
    expect(existsSync(s.sumber)).toBe(false);
    const t = siapkan();
    const c2: Konteks = {
      ...t.c,
      setProject: () => {
        throw new Error("XFS");
      },
    };
    expect(() => H.pra(c2, "p1", ID)).toThrow();
    expect(mode(t.pohon)).toBe(0o750);
    H.pasca(t.c, "p1", ID, ENV_C);
    expect(existsSync(t.sumber)).toBe(true);
    H.pra(t.c, "p1", ID);
    expect(existsSync(join(t.sumber, "kerja"))).toBe(true);
    const baris = readFileSync(join(t.logSesi, `${ID}.status.jsonl`), "utf8")
      .trim()
      .split("\n");
    expect(JSON.parse(baris[0] as string).slot).toBe("p1");
  });
});

describe("helper pra", () => {
  it("menyiapkan pohon: mode/grup, placeholder milik root, log, project sebelum subdirektori", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    expect(mode(s.masuk)).toBe(0o750);
    expect(mode(join(s.masuk, "parameter.json"))).toBe(0o640);
    expect(mode(join(s.masuk, `jembatan.${ID}.kap`))).toBe(0o640);
    expect(mode(join(s.sumber, "kerja"))).toBe(0o700);
    expect(mode(join(s.sumber, "keluar"))).toBe(0o750);
    expect(mode(join(s.sumber, "config"))).toBe(0o700);
    for (const f of ["settings.json", "CLAUDE.md"]) {
      expect(lstatSync(join(s.sumber, "config", f)).isFile()).toBe(true);
      expect(mode(join(s.sumber, "config", f))).toBe(0o444);
    }
    for (const d of ["agents", "commands", "skills"])
      expect(mode(join(s.sumber, "config", d))).toBe(0o555);
    for (const f of [`${ID}.stream.jsonl`, `${ID}.stderr.log`])
      expect(mode(join(s.logSesi, f))).toBe(0o640);
    // <id> lebih dulu (sebelum subdirektori), lalu masuk/ dan tiap berkasnya (dibuat sebelum +P).
    expect(s.proyek).toEqual([
      { projid: H.PROJID.p1, dir: true, kerjaAda: false },
      { projid: H.PROJID.p1, dir: true, kerjaAda: false },
      { projid: H.PROJID.p1, dir: false, kerjaAda: false },
      { projid: H.PROJID.p1, dir: false, kerjaAda: false },
      // Sumber kotak akar/p1/<id>, juga sebelum subdirektorinya dibuat.
      { projid: H.PROJID.p1, dir: true, kerjaAda: false },
    ]);
    expect(mode(s.sumber)).toBe(0o750);
  });

  it("idempoten dan memaksa ulang mode yang diubah sesi", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    chmodSync(join(s.sumber, "kerja"), 0o777);
    chmodSync(join(s.sumber, "keluar"), 0o700);
    writeFileSync(join(s.masuk, "prompt.txt"), "x", { mode: 0o600 });
    H.pra(s.c, "p1", ID);
    expect(mode(join(s.sumber, "kerja"))).toBe(0o700);
    expect(mode(join(s.sumber, "keluar"))).toBe(0o750);
    expect(mode(join(s.masuk, "prompt.txt"))).toBe(0o640);
    expect(s.proyek.map((p) => p.projid)).toEqual(Array(11).fill(H.PROJID.p1));
  });

  it("argumen tak valid ditolak sebelum menyentuh disk", () => {
    const s = siapkan();
    expect(kodeGalat(() => H.pra(s.c, "p9", ID))).toBe("SLOT_TIDAK_VALID");
    expect(kodeGalat(() => H.pra(s.c, "p1", "../x"))).toBe("ID_TIDAK_VALID");
    expect(kodeGalat(() => H.pra(s.c, "p1", `${ID}\n`))).toBe("ID_TIDAK_VALID");
    expect(existsSync(join(s.sumber, "kerja"))).toBe(false);
  });

  it("spool bukan XFS atau bukan titik mount → ditolak", () => {
    expect(kodeGalat(() => H.pra(siapkan({ fs: "ext4" }).c, "p1", ID))).toBe("SPOOL_BUKAN_XFS");
    const s = siapkan();
    expect(kodeGalat(() => H.pra({ ...s.c, mountinfo: () => "" }, "p1", ID))).toBe(
      "SPOOL_BUKAN_XFS",
    );
  });

  it("<id> symlink ke direktori lain → ditolak, target tak disentuh", () => {
    const s = siapkan();
    const lain = buatDir(s.akar, "lain");
    chmodSync(lain, 0o700);
    execFileSync("rm", ["-r", s.pohon]);
    symlinkSync(lain, s.pohon);
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("DIR_TIDAK_VALID");
    expect(existsSync(join(lain, "kerja"))).toBe(false);
  });

  it.each(["kerja", "keluar", "config", "siap"])(
    "%s tanaman daemon di <id> → POHON_TIDAK_VALID sebelum mutasi apa pun; target tak disentuh",
    (nama) => {
      const s = siapkan();
      const luar = buatDir(s.akar, "luar");
      chmodSync(luar, 0o755);
      symlinkSync(luar, join(s.pohon, nama));
      expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("POHON_TIDAK_VALID");
      expect(mode(luar)).toBe(0o755);
      expect(mode(s.pohon)).toBe(0o700);
      expect(s.proyek).toEqual([]);
      expect(existsSync(s.sumber)).toBe(false);
    },
  );

  it.each(["kerja", "keluar", "config"])(
    "%s symlink di sumber akar/<slot>/<id> → DIR_TIDAK_VALID, mode target tetap",
    (nama) => {
      const s = siapkan();
      const luar = buatDir(s.akar, "luar");
      chmodSync(luar, 0o755);
      chmodSync(buatDir(s.sumber), 0o700);
      symlinkSync(luar, join(s.sumber, nama));
      expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("DIR_TIDAK_VALID");
      expect(mode(luar)).toBe(0o755);
    },
  );

  it("masuk: symlink, hardlink, FIFO, subdirektori ditolak; target symlink tak di-chmod", () => {
    const kasus: [string, (masuk: string, akar: string) => void][] = [
      ["symlink", (m, a) => symlinkSync(join(a, "rahasia"), join(m, "tautan"))],
      ["hardlink", (m) => linkSync(join(m, "parameter.json"), join(m, "kembar"))],
      ["fifo", (m) => execFileSync("mkfifo", [join(m, "fifo")])],
      ["dir", (m) => mkdirSync(join(m, "sub"))],
    ];
    for (const [, buat] of kasus) {
      const s = siapkan();
      writeFileSync(join(s.akar, "rahasia"), "x", { mode: 0o600 });
      buat(s.masuk, s.akar);
      expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("MASUK_TIDAK_VALID");
      expect(mode(join(s.akar, "rahasia"))).toBe(0o600);
    }
  });

  it("pemilik salah atau direktori induk bisa ditulis grup → ditolak", () => {
    const s = siapkan();
    const lain = { uid: SAYA.uid + 1, gid: SAYA.gid };
    expect(
      kodeGalat(() => H.pra({ ...s.c, akun: () => ({ ag: SAYA, sen: lain }) }, "p1", ID)),
    ).toBe("DIR_TIDAK_VALID");
    expect(kodeGalat(() => H.pra({ ...s.c, uidRoot: SAYA.uid + 1 }, "p1", ID))).toBe(
      "DIR_TIDAK_VALID",
    );
    chmodSync(join(s.spool, "sesi"), 0o770);
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("DIR_TIDAK_VALID");
  });

  it("slot lain dengan id sama → SLOT_BEDA sebelum mutasi apa pun (S5); pasca-nya tak menyentuh pohon", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    const n0 = s.proyek.length;
    chmodSync(s.masuk, 0o750);
    const lain = { uid: SAYA.uid + 1, gid: SAYA.gid + 1 };
    const cLain: Konteks = { ...s.c, akun: () => ({ ag: lain, sen: SAYA }) };
    expect(kodeGalat(() => H.pra(cLain, "p2", ID))).toBe("SLOT_BEDA");
    expect(s.proyek.length).toBe(n0);
    expect(existsSync(join(s.spool, "akar", "p2", ID))).toBe(false);
    writeFileSync(join(s.masuk, "akhir"), "");
    H.pasca(cLain, "p2", ID, { SERVICE_RESULT: "exit-code" });
    expect(existsSync(s.pohon)).toBe(true);
    expect(existsSync(join(s.sumber, "kerja"))).toBe(true);
    expect(existsSync(join(s.masuk, "akhir"))).toBe(true);
  });

  it("<id> sudah terkunci tetapi sumber slot ini tak ada → SLOT_BEDA (direktori kosong dibuang)", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    execFileSync("rm", ["-r", s.sumber]);
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("SLOT_BEDA");
    expect(existsSync(s.sumber)).toBe(false);
  });

  it("akar/<slot> bisa ditulis grup/lain atau bukan direktori → ditolak", () => {
    const s = siapkan();
    chmodSync(join(s.spool, "akar", "p1"), 0o777);
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("DIR_TIDAK_VALID");
    const t = siapkan();
    execFileSync("rm", ["-r", join(t.spool, "akar", "p2")]);
    symlinkSync(join(t.spool, "akar", "p1"), join(t.spool, "akar", "p2"));
    expect(kodeGalat(() => H.pra(t.c, "p1", ID))).toBe("DIR_TIDAK_VALID");
  });

  it("placeholder config yang sudah ada tapi symlink/jenis salah → ditolak", () => {
    const s = siapkan();
    const config = buatDir(s.sumber, "config");
    symlinkSync(join(s.akar, "x"), join(config, "settings.json"));
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("CONFIG_TIDAK_VALID");
    const t = siapkan();
    writeFileSync(join(buatDir(t.sumber, "config"), "skills"), "");
    expect(kodeGalat(() => H.pra(t.c, "p1", ID))).toBe("CONFIG_TIDAK_VALID");
  });

  it("berkas log symlink → ditolak, target tak di-chmod", () => {
    const s = siapkan();
    writeFileSync(join(s.akar, "shadow"), "x", { mode: 0o600 });
    symlinkSync(join(s.akar, "shadow"), join(s.logSesi, `${ID}.stream.jsonl`));
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("LOG_TIDAK_VALID");
    expect(mode(join(s.akar, "shadow"))).toBe(0o600);
  });
});

describe("helper pra: penguncian pohon dan spool (TOCTOU sumber bind, N6)", () => {
  it("<id> dikunci root:seneschal 0750 sebelum subdirektori dibuat", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    expect(mode(s.pohon)).toBe(0o750);
    expect(statSync(s.pohon).gid).toBe(SAYA.gid);
  });

  it.each([0o700, 0o770, 0o1777, 0o1750])("sesi/ mode %o (bukan 1770) → ditolak", (m) => {
    const s = siapkan();
    chmodSync(join(s.spool, "sesi"), m);
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("DIR_TIDAK_VALID");
    expect(existsSync(join(s.sumber, "kerja"))).toBe(false);
  });

  it("sesi/ bergrup lain → ditolak", () => {
    const s = siapkan();
    const sen = { uid: SAYA.uid, gid: SAYA.gid + 1 };
    expect(kodeGalat(() => H.pra({ ...s.c, akun: () => ({ ag: SAYA, sen }) }, "p1", ID))).toBe(
      "DIR_TIDAK_VALID",
    );
  });

  it("spool XFS tanpa prjquota/pquota → ditolak; pquota diterima", () => {
    expect(kodeGalat(() => H.pra(siapkan({ super: "rw,attr2,noquota" }).c, "p1", ID))).toBe(
      "SPOOL_TANPA_KUOTA",
    );
    expect(kodeGalat(() => H.pra(siapkan({ super: "rw,usrquota" }).c, "p1", ID))).toBe(
      "SPOOL_TANPA_KUOTA",
    );
    expect(kodeGalat(() => H.pra(siapkan({ super: "rw,pquota" }).c, "p1", ID))).toBe(undefined);
  });
});

describe("helper pra: POHON_BERUBAH (rename di jendela buka→kunci)", () => {
  it("<id> ditukar setelah dibuka (kerja → symlink ke luar) → ditolak, target tak disentuh", () => {
    const s = siapkan();
    const luar = buatDir(s.akar, "root-palsu");
    chmodSync(luar, 0o700);
    const c: Konteks = {
      ...s.c,
      setelahBuka: () => {
        renameSync(s.pohon, `${s.pohon}.lama`);
        buatDir(s.pohon, "masuk");
        chmodSync(s.pohon, 0o700);
        symlinkSync(luar, join(s.sumber, "kerja"));
      },
    };
    expect(kodeGalat(() => H.pra(c, "p1", ID))).toBe("POHON_BERUBAH");
    expect(mode(luar)).toBe(0o700);
    expect(readdirSync(luar)).toEqual([]);
    expect(lstatSync(join(s.sumber, "kerja")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(`${s.pohon}.lama`, "kerja"))).toBe(false);
  });
});

describe("helper pra: siap/ (L6)", () => {
  it("salinan root prompt + kapabilitas, mcp.json dari templat; root:grup slot 0640", () => {
    const s = siapkan();
    writeFileSync(join(s.masuk, "prompt.txt"), "kerjakan T-9", { mode: 0o600 });
    H.pra(s.c, "p2", ID);
    const sumberP2 = join(s.spool, "akar", "p2", ID);
    const siap = join(sumberP2, "siap");
    expect(mode(siap)).toBe(0o750);
    expect(readFileSync(join(siap, "prompt.txt"), "utf8")).toBe("kerjakan T-9");
    expect(readFileSync(join(siap, "jembatan.kap"), "utf8")).toBe("a".repeat(64));
    expect(JSON.parse(readFileSync(join(siap, "mcp.json"), "utf8")).mcpServers.cairn.args).toEqual([
      "--socket",
      "/run/seneschal/jembatan/p2/sock",
      "--kap-file",
      `${s.pohon}/siap/jembatan.kap`,
    ]);
    for (const f of ["prompt.txt", "jembatan.kap", "mcp.json"]) {
      expect(mode(join(siap, f))).toBe(0o640);
      expect(statSync(join(siap, f)).nlink).toBe(1);
    }
  });

  it("siap/ yang sudah ada tetapi bukan milik root (buatan daemon) → SIAP_TIDAK_VALID", () => {
    const s = siapkan();
    chmodSync(buatDir(s.sumber), 0o700);
    buatDir(s.sumber, "siap");
    writeFileSync(join(s.sumber, "siap", "mcp.json"), '{"mcpServers":{"x":{"command":"/bin/sh"}}}');
    // Injeksi uid: tepat sebelum langkah siap/, "root" bukan lagi pemilik direktori yang sudah ada.
    const c: Konteks = { ...s.c };
    c.sebelumSiap = () => {
      c.uidRoot = SAYA.uid + 1;
    };
    expect(kodeGalat(() => H.pra(c, "p1", ID))).toBe("SIAP_TIDAK_VALID");
    expect(readFileSync(join(s.sumber, "siap", "mcp.json"), "utf8")).toMatch(/bin\/sh/);
  });

  it("siap/ berupa symlink atau berkas → SIAP_TIDAK_VALID", () => {
    const a = siapkan();
    chmodSync(buatDir(a.sumber), 0o700);
    symlinkSync(buatDir(a.akar, "luar"), join(a.sumber, "siap"));
    expect(kodeGalat(() => H.pra(a.c, "p1", ID))).toBe("SIAP_TIDAK_VALID");
    expect(readdirSync(join(a.akar, "luar"))).toEqual([]);
    const b = siapkan();
    chmodSync(buatDir(b.sumber), 0o700);
    writeFileSync(join(b.sumber, "siap"), "");
    expect(kodeGalat(() => H.pra(b.c, "p1", ID))).toBe("SIAP_TIDAK_VALID");
  });

  it("mcp.json pilihan daemon di masuk/ diabaikan; tanpa kapabilitas → tanpa server", () => {
    const s = siapkan();
    execFileSync("rm", [join(s.masuk, `jembatan.${ID}.kap`)]);
    writeFileSync(join(s.masuk, "mcp.json"), '{"mcpServers":{"x":{"command":"/bin/sh"}}}', {
      mode: 0o600,
    });
    H.pra(s.c, "p1", ID);
    expect(readFileSync(join(s.sumber, "siap", "mcp.json"), "utf8")).toBe('{"mcpServers":{}}\n');
    expect(existsSync(join(s.sumber, "siap", "jembatan.kap"))).toBe(false);
  });

  it.each([
    ["parameter.json", "PARAMETER_TIDAK_VALID"],
    ["akhir", "MASUK_TIDAK_VALID"],
  ])(
    "%s di masuk/: symlink/hardlink → MASUK_TIDAK_VALID, > 64 KiB → %s; tak disalin ke siap/",
    (nama, kode) => {
      // symlink/hardlink sudah ditolak pemeriksaan isi masuk/ (langkah 4); ukuran saat disalin ke siap/.
      const kasus: [string, (m: string, akar: string) => void][] = [
        [
          "symlink",
          (m, a) => {
            writeFileSync(join(a, "rahasia"), "{}");
            rmSync(join(m, nama), { force: true });
            symlinkSync(join(a, "rahasia"), join(m, nama));
          },
        ],
        [
          "hardlink",
          (m) => {
            writeFileSync(join(m, nama), "{}", { mode: 0o600 });
            linkSync(join(m, nama), join(m, `${nama}.kembar`));
          },
        ],
        ["besar", (m) => writeFileSync(join(m, nama), "x".repeat(64 * 1024 + 1), { mode: 0o600 })],
      ];
      for (const [jenis, buat] of kasus) {
        const s = siapkan();
        buat(s.masuk, s.akar);
        expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe(
          jenis === "besar" ? kode : "MASUK_TIDAK_VALID",
        );
        expect(existsSync(join(s.sumber, "siap", nama))).toBe(false);
      }
    },
  );

  it("prompt/kapabilitas hilang di giliran berikut → salinan lama dihapus", () => {
    const s = siapkan();
    writeFileSync(join(s.masuk, "prompt.txt"), "x", { mode: 0o600 });
    H.pra(s.c, "p1", ID);
    execFileSync("rm", [join(s.masuk, "prompt.txt"), join(s.masuk, `jembatan.${ID}.kap`)]);
    H.pra(s.c, "p1", ID);
    // parameter.json tetap (masih ada di masuk/); akhir tak ada → tak disalin.
    expect(readdirSync(join(s.sumber, "siap")).sort()).toEqual(["mcp.json", "parameter.json"]);
    writeFileSync(join(s.masuk, "akhir"), "", { mode: 0o600 });
    H.pra(s.c, "p1", ID);
    expect(readdirSync(join(s.sumber, "siap")).sort()).toEqual([
      "akhir",
      "mcp.json",
      "parameter.json",
    ]);
    expect(mode(join(s.sumber, "siap", "akhir"))).toBe(0o640);
    execFileSync("rm", [join(s.masuk, "akhir")]);
    H.pra(s.c, "p1", ID);
    expect(readdirSync(join(s.sumber, "siap")).sort()).toEqual(["mcp.json", "parameter.json"]);
  });

  it("prompt raksasa / kapabilitas raksasa → ditolak", () => {
    const a = siapkan();
    writeFileSync(join(a.masuk, "prompt.txt"), Buffer.alloc(1024 * 1024 + 1), { mode: 0o600 });
    expect(kodeGalat(() => H.pra(a.c, "p1", ID))).toBe("PROMPT_TIDAK_VALID");
    const b = siapkan();
    writeFileSync(join(b.masuk, `jembatan.${ID}.kap`), "a".repeat(257), { mode: 0o600 });
    expect(kodeGalat(() => H.pra(b.c, "p1", ID))).toBe("KAP_TIDAK_VALID");
  });

  it("prompt symlink ke kredensial → ditolak sebelum disalin", () => {
    const s = siapkan();
    writeFileSync(join(s.akar, "claude-oauth"), "sk-ant-rahasia", { mode: 0o600 });
    symlinkSync(join(s.akar, "claude-oauth"), join(s.masuk, "prompt.txt"));
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("MASUK_TIDAK_VALID");
    expect(existsSync(join(s.sumber, "siap", "prompt.txt"))).toBe(false);
  });
});

describe("helper pasca", () => {
  const ENV = { SERVICE_RESULT: "success", EXIT_CODE: "exited", EXIT_STATUS: "0" };

  it("S2: hasil unit kotak (timeout/signal) ikut di baris status; nilai aneh jadi null", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    const c: Konteks = { ...s.c, hasilKotak: () => ({ hasil: "timeout", kode: "2", status: "9" }) };
    H.pasca(c, "p1", ID, { SERVICE_RESULT: "exit-code", EXIT_CODE: "exited", EXIT_STATUS: "1" });
    const c2: Konteks = {
      ...s.c,
      hasilKotak: () => ({ hasil: "x y", kode: "-1", status: "9;rm" }),
    };
    H.pasca(c2, "p1", ID, ENV);
    const baris = readFileSync(join(s.logSesi, `${ID}.status.jsonl`), "utf8")
      .trim()
      .split("\n");
    expect(JSON.parse(baris[0] as string).kotak).toEqual({
      hasil: "timeout",
      kode: "2",
      status: "9",
    });
    expect(JSON.parse(baris[1] as string).kotak).toEqual({ hasil: null, kode: null, status: null });
  });

  it("status ditambahkan per giliran; keluar dibuka untuk daemon; symlink/FIFO dilewati", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    const keluar = join(s.sumber, "keluar");
    writeFileSync(join(keluar, "hasil.bundle"), "b", { mode: 0o600 });
    writeFileSync(join(s.akar, "target"), "t", { mode: 0o600 });
    symlinkSync(join(s.akar, "target"), join(keluar, "tautan"));
    execFileSync("mkfifo", [join(keluar, "fifo")]);
    chmodSync(keluar, 0o700);
    H.pasca(s.c, "p1", ID, ENV);
    H.pasca(s.c, "p1", ID, { ...ENV, SERVICE_RESULT: "timeout" });
    const baris = readFileSync(join(s.logSesi, `${ID}.status.jsonl`), "utf8")
      .trim()
      .split("\n");
    expect(baris.map((b) => JSON.parse(b).hasil)).toEqual(["success", "timeout"]);
    expect(mode(join(s.logSesi, `${ID}.status.jsonl`))).toBe(0o640);
    expect(mode(keluar)).toBe(0o750);
    expect(mode(join(keluar, "hasil.bundle"))).toBe(0o640);
    expect(mode(join(s.akar, "target"))).toBe(0o600);
    expect(existsSync(s.pohon)).toBe(true);
  });

  it("penanda akhir → pohon dihapus tanpa mengikuti symlink", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    const luar = buatDir(s.akar, "luar");
    writeFileSync(join(luar, "jangan"), "x");
    symlinkSync(luar, join(s.sumber, "kerja", "tautan"));
    buatDir(s.sumber, "kerja", "repo", "a", "b");
    writeFileSync(join(s.masuk, "akhir"), "");
    H.pasca(s.c, "p1", ID, ENV);
    expect(existsSync(s.pohon)).toBe(false);
    expect(existsSync(join(luar, "jangan"))).toBe(true);
    expect(statSync(join(s.spool, "sesi")).isDirectory()).toBe(true);
  });

  it("akhir: rename atomik ke .hapus-<id>-<acak> lalu hapus; .hapus-<id> tanaman daemon tak disentuh", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    const tanaman = join(s.spool, "sesi", `.hapus-${ID}`);
    buatDir(tanaman, "besar", "sekali");
    writeFileSync(join(s.masuk, "akhir"), "");
    const dihapus: string[] = [];
    H.pasca(
      {
        ...s.c,
        hapus: (fd, nama) => {
          dihapus.push(nama);
          s.c.hapus(fd, nama);
        },
      },
      "p1",
      ID,
      ENV,
    );
    expect(existsSync(s.pohon)).toBe(false);
    expect(existsSync(s.sumber)).toBe(false);
    // Pohon <id> dan sumber akar/p1/<id>: nama sampah unik yang sama di kedua induk.
    expect(dihapus).toHaveLength(2);
    expect(dihapus[0]).toMatch(new RegExp(`^\\.hapus-${ID}-[0-9a-f]{16}$`));
    expect(dihapus[1]).toBe(dihapus[0]);
    expect(readdirSync(join(s.spool, "akar", "p1"))).toEqual([]);
    expect(existsSync(join(tanaman, "besar", "sekali"))).toBe(true);
    expect(readdirSync(join(s.spool, "sesi"))).toEqual([`.hapus-${ID}`]);
  });

  it("rm terputus: nama sesi sudah hilang, sisa .hapus-<id> tertinggal, akhir sudah dihapus", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    writeFileSync(join(s.masuk, "akhir"), "");
    const gagal: Konteks = {
      ...s.c,
      hapus: () => {
        throw new Error("terbunuh");
      },
    };
    expect(() => H.pasca(gagal, "p1", ID, ENV)).toThrow();
    const sisa = readdirSync(join(s.spool, "sesi"));
    expect(sisa).toHaveLength(1);
    const sampah = join(s.spool, "sesi", sisa[0] as string);
    expect(sisa[0]).toMatch(/^\.hapus-/);
    expect(existsSync(s.pohon)).toBe(false);
    expect(existsSync(join(sampah, "masuk", "akhir"))).toBe(false);
    expect(existsSync(s.sumber)).toBe(false);
    const sisaAkar = readdirSync(join(s.spool, "akar", "p1"));
    expect(sisaAkar).toEqual([sisa[0]]);
    expect(existsSync(join(s.spool, "akar", "p1", sisaAkar[0] as string, "kerja"))).toBe(true);
  });

  it("akhir symlink atau milik uid lain → tidak menghapus", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    writeFileSync(join(s.akar, "akhir"), "");
    symlinkSync(join(s.akar, "akhir"), join(s.masuk, "akhir"));
    expect(kodeGalat(() => H.pasca(s.c, "p1", ID, ENV))).toBe("MASUK_TIDAK_VALID");
    expect(existsSync(s.pohon)).toBe(true);
  });

  it("pohon belum ada → hanya status, tanpa galat", () => {
    const s = siapkan();
    execFileSync("rm", ["-r", s.pohon]);
    H.pasca(s.c, "p1", ID, ENV);
    expect(readFileSync(join(s.logSesi, `${ID}.status.jsonl`), "utf8")).toMatch(/"success"/);
  });

  it("status: berkas symlink ditolak, langkah lain tetap jalan", () => {
    const s = siapkan();
    H.pra(s.c, "p1", ID);
    writeFileSync(join(s.akar, "t"), "", { mode: 0o600 });
    symlinkSync(join(s.akar, "t"), join(s.logSesi, `${ID}.status.jsonl`));
    writeFileSync(join(s.masuk, "akhir"), "");
    expect(kodeGalat(() => H.pasca(s.c, "p1", ID, ENV))).toBe("LOG_TIDAK_VALID");
    expect(readFileSync(join(s.akar, "t"), "utf8")).toBe("");
    expect(existsSync(s.pohon)).toBe(false);
  });
});

describe("helper sebagai proses", () => {
  it.each([
    [["pra", "p1", ID], "BUKAN_ROOT"],
    [["hapus", "p1", ID], "ARGUMEN_TIDAK_VALID"],
    [["pra", "p1", ID, "x"], "ARGUMEN_TIDAK_VALID"],
    [["pra", "p1", "../../etc"], "ID_TIDAK_VALID"],
    [["pasca", "root", ID], "SLOT_TIDAK_VALID"],
  ])("%j → keluar 1, galat JSON di stderr (berkas) dan stdout (journal unit luar)", (arg, kode) => {
    if (SAYA.uid === 0) return;
    const r = spawnSync(process.execPath, [join(DIR_LIB, "sesi-helper.mjs"), ...arg], {
      encoding: "utf8",
      env: {},
    });
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stderr)).toEqual({ helper: kode, errno: null, detail: null });
    expect(r.stdout).toBe(r.stderr);
  });
});

describe("helper pra: bundle diantar sebagai salinan root (Z15/S17) + clone rev/plan", () => {
  const ENV_GIT = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const git = (cwd: string, ...a: string[]) =>
    execFileSync("git", a, { cwd, env: ENV_GIT, encoding: "utf8" }).trim();
  /** Repo kecil + bundle berisi tepat satu ref `ref` (plus symlink di pohon). */
  function bundle(akar: string, tujuan: string, ref = "refs/seneschal-review/T-1", lain?: string) {
    const r = buatDir(akar, `repo${n++}`);
    git(r, "init", "-q", "-b", "main");
    writeFileSync(join(r, "a.ts"), "export const a = 1;\n");
    symlinkSync("/etc/passwd", join(r, "tautan"));
    git(r, "add", "-A");
    git(r, "commit", "-qm", "c");
    const sha = git(r, "rev-parse", "HEAD");
    git(r, "update-ref", ref, sha);
    if (lain) git(r, "update-ref", lain, sha);
    git(r, "bundle", "create", "-q", tujuan, ref, ...(lain ? [lain] : []));
    chmodSync(tujuan, 0o600);
    return sha;
  }

  it("basis.bundle/review.bundle → siap/ root:grup 0640 isi sama; hilang di giliran berikut → dihapus", () => {
    const s = siapkan();
    writeFileSync(join(s.masuk, "basis.bundle"), "isi bundle basis", { mode: 0o600 });
    H.pra(s.c, "p1", ID);
    const siap = join(s.sumber, "siap");
    expect(readFileSync(join(siap, "basis.bundle"), "utf8")).toBe("isi bundle basis");
    expect(mode(join(siap, "basis.bundle"))).toBe(0o640);
    expect(existsSync(join(siap, "review.bundle"))).toBe(false);
    rmSync(join(s.masuk, "basis.bundle"));
    H.pra(s.c, "p1", ID);
    expect(existsSync(join(siap, "basis.bundle"))).toBe(false);
  });

  it("bundle > 64 MiB (berkas jarang) → BUNDLE_TIDAK_VALID; symlink/hardlink → ditolak pemindai masuk/", () => {
    const s = siapkan();
    const f = join(s.masuk, "basis.bundle");
    closeSync(openSync(f, "w", 0o600));
    execFileSync("truncate", ["-s", String(64 * 1024 * 1024 + 1), f]);
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("BUNDLE_TIDAK_VALID");
    expect(existsSync(join(s.sumber, "siap", "basis.bundle"))).toBe(false);
    rmSync(f);
    symlinkSync("/etc/passwd", f);
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("MASUK_TIDAK_VALID");
    rmSync(f);
    writeFileSync(join(s.akar, "asli"), "x", { mode: 0o600 });
    linkSync(join(s.akar, "asli"), f);
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("MASUK_TIDAK_VALID");
    expect(existsSync(join(s.sumber, "siap", "basis.bundle"))).toBe(false);
  });

  it("rev: clone dari siap/review.bundle ke kerja/ pada ujung ref, symlink jadi berkas biasa; giliran berikut tak di-clone ulang", () => {
    const s = siapkan();
    const sha = bundle(s.akar, join(s.masuk, "review.bundle"));
    H.pra(s.c, "rev", ID);
    const kerja = join(s.spool, "akar", "rev", ID, "kerja");
    expect(mode(kerja)).toBe(0o750);
    expect(git(kerja, "rev-parse", "HEAD")).toBe(sha);
    expect(lstatSync(join(kerja, "tautan")).isSymbolicLink()).toBe(false);
    expect(existsSync(join(kerja, ".git", "hooks", "post-checkout"))).toBe(false);
    const sumber = join(s.spool, "akar", "rev", ID);
    expect(mode(join(sumber, "klon.selesai"))).toBe(0o400);
    writeFileSync(join(kerja, "penanda"), "x");
    H.pra(s.c, "rev", ID); // penanda root ada → tidak di-clone ulang, isi dibiarkan
    expect(existsSync(join(kerja, "penanda"))).toBe(true);
    // C5: sesudah clone selesai bundle tak disalin lagi ke siap/.
    expect(existsSync(join(sumber, "siap", "review.bundle"))).toBe(false);
  });

  it("W2 #111: pasca rev/plan mencatat HEAD LEPAS clone ke akar/<slot>/<id>/klon.head (0440, tanpa git); pra menghapus yang lama; bukan lepas/symlink → tanpa berkas", () => {
    const s = siapkan();
    const sha = bundle(s.akar, join(s.masuk, "review.bundle"));
    H.pra(s.c, "rev", ID);
    const sumber = join(s.spool, "akar", "rev", ID);
    const berkas = join(sumber, "klon.head");
    const kerja = join(sumber, "kerja");
    expect(existsSync(berkas)).toBe(false);
    // Git TIDAK dijalankan pasca: PATH tanpa git tetap mencatat.
    const pathLama = process.env.PATH;
    process.env.PATH = "/nonexistent";
    try {
      H.pasca(s.c, "rev", ID, { SERVICE_RESULT: "success" });
    } finally {
      process.env.PATH = pathLama;
    }
    expect(readFileSync(berkas, "utf8")).toBe(`${sha}\n`);
    expect(mode(berkas)).toBe(0o440);
    // Giliran berikut: pra menghapus catatan lama sebelum sesi jalan.
    H.pra(s.c, "rev", ID);
    expect(existsSync(berkas)).toBe(false);
    // Sesi mengubah HEAD: ref simbolik / symlink / isi lain → tak ada catatan (daemon: KLON_BERUBAH).
    const head = join(kerja, ".git", "HEAD");
    const kasus: [string, () => void][] = [
      ["ref", () => writeFileSync(head, "ref: refs/heads/main\n")],
      [
        "symlink",
        () => {
          rmSync(head);
          writeFileSync(join(s.akar, "head-asli"), `${sha}\n`);
          symlinkSync(join(s.akar, "head-asli"), head);
        },
      ],
      [
        ".git symlink",
        () => {
          rmSync(join(kerja, ".git"), { recursive: true });
          symlinkSync(s.akar, join(kerja, ".git"));
        },
      ],
    ];
    for (const [nama, buat] of kasus) {
      writeFileSync(berkas, "basi\n"); // catatan basi pun dihapus pasca
      buat();
      H.pasca(s.c, "rev", ID, { SERVICE_RESULT: "success" });
      expect([nama, existsSync(berkas)]).toEqual([nama, false]);
    }
    // p1 (bukan clone daemon): tak pernah ada klon.head.
    const t = siapkan();
    H.pra(t.c, "p1", ID);
    H.pasca(t.c, "p1", ID, { SERVICE_RESULT: "success" });
    expect(existsSync(join(t.sumber, "klon.head"))).toBe(false);
  });

  it("Z15 #116 (deploy pertama): git uid slot TAK bisa menelusuri akar/<slot>/<id> → clone tetap jalan (staging di akar/<slot>, project slot)", () => {
    // Produksi: akar/rev/<id> = root:seneschal 0750; uid `rev` bukan anggota grup seneschal → tak bisa
    // menelusuri. git me-resolve cwd ke jalur ABSOLUT (stat getcwd saat discovery; realpath gitdir/work tree),
    // jadi cwd /proc/self/fd/3 tak menolong. Disimulasikan dengan mode 0 SELAMA git berjalan: pemeriksaan izin
    // penelusuran berlaku juga bagi pemilik non-root, sama seperti bagi uid slot.
    const s = siapkan();
    const sha = bundle(s.akar, join(s.masuk, "review.bundle"));
    const sumber = join(s.spool, "akar", "rev", ID);
    const akarSlot = join(s.spool, "akar", "rev");
    let cwdGit = "";
    const c: Konteks = {
      ...s.c,
      klon: (fdKerja, fdBundle, ag, tenggat) => {
        cwdGit = readlinkSync(`/proc/self/fd/${fdKerja}`);
        chmodSync(sumber, 0);
        try {
          H.klonProduksi(fdKerja, fdBundle, ag, tenggat);
        } finally {
          chmodSync(sumber, 0o750);
        }
      },
    };
    H.pra(c, "rev", ID);
    expect(git(join(sumber, "kerja"), "rev-parse", "HEAD")).toBe(sha);
    // Clone dikerjakan di akar/<slot>/.klon-<id>-<acak> (bukan di <id>), lalu di-rename ke <id>/kerja.
    expect(cwdGit.startsWith(join(akarSlot, `.klon-${ID}-`))).toBe(true);
    expect(readdirSync(akarSlot).filter((x) => x.startsWith(".klon-"))).toEqual([]);
    expect(mode(join(sumber, "klon.selesai"))).toBe(0o400);
    // Direktori staging diberi project XFS slot rev (PROJINHERIT) sebelum git menulis (kuota slot berlaku).
    expect(s.proyek).toContainEqual(expect.objectContaining({ projid: H.PROJID.rev, dir: true }));
  });

  it("Z15 #116: sisa staging .klon-<id>-* di akar/<slot> dibuang pra (id ini saja) dan pasca akhir; id lain dibiarkan", () => {
    const s = siapkan();
    const sha = bundle(s.akar, join(s.masuk, "review.bundle"));
    const akarSlot = join(s.spool, "akar", "rev");
    const LAIN = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    chmodSync(buatDir(akarSlot, `.klon-${ID}-yatim`), 0o700);
    chmodSync(buatDir(akarSlot, `.klon-${LAIN}-yatim`), 0o700);
    H.pra(s.c, "rev", ID);
    expect(git(join(akarSlot, ID, "kerja"), "rev-parse", "HEAD")).toBe(sha);
    expect(readdirSync(akarSlot).filter((x) => x.startsWith(".klon-"))).toEqual([
      `.klon-${LAIN}-yatim`,
    ]);
    // Sisa milik id ini yang muncul lagi (crash di tengah clone giliran lain) dibuang saat pohon dihapus.
    chmodSync(buatDir(akarSlot, `.klon-${ID}-yatim2`), 0o700);
    writeFileSync(join(s.masuk, "akhir"), "", { mode: 0o600 });
    H.pasca(s.c, "rev", ID, { SERVICE_RESULT: "success" });
    expect(existsSync(join(akarSlot, ID))).toBe(false);
    expect(readdirSync(akarSlot).filter((x) => x.startsWith(".klon-"))).toEqual([
      `.klon-${LAIN}-yatim`,
    ]);
  });

  it("W1: git gagal sesudah init (bundle berprasyarat) → tak ada .git/.klon-* sisa; diulang tetap KLON_GAGAL; bundle diperbaiki → clone", () => {
    const s = siapkan();
    const r = buatDir(s.akar, "repo-pra");
    git(r, "init", "-q", "-b", "main");
    writeFileSync(join(r, "a"), "1");
    git(r, "add", "-A");
    git(r, "commit", "-qm", "b1");
    const b1 = git(r, "rev-parse", "HEAD");
    writeFileSync(join(r, "a"), "2");
    git(r, "commit", "-qam", "b2");
    git(r, "update-ref", "refs/seneschal-review/T-1", "HEAD");
    const f = join(s.masuk, "review.bundle");
    git(r, "bundle", "create", "-q", f, `${b1}..refs/seneschal-review/T-1`); // list-heads lolos, fetch gagal
    chmodSync(f, 0o600);
    const sumber = join(s.spool, "akar", "rev", ID);
    for (let i = 0; i < 2; i++) {
      expect(kodeGalat(() => H.pra(s.c, "rev", ID))).toBe("KLON_GAGAL");
      expect(existsSync(join(sumber, "kerja", ".git"))).toBe(false);
      expect(readdirSync(sumber).filter((n) => n.startsWith(".klon-"))).toEqual([]);
      // Z15 #116: staging di akar/<slot> juga dibuang saat git gagal.
      expect(
        readdirSync(join(s.spool, "akar", "rev")).filter((n) => n.startsWith(".klon-")),
      ).toEqual([]);
      expect(existsSync(join(sumber, "klon.selesai"))).toBe(false);
    }
    rmSync(f);
    const sha = bundle(s.akar, f);
    H.pra(s.c, "rev", ID);
    expect(git(join(sumber, "kerja"), "rev-parse", "HEAD")).toBe(sha);
    expect(existsSync(join(sumber, "klon.selesai"))).toBe(true);
  });

  it("W1: sisa clone gagal di kerja/ (tanpa penanda) dibuang sebelum clone ulang; penanda symlink → KLON_GAGAL", () => {
    const s = siapkan();
    const sha = bundle(s.akar, join(s.masuk, "review.bundle"));
    const sumber = join(s.spool, "akar", "rev", ID);
    // Sisa percobaan lama: kerja/.git setengah jadi + .klon-* yatim (pra terbunuh), tanpa penanda.
    chmodSync(buatDir(sumber, "kerja", ".git"), 0o700);
    chmodSync(buatDir(sumber, ".klon-yatim"), 0o700);
    chmodSync(sumber, 0o700);
    H.pra(s.c, "rev", ID);
    expect(git(join(sumber, "kerja"), "rev-parse", "HEAD")).toBe(sha);
    expect(readdirSync(sumber).filter((n) => n.startsWith(".klon-"))).toEqual([]);
    const t = siapkan();
    bundle(t.akar, join(t.masuk, "review.bundle"));
    const sumberT = join(t.spool, "akar", "rev", ID);
    mkdirSync(sumberT);
    chmodSync(sumberT, 0o700);
    symlinkSync("/etc/passwd", join(sumberT, "klon.selesai"));
    expect(kodeGalat(() => H.pra(t.c, "rev", ID))).toBe("KLON_GAGAL");
  });

  it("S2: satu anggaran waktu untuk semua perintah git clone (< TimeoutStartSec unit luar)", () => {
    expect(H.BATAS_KLON_MS).toBe(240_000);
    const kode = readFileSync(join(DIR_LIB, "sesi-helper.mjs"), "utf8");
    expect(kode).toContain("timeout: sisa,");
    expect(kode).not.toMatch(
      /timeout: 120_000,\n\s+maxBuffer: 1024 \* 1024,\n\s+encoding: "utf8",\n\s+\}\);\n\s+if \(r.status !== 0\) throw new GalatSesi\("KLON_GAGAL"/,
    );
  });

  it("anggaran BATAS_KLON_MS juga mencakup penghapusan sisa clone lama; habis → KLON_GAGAL tanpa git", () => {
    const s = siapkan();
    bundle(s.akar, join(s.masuk, "review.bundle"));
    const sumber = join(s.spool, "akar", "rev", ID);
    // kerja/ giliran rev sebelumnya tanpa bundle (kosong/berisi, tanpa penanda) + sisa .klon-*.
    chmodSync(buatDir(sumber, "kerja"), 0o750);
    writeFileSync(join(sumber, "kerja", "tulisan-sesi"), "x");
    chmodSync(buatDir(sumber, ".klon-yatim"), 0o700);
    chmodSync(sumber, 0o700);
    const batas: (number | undefined)[] = [];
    let tenggatKlon = 0;
    const awal = Date.now();
    H.pra(
      {
        ...s.c,
        hapus: (fd, nama, ms) => {
          batas.push(ms);
          s.c.hapus(fd, nama, ms);
        },
        klon: (_k, _b, _a, tenggat) => {
          tenggatKlon = tenggat;
        },
      },
      "rev",
      ID,
    );
    expect(batas).toHaveLength(2); // .klon-yatim + kerja/ lama (sebagai .klon-lama-*)
    for (const ms of batas) {
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThanOrEqual(H.BATAS_KLON_MS);
    }
    expect(tenggatKlon).toBeGreaterThanOrEqual(awal + H.BATAS_KLON_MS);
    expect(tenggatKlon).toBeLessThanOrEqual(Date.now() + H.BATAS_KLON_MS);
    expect(existsSync(join(sumber, "kerja", "tulisan-sesi"))).toBe(false);

    // Penghapusan menghabiskan anggaran → KLON_GAGAL, git (klon) tak dipanggil, penanda tak ditulis.
    const t = siapkan();
    bundle(t.akar, join(t.masuk, "review.bundle"));
    const sumberT = join(t.spool, "akar", "rev", ID);
    chmodSync(buatDir(sumberT, ".klon-yatim"), 0o700);
    chmodSync(sumberT, 0o700);
    let dipanggil = false;
    const asli = Date.now;
    const jam = vi.spyOn(Date, "now");
    try {
      expect(
        kodeGalat(() =>
          H.pra(
            {
              ...t.c,
              hapus: (fd, nama, ms) => {
                t.c.hapus(fd, nama, ms);
                const lompat = asli() + H.BATAS_KLON_MS + 1;
                jam.mockImplementation(() => lompat);
              },
              klon: () => {
                dipanggil = true;
              },
            },
            "rev",
            ID,
          ),
        ),
      ).toBe("KLON_GAGAL");
    } finally {
      jam.mockRestore();
    }
    expect(dipanggil).toBe(false);
    expect(existsSync(join(sumberT, "klon.selesai"))).toBe(false);
  });

  it("rm sisa clone yang terputus batas anggarannya → HAPUS_GAGAL diteruskan, git tak dipanggil", () => {
    const s = siapkan();
    bundle(s.akar, join(s.masuk, "review.bundle"));
    const sumber = join(s.spool, "akar", "rev", ID);
    chmodSync(buatDir(sumber, ".klon-yatim"), 0o700);
    chmodSync(sumber, 0o700);
    let dipanggil = false;
    expect(
      kodeGalat(() =>
        H.pra(
          {
            ...s.c,
            hapus: () => {
              throw Object.assign(new Error("rm: ETIMEDOUT"), { kode: "HAPUS_GAGAL" });
            },
            klon: () => {
              dipanggil = true;
            },
          },
          "rev",
          ID,
        ),
      ),
    ).toBe("HAPUS_GAGAL");
    expect(dipanggil).toBe(false);
    expect(existsSync(join(sumber, "klon.selesai"))).toBe(false);
  });

  it("gc.auto=0: git clone tak menjalankan gc otomatis", () => {
    expect(readFileSync(join(DIR_LIB, "sesi-helper.mjs"), "utf8")).toContain('"gc.auto=0",');
    // Review #116: tanpa maintenance otomatis terlepas setelah fetch.
    expect(readFileSync(join(DIR_LIB, "sesi-helper.mjs"), "utf8")).toContain(
      '"maintenance.auto=false",',
    );
  });

  it("plan: clone dari siap/basis.bundle; pekerja (p1) TIDAK di-clone pra", () => {
    const s = siapkan();
    const sha = bundle(s.akar, join(s.masuk, "basis.bundle"), "refs/heads/main");
    H.pra(s.c, "plan", ID);
    expect(git(join(s.spool, "akar", "plan", ID, "kerja"), "rev-parse", "HEAD")).toBe(sha);
    const t = siapkan();
    bundle(t.akar, join(t.masuk, "basis.bundle"), "refs/heads/main");
    H.pra(t.c, "p1", ID);
    expect(readdirSync(join(t.sumber, "kerja"))).toEqual([]);
    expect(mode(join(t.sumber, "kerja"))).toBe(0o700);
  });

  it("bundle rev dengan lebih dari satu ref / bukan bundle → KLON_GAGAL (unit tak start)", () => {
    const s = siapkan();
    bundle(s.akar, join(s.masuk, "review.bundle"), "refs/seneschal-review/T-1", "refs/heads/lain");
    expect(kodeGalat(() => H.pra(s.c, "rev", ID))).toBe("KLON_GAGAL");
    const t = siapkan();
    writeFileSync(join(t.masuk, "review.bundle"), "bukan bundle", { mode: 0o600 });
    expect(kodeGalat(() => H.pra(t.c, "rev", ID))).toBe("KLON_GAGAL");
  });
});

const LD = await muat<{ validasiDeps(t: string): { kanonis: string; kunci: string } }>(
  "sesi-lib.mjs",
);

describe("helper: dependensi offline pekerja (cache node_modules per kunci manifest main)", () => {
  const MANIFEST = {
    versi: 1,
    berkas: {
      "package.json": '{"name":"r","private":true}\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/a/package.json": '{"name":"a"}\n',
    },
  };
  const teks = (m: unknown = MANIFEST) => JSON.stringify(m);

  /**
   * Build palsu yang memakai skrip TULIS dan TAR asli (tanpa pnpm/jaringan): manifest ditulis, lalu `isi`
   * menanam node_modules tiruan, lalu tar dialirkan ke fd berkas milik "root" (proses tes).
   */
  function bangunPalsu(isi: (d: string) => void, log: string[]) {
    return (kanonis: string, fdTar: number, kunci: string) => {
      log.push(kunci);
      const d = buatDir(tmp.akar, `bangun${n++}`);
      execFileSync("python3", ["-I", "-c", H.SKRIP_TULIS_DEPS], { cwd: d, input: kanonis });
      isi(d);
      const r = spawnSync("python3", ["-I", "-c", H.SKRIP_TAR_DEPS], {
        cwd: d,
        stdio: ["ignore", fdTar, "pipe"],
      });
      if (r.status !== 0) throw new Error(String(r.stderr));
    };
  }
  const nmSah = (d: string) => {
    const pnpm = buatDir(d, "node_modules", ".pnpm", "x@1.0.0", "node_modules", "x");
    writeFileSync(join(pnpm, "index.js"), "module.exports = 1;\n", { mode: 0o600 });
    buatDir(d, "node_modules", ".bin");
    writeFileSync(join(d, "node_modules", ".bin", "x"), "#!/bin/sh\n", { mode: 0o700 });
    symlinkSync(".pnpm/x@1.0.0/node_modules/x", join(d, "node_modules", "x"));
    buatDir(d, "packages", "a", "node_modules");
    symlinkSync(
      "../../../node_modules/.pnpm/x@1.0.0/node_modules/x",
      join(d, "packages", "a", "node_modules", "x"),
    );
  };

  function siapkanDeps(isi = nmSah) {
    const s = siapkan();
    const cache = buatDir(s.akar, "cache");
    chmodSync(cache, 0o755);
    const dibangun: string[] = [];
    const catatan: string[] = [];
    s.c.cacheDeps = cache;
    s.c.bangunDeps = bangunPalsu(isi, dibangun);
    s.c.ekstrakDeps = H.konteksProduksi().ekstrakDeps;
    s.c.catat = (b) => catatan.push(b);
    writeFileSync(join(s.masuk, "deps.json"), teks(), { mode: 0o600 });
    return { ...s, cache, dibangun, catatan, kunci: LD.validasiDeps(teks()).kunci };
  }

  it("pekerja: build sekali → entri root read-only + symlink root akar/<slot>/<id>/deps; giliran 2 memakai ulang", () => {
    const s = siapkanDeps();
    H.pra(s.c, "p1", ID);
    const tautan = join(s.sumber, "deps");
    expect(readlinkSync(tautan)).toBe(`${s.cache}/${s.kunci}/isi`);
    expect(existsSync(join(s.cache, s.kunci, ".lengkap"))).toBe(true);
    expect(readdirSync(join(s.cache, s.kunci)).sort()).toEqual([".lengkap", "isi"]);
    const e = join(s.cache, s.kunci, "isi");
    expect(mode(e)).toBe(0o755);
    expect(mode(join(s.cache, s.kunci))).toBe(0o755);
    // Mode dinormalkan (0600 → 0644, 0700 → 0755); symlink relatif pnpm tetap symlink dan terselesaikan.
    expect(mode(join(e, "node_modules/.pnpm/x@1.0.0/node_modules/x/index.js"))).toBe(0o644);
    expect(mode(join(e, "node_modules/.bin/x"))).toBe(0o755);
    expect(readFileSync(join(e, "packages/a/node_modules/x/index.js"), "utf8")).toContain("1");
    expect(lstatSync(join(e, "node_modules/x")).isSymbolicLink()).toBe(true);
    // Tanpa sisa tar/staging; manifest tidak ikut ke entri (hanya node_modules).
    expect(readdirSync(s.cache)).toEqual([s.kunci]);
    // Muatan yang di-bind ke sesi hanya node_modules (penanda di luar `isi/`, tak ikut tersalin ke clone).
    expect(readdirSync(e).sort()).toEqual(["node_modules", "packages"]);
    expect(s.catatan).toEqual([]);
    H.pra(s.c, "p1", ID);
    expect(s.dibangun).toEqual([s.kunci]);
    expect(readlinkSync(tautan)).toBe(`${s.cache}/${s.kunci}/isi`);
  });

  it("rev/plan tak pernah mendapat deps; tautan lama dihapus bila deps.json hilang", () => {
    const r = siapkanDeps();
    H.pra(r.c, "rev", ID);
    expect(existsSync(join(r.spool, "akar", "rev", ID, "deps"))).toBe(false);
    expect(r.dibangun).toEqual([]);
    const s = siapkanDeps();
    H.pra(s.c, "p1", ID);
    rmSync(join(s.masuk, "deps.json"));
    H.pra(s.c, "p1", ID);
    expect(existsSync(join(s.sumber, "deps"))).toBe(false);
    expect(lstatSync(join(s.sumber, "deps"), { throwIfNoEntry: false })).toBeUndefined();
  });

  it("deps.json tak sah / build gagal → pra TETAP sukses tanpa deps, satu baris {deps:KODE}, tanpa sisa", () => {
    const a = siapkanDeps();
    writeFileSync(
      join(a.masuk, "deps.json"),
      teks({ versi: 1, berkas: { ...MANIFEST.berkas, "../package.json": "{}" } }),
    );
    H.pra(a.c, "p1", ID);
    expect(existsSync(join(a.sumber, "deps"))).toBe(false);
    expect(JSON.parse(a.catatan[0] as string).deps).toBe("DEPS_TIDAK_VALID");
    const b = siapkanDeps();
    b.c.bangunDeps = () => {
      throw Object.assign(new Error("x"), { kode: "DEPS_BANGUN_GAGAL" });
    };
    H.pra(b.c, "p1", ID);
    expect(existsSync(join(b.sumber, "deps"))).toBe(false);
    expect(readdirSync(b.cache)).toEqual([]);
    expect(b.catatan).toHaveLength(1);
  });

  it.each([
    ["symlink absolut", (d: string) => symlinkSync("/etc", join(buatDir(d, "node_modules"), "e"))],
    [
      "symlink keluar tujuan",
      (d: string) => symlinkSync("../../../..", join(buatDir(d, "node_modules"), "e")),
    ],
  ])("tar jahat (%s) → ditolak ekstraksi, tanpa entri dan tanpa sisa", (_n, isi) => {
    const s = siapkanDeps(isi);
    H.pra(s.c, "p1", ID);
    expect(existsSync(join(s.sumber, "deps"))).toBe(false);
    expect(readdirSync(s.cache)).toEqual([]);
    expect(JSON.parse(s.catatan[0] as string).deps).toBe("DEPS_TIDAK_VALID");
  });

  it("skrip tar build tak mengikuti node_modules paket yang berupa symlink", () => {
    const s = siapkanDeps((d) => {
      nmSah(d);
      rmSync(join(d, "packages", "a", "node_modules"), { recursive: true });
      symlinkSync("/etc", join(d, "packages", "a", "node_modules"));
    });
    H.pra(s.c, "p1", ID);
    expect(readdirSync(join(s.cache, s.kunci, "isi")).sort()).toEqual(["node_modules"]);
  });

  it("skrip ekstraksi menolak jalur ../, berkas di luar node_modules, hardlink, dan melebihi batas", () => {
    const kasus: [string, string][] = [
      ["dotdot", 'i=tarfile.TarInfo("node_modules/../x"); t.addfile(i, io.BytesIO())'],
      ["luar", 'i=tarfile.TarInfo("etc/passwd"); t.addfile(i, io.BytesIO())'],
      ["awalan titik", 'i=tarfile.TarInfo(".git/node_modules/x"); t.addfile(i, io.BytesIO())'],
      [
        "hardlink",
        'i=tarfile.TarInfo("node_modules/h"); i.type=tarfile.LNKTYPE; i.linkname="node_modules/a"; t.addfile(i)',
      ],
      ["fifo", 'i=tarfile.TarInfo("node_modules/f"); i.type=tarfile.FIFOTYPE; t.addfile(i)'],
      [
        "batas byte",
        'b=b"x"*2048; i=tarfile.TarInfo("node_modules/b"); i.size=len(b); t.addfile(i, io.BytesIO(b))',
      ],
    ];
    for (const [nama, py] of kasus) {
      const d = buatDir(tmp.akar, `eks${n++}`);
      execFileSync("python3", [
        "-I",
        "-c",
        `import io, sys, tarfile\nt=tarfile.open(sys.argv[1], "w")\n${py}\nt.close()`,
        join(d, "x.tar"),
      ]);
      const fd = openSync(d, constants.O_RDONLY | constants.O_DIRECTORY);
      try {
        const r = spawnSync(
          "python3",
          ["-I", "-S", "-c", H.SKRIP_EKSTRAK_DEPS, "x.tar", "t", "1024", "100"],
          { stdio: ["ignore", "ignore", "pipe", fd] },
        );
        expect(r.status, nama).not.toBe(0);
      } finally {
        closeSync(fd);
      }
      expect(existsSync(join(d, "etc")), nama).toBe(false);
    }
  });

  it("retensi: maks 3 entri terbaru + entri yang dirujuk sesi lain dipertahankan; sisa .tmp tua dibuang", () => {
    const s = siapkanDeps();
    const lama = Date.now() / 1000 - 3600 * 24 * 30;
    const kunci = ["a", "b", "c", "d", "e"].map((x) => x.repeat(64));
    kunci.forEach((k, i) => {
      const e = buatDir(s.cache, k, "isi", "node_modules");
      writeFileSync(join(s.cache, k, ".lengkap"), "");
      chmodSync(join(s.cache, k), 0o755);
      chmodSync(e, 0o755);
      // "a" tua (30 hari) tetapi dirujuk; sisanya baru (dalam jam terakhir), urut b < c < d < e.
      const t = i === 0 ? lama : Date.now() / 1000 - 3600 + i * 60;
      execFileSync("touch", ["-d", `@${t}`, join(s.cache, k)]);
    });
    // Sesi lain (slot p2) masih merujuk entri tertua "a".
    const lain = buatDir(s.spool, "akar", "p2", "lain");
    symlinkSync(`${s.cache}/${kunci[0]}/isi`, join(lain, "deps"));
    const sisa = buatDir(s.cache, ".tmp-sisa");
    execFileSync("touch", ["-d", `@${lama}`, sisa]);
    H.pra(s.c, "p1", ID);
    const ada = readdirSync(s.cache).sort();
    // Dipakai (baru) + 2 terbaru berikutnya ("e", "d") + yang dirujuk ("a", walau > 14 hari); "b", "c" dibuang.
    expect(ada, JSON.stringify(s.catatan)).toEqual([kunci[0], kunci[3], kunci[4], s.kunci].sort());
    expect(s.catatan).toEqual([]);
  });

  it("entri cacat (tanpa penanda .lengkap) dibuang lalu dibangun ulang", () => {
    const s = siapkanDeps();
    buatDir(s.cache, s.kunci, "isi", "node_modules");
    chmodSync(join(s.cache, s.kunci), 0o755);
    H.pra(s.c, "p1", ID);
    expect(s.dibangun).toEqual([s.kunci]);
    expect(existsSync(join(s.cache, s.kunci, ".lengkap"))).toBe(true);
  });

  it("`deps` di akar/<slot>/<id> yang bukan symlink (tanaman) → pra gagal DIR_TIDAK_VALID", () => {
    const s = siapkanDeps();
    H.pra(s.c, "p1", ID);
    rmSync(join(s.sumber, "deps"));
    mkdirSync(join(s.sumber, "deps"));
    expect(kodeGalat(() => H.pra(s.c, "p1", ID))).toBe("DIR_TIDAK_VALID");
  });

  it("unit build: DynamicUser, --ignore-scripts, --frozen-lockfile, jaringan privat/link-local ditutup, tanpa jalur bersama", () => {
    const a = H.argvBangunDeps("seneschal-deps-x", 150_000);
    const p = a.flatMap((x, i) => (a[i - 1] === "-p" ? [x] : []));
    for (const x of [
      "DynamicUser=yes",
      "PrivateTmp=yes",
      "ProtectSystem=strict",
      "ProtectHome=tmpfs",
      "NoNewPrivileges=yes",
      "PrivateDevices=yes",
      "RuntimeMaxSec=150",
    ])
      expect(p).toContain(x);
    expect(p.find((x) => x.startsWith("IPAddressDeny="))).toContain("169.254.0.0/16");
    expect(p.find((x) => x.startsWith("IPAddressDeny="))).toContain("10.0.0.0/8");
    // Review #128 W1 (selaras #125): loopback tertutup kecuali stub DNS, -p tersendiri; S3: batas ukuran tar.
    expect(p).toContain("IPAddressDeny=localhost");
    expect(p.filter((x) => x.startsWith("IPAddressAllow="))).toEqual([
      "IPAddressAllow=127.0.0.53/32",
    ]);
    expect(p).toContain("LimitFSIZE=1536M");
    // Review #128 r1–r2: isolasi berkas/proses unit build = kotak (berkas host yang disembunyikan dari kotak
    // tak boleh tersalin ke cache yang di-bind ke kotak).
    const conf = readFileSync(
      join(
        import.meta.dirname,
        "../../../deploy/systemd/seneschal-kotak-.service.d/10-sandbox.conf",
      ),
      "utf8",
    );
    const kotak = [...conf.matchAll(/^InaccessiblePaths=(.*)$/gm)].map((m) => m[1]);
    expect(kotak.length).toBeGreaterThan(0);
    expect(p.filter((x) => x.startsWith("InaccessiblePaths=")).map((x) => x.slice(18))).toEqual(
      kotak,
    );
    const barisKotak = new Set(conf.split("\n"));
    for (const x of p.filter((y) =>
      /^(Protect|Private|Temporary|Restrict|Keyring|Lock|SystemCall|Capability)/.test(y),
    ))
      if (
        ![
          "PrivateTmp=yes",
          "PrivateDevices=yes",
          "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6",
        ].includes(x)
      )
        expect(barisKotak.has(x), x).toBe(true);
    for (const x of [
      "TemporaryFileSystem=/run:ro",
      "ProtectProc=invisible",
      "PrivatePIDs=yes",
      "PrivateIPC=yes",
      "ProtectControlGroups=strict",
      "TemporaryFileSystem=/var:ro",
      "ProtectHome=tmpfs",
    ])
      expect(p).toContain(x);
    // /run tmpfs: hanya stub resolver (resolv.conf → ../run/systemd/resolve/stub-resolv.conf).
    expect(p.filter((x) => x.startsWith("BindReadOnlyPaths="))).toEqual([
      "BindReadOnlyPaths=/usr/local/lib/seneschal/resolv-bangun.conf:/run/systemd/resolve/stub-resolv.conf",
    ]);
    // Review #128 r3 S3: arah sebaliknya — pengerasan berkas/proses kotak wajib ada di build (kecuali yang khas
    // sesi: jaringan privat, PrivateUsers, tmpfs /home/sesi & /tmp; build memakai PrivateTmp + IPAddressDeny).
    const KHAS_KOTAK = new Set(["PrivateNetwork=yes", "PrivateUsers=identity", "PrivateTmp=no"]);
    for (const x of conf.split("\n")) {
      if (
        !/^(Protect[A-Za-z]*|Private[A-Za-z]*|TemporaryFileSystem|Restrict(?!AddressFamilies)[A-Za-z]*|KeyringMode|LockPersonality|SystemCall[A-Za-z]*|CapabilityBoundingSet)=/.test(
          x,
        )
      )
        continue;
      if (KHAS_KOTAK.has(x) || /^TemporaryFileSystem=\/(home\/sesi|tmp):/.test(x)) continue;
      expect(p, x).toContain(x);
    }
    expect(a).toContain("--expand-environment=no");
    expect(
      p.some((x) => /^(BindPaths|ReadWritePaths|StateDirectory|CacheDirectory)=/.test(x)),
    ).toBe(false);
    const sh = a[a.indexOf("-c") + 1] as string;
    expect(sh).toContain("corepack pnpm install --frozen-lockfile --ignore-scripts");
    expect(sh).not.toMatch(/\btar\b -/); // python tarfile, bukan GNU tar (openat2 + RestrictSUIDSGID)
  });
});
