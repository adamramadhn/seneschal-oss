import { chmodSync, existsSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bacaKredensial,
  envGhDaemon,
  jalankanDaemonCli,
  KELUAR_GALAT_GLOBAL,
  kunciInstansDaemon,
  mulaiDaemon,
  NAMA_DB_STATUS,
  NAMA_KREDENSIAL,
  type OpsiDaemon,
  periksaEnvDaemon,
  type Rakitan,
  type StatusDaemon,
  uraiKonfigDaemon,
} from "../src/index.js";
import { dirSementara } from "./penjadwal-bantu.js";

// biome-ignore lint/suspicious/noExplicitAny: palsu
type Apa = any;

/** Direktori credential berisi tiga token sah (tes: awalan "/" menggantikan `/run/credentials/`). */
function dirKredensial(isi: Partial<Record<string, string>> = {}) {
  const d = dirSementara();
  for (const n of NAMA_KREDENSIAL)
    writeFileSync(join(d, n), `${isi[n] ?? `token-${n}-0123456789`}\n`, { mode: 0o600 });
  return d;
}
const baca = (d: string | undefined, n: string) =>
  bacaKredensial({ CREDENTIALS_DIRECTORY: d }, n as never, "/");
const kode = (kode: string) => expect.objectContaining({ kode });

const ENV_SAH = {
  SENESCHAL_REPO: "adamramadhn/seneschal-oss",
  SENESCHAL_PROJECT: "PRJ-1",
};

describe("titik masuk daemon: credential dan konfigurasi", () => {
  it("bacaKredensial: hanya $CREDENTIALS_DIRECTORY/<nama> di bawah awalan systemd, satu baris token", () => {
    const d = dirKredensial();
    expect(baca(d, "github-token")).toBe("token-github-token-0123456789");
    // Awalan bawaan `/run/credentials/`: direktori lain (mis. /tmp) ditolak.
    expect(() => bacaKredensial({ CREDENTIALS_DIRECTORY: d }, "github-token")).toThrow(
      kode("KREDENSIAL_TIDAK_VALID"),
    );
    expect(() => baca(undefined, "github-token")).toThrow(kode("KREDENSIAL_TIDAK_VALID"));
    expect(() => baca("relatif", "github-token")).toThrow(kode("KREDENSIAL_TIDAK_VALID"));
  });

  it("bacaKredensial: bentuk token salah (multi-baris, spasi, pendek, besar, kosong, symlink) ditolak; isi tak bocor", () => {
    const d = dirKredensial();
    for (const isi of [
      "RAHASIA-JANGAN-BOCOR\nbaris-kedua",
      "ada spasi di token",
      "pendek",
      "x".repeat(5000),
    ]) {
      writeFileSync(join(d, "cairn-agent-token"), isi);
      expect(() => baca(d, "cairn-agent-token")).toThrow(kode("KREDENSIAL_TIDAK_VALID"));
      expect(() => baca(d, "cairn-agent-token")).not.toThrow(/RAHASIA|spasi|pendek|xxxx/);
    }
    writeFileSync(join(d, "github-token"), "");
    expect(() => baca(d, "github-token")).toThrow(kode("KREDENSIAL_TIDAK_VALID"));
    symlinkSync(join(d, "cairn-system-token"), join(d, "tautan"));
    expect(() => baca(d, "tautan")).toThrow(kode("KREDENSIAL_TIDAK_VALID"));
  });

  it("bacaKredensial: pemilik ∉ {0, uid daemon} atau izin 'lain' (mode & 0o007) → ditolak", () => {
    const d = dirKredensial();
    chmodSync(join(d, "github-token"), 0o604);
    expect(() => baca(d, "github-token")).toThrow(kode("KREDENSIAL_TIDAK_VALID"));
    chmodSync(join(d, "github-token"), 0o640); // grup boleh (systemd: root:<grup unit>)
    expect(baca(d, "github-token")).toBe("token-github-token-0123456789");
    const lain = (process.getuid?.() ?? 0) + 1;
    expect(() => bacaKredensial({ CREDENTIALS_DIRECTORY: d }, "github-token", "/", lain)).toThrow(
      kode("KREDENSIAL_TIDAK_VALID"),
    );
  });

  it("env daemon: rahasia/penagihan → RAHASIA_DI_ENV, termasuk SEMUA ANTHROPIC_* dan CLAUDE_CODE_*", () => {
    expect(() => periksaEnvDaemon(ENV_SAH)).not.toThrow();
    for (const k of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_APA_SAJA",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CODE_BARU",
    ])
      expect(() => periksaEnvDaemon({ ...ENV_SAH, [k]: "" })).toThrow(kode("RAHASIA_DI_ENV"));
  });

  it("uraiKonfigDaemon: --status-dir absolut + env drop-in tervalidasi; Cairn hanya 127.0.0.1", () => {
    expect(uraiKonfigDaemon(["--status-dir", "/var/lib/seneschal"], ENV_SAH)).toEqual({
      statusDir: "/var/lib/seneschal",
      repo: "adamramadhn/seneschal-oss",
      project: "PRJ-1",
      cairnUrl: "http://127.0.0.1:7420",
      intervalMs: 30_000,
      batasHentiMs: 540_000,
    });
    for (const [argv, env] of [
      [["--status-dir", "relatif"], ENV_SAH],
      [["--status-dir"], ENV_SAH],
      [["--status-dir", "/a", "--lain"], ENV_SAH],
      [["--status-dir", "/a"], { ...ENV_SAH, SENESCHAL_REPO: "o/lain" }],
      [["--status-dir", "/a"], { ...ENV_SAH, SENESCHAL_PROJECT: "x" }],
      [["--status-dir", "/a"], { ...ENV_SAH, SENESCHAL_CAIRN_URL: "http://cairn.example:7420" }],
      [["--status-dir", "/a"], { ...ENV_SAH, SENESCHAL_CAIRN_URL: "http://localhost:7420" }],
      [["--status-dir", "/a"], { ...ENV_SAH, SENESCHAL_INTERVAL_DETIK: "1" }],
      [["--status-dir", "/a"], { ...ENV_SAH, SENESCHAL_HENTI_DETIK: "600" }],
    ] as const)
      expect(() => uraiKonfigDaemon(argv, env)).toThrow(kode("KONFIG_DAEMON_TIDAK_VALID"));
  });

  it("envGhDaemon: token dari credential + GH_CONFIG_DIR/XDG_* di bawah direktori status", () => {
    expect(envGhDaemon("/var/lib/seneschal", "tok")).toEqual({
      GH_TOKEN: "tok",
      GH_CONFIG_DIR: "/var/lib/seneschal/gh",
      XDG_CONFIG_HOME: "/var/lib/seneschal/xdg/config",
      XDG_CACHE_HOME: "/var/lib/seneschal/xdg/cache",
    });
  });
});

/** Penjadwal manual: callback tertunda dijalankan tes; tiap penjadwalan dicatat ke `urutan`. */
function jadwalManual(urutan: string[]) {
  const antre: { f: () => void; ms: number; batal: boolean }[] = [];
  const j = {
    antre,
    lempar: false,
    jadwal(f: () => void, ms: number) {
      if (j.lempar) throw Object.assign(new Error("x"), { kode: "TIMER_RUSAK" });
      urutan.push(`jadwal:${ms}`);
      const x = { f, ms, batal: false };
      antre.push(x);
      return {
        batal: () => {
          x.batal = true;
        },
      };
    },
    /** Jalankan callback aktif dengan `ms` ≤ batas (yang lain tetap antre). */
    jalankan(batas = Number.POSITIVE_INFINITY) {
      for (const x of antre.splice(0)) {
        if (x.batal) continue;
        if (x.ms <= batas) x.f();
        else antre.push(x);
      }
    },
  };
  return j;
}
const tunggu = () => new Promise((r) => setTimeout(r, 0));

function dasar(o: Partial<OpsiDaemon> = {}) {
  const urutan: string[] = [];
  const status = {
    dibuatBaru: true,
    tutup: () => void urutan.push("tutup"),
  } as unknown as StatusDaemon;
  let langkahLepas: (() => void) | undefined;
  const siklus = {
    jumlah: 0,
    berjalanSerentak: 0,
    maks: 0,
    tahan: false,
    async langkah() {
      siklus.jumlah++;
      siklus.berjalanSerentak++;
      siklus.maks = Math.max(siklus.maks, siklus.berjalanSerentak);
      urutan.push("langkah");
      if (siklus.tahan)
        await new Promise<void>((r) => {
          langkahLepas = r;
        });
      siklus.berjalanSerentak--;
    },
  };
  const j = jadwalManual(urutan);
  const alarm: Apa[] = [];
  const opsi: OpsiDaemon = {
    dir: "/status",
    repo: ["adamramadhn/seneschal-oss"],
    alarm: {
      kirim: async (a) => {
        urutan.push(`alarm:${a.kode}`);
        alarm.push(a);
      },
    },
    intervalMs: 30_000,
    batasHentiMs: 1000,
    kunci: () => {
      urutan.push("kunci");
      return { lepas: () => void urutan.push("lepas") };
    },
    bukaStatus: async () => {
      urutan.push("buka");
      return status;
    },
    rakit: async (): Promise<Rakitan> => {
      urutan.push("rakit");
      return {
        siklus,
        rekonsiliasi: [{ repo: "adamramadhn/seneschal-oss" } as Apa],
        mulaiServer: async () => {
          urutan.push("server");
          return async () => void urutan.push("server_henti");
        },
      };
    },
    rekonsiliasiSekali: async () => {
      urutan.push("rekonsiliasi");
      return [];
    },
    // Latar: menunggu lewat `tidur` yang disuntik daemon (batal saat henti).
    rekonsiliasiLatar: async (k) => {
      urutan.push("latar_mulai");
      try {
        for (;;) await (k.tidur as (ms: number) => Promise<void>)(30_000);
      } catch {
        urutan.push("latar_batal");
      }
      return { hasil: [], tuntas: false };
    },
    jadwal: (f, ms) => j.jadwal(f, ms),
    ...o,
  };
  return { urutan, siklus, j, alarm, opsi, status, lepasLangkah: () => langkahLepas?.() };
}

describe("mulaiDaemon: urutan start #98, timer satu langkah, henti", () => {
  it("urutan PERSIS: kunci → buka → alarm status baru → rakit → rekonsiliasi (await) → server → jadwal timer → latar", async () => {
    const d = dasar();
    const h = await mulaiDaemon(d.opsi);
    expect(d.urutan).toEqual([
      "kunci",
      "buka",
      "alarm:STATUS_DIBUAT_BARU",
      "rakit",
      "rekonsiliasi",
      "server",
      "jadwal:0",
      "latar_mulai",
      "jadwal:30000", // tidur latar
    ]);
    expect(d.siklus.jumlah).toBe(0);
    d.j.jalankan(0);
    await tunggu();
    expect(d.siklus.jumlah).toBe(1);
    expect(await h.henti()).toEqual({ bersih: true });
    expect(d.urutan).toContain("latar_batal");
    expect(d.urutan.slice(-3)).toEqual(["server_henti", "tutup", "lepas"]);
  });

  it("satu langkah() pada satu waktu: langkah lambat → tak ada jadwal baru sampai selesai", async () => {
    const d = dasar();
    d.siklus.tahan = true;
    const h = await mulaiDaemon(d.opsi);
    d.j.jalankan(0);
    await tunggu();
    for (let i = 0; i < 5; i++) d.j.jalankan(29_999);
    await tunggu();
    expect(d.siklus.jumlah).toBe(1);
    d.siklus.tahan = false;
    d.lepasLangkah();
    await tunggu();
    d.j.jalankan(30_000);
    await tunggu();
    expect(d.siklus.jumlah).toBe(2);
    expect(d.siklus.maks).toBe(1);
    await h.henti();
  });

  it("henti bersih: timer berhenti, langkah berjalan ditunggu, latar di-abort, idempoten", async () => {
    const d = dasar();
    d.siklus.tahan = true;
    const h = await mulaiDaemon(d.opsi);
    d.j.jalankan(0);
    await tunggu();
    const p = h.henti();
    expect(h.henti()).toBe(p);
    await tunggu();
    expect(d.urutan).not.toContain("tutup");
    d.lepasLangkah();
    expect(await p).toEqual({ bersih: true });
    expect(d.urutan.slice(-3)).toEqual(["server_henti", "tutup", "lepas"]);
    d.j.jalankan();
    await tunggu();
    expect(d.siklus.jumlah).toBe(1);
  });

  it("W1: anggaran henti habis → bersih:false, status TAK ditutup dan kunci TAK dilepas (kernel saat proses keluar)", async () => {
    const d = dasar();
    d.siklus.tahan = true;
    const catat: Apa[] = [];
    const h = await mulaiDaemon({ ...d.opsi, catat: (k) => void catat.push(k) });
    d.j.jalankan(0);
    await tunggu();
    const p = h.henti();
    await tunggu();
    d.j.jalankan(1000); // anggaran henti habis; langkah masih tertahan
    expect(await p).toEqual({ bersih: false });
    expect(catat).toContainEqual({ kejadian: "henti_tidak_bersih" });
    expect(d.urutan).not.toContain("tutup");
    expect(d.urutan).not.toContain("lepas");
    d.lepasLangkah();
  });

  it("W1: server yang tak kunjung berhenti ikut anggaran yang sama (total < TimeoutStopSec)", async () => {
    const d = dasar();
    const rakitAsli = d.opsi.rakit;
    const h = await mulaiDaemon({
      ...d.opsi,
      rakit: async (s) => ({
        ...(await rakitAsli(s)),
        mulaiServer: async () => () => new Promise<void>(() => {}),
      }),
    });
    const p = h.henti();
    await tunggu();
    d.j.jalankan(1000);
    expect(await p).toEqual({ bersih: false });
    expect(d.urutan).not.toContain("lepas");
  });

  it("W3: galat di SETIAP langkah start sesudah kunci melepas yang sudah diambil (buka, alarm, rakit)", async () => {
    const gagal = (k: string) => async () => {
      throw Object.assign(new Error("x"), { kode: k });
    };
    const a = dasar({ bukaStatus: gagal("STATUS_TAK_TERBUKA") });
    await expect(mulaiDaemon(a.opsi)).rejects.toMatchObject({ kode: "STATUS_TAK_TERBUKA" });
    expect(a.urutan).toEqual(["kunci", "lepas"]);
    // alarmStatusBaru melempar (status rusak): status ditutup, kunci dilepas.
    const b = dasar();
    Object.defineProperty(b.status, "dibuatBaru", {
      get() {
        throw Object.assign(new Error("x"), { kode: "STATUS_RUSAK" });
      },
    });
    await expect(mulaiDaemon(b.opsi)).rejects.toMatchObject({ kode: "STATUS_RUSAK" });
    expect(b.urutan).toEqual(["kunci", "buka", "tutup", "lepas"]);
    const c = dasar({ rakit: gagal("PERAKITAN_BELUM_ADA") });
    await expect(mulaiDaemon(c.opsi)).rejects.toMatchObject({ kode: "PERAKITAN_BELUM_ADA" });
    expect(c.urutan.slice(-2)).toEqual(["tutup", "lepas"]);
    const e = dasar({
      kunci: () => {
        throw Object.assign(new Error("x"), { kode: "DAEMON_SUDAH_BERJALAN" });
      },
    });
    await expect(mulaiDaemon(e.opsi)).rejects.toMatchObject({ kode: "DAEMON_SUDAH_BERJALAN" });
    expect(e.urutan).toEqual([]);
  });

  it("sinyal henti SELAMA start → dilepas, tanpa server/timer, DAEMON_DIHENTIKAN_SAAT_START", async () => {
    const a = new AbortController();
    const d = dasar();
    const rakitAsli = d.opsi.rakit;
    await expect(
      mulaiDaemon({
        ...d.opsi,
        sinyal: a.signal,
        rakit: async (s) => {
          a.abort(); // SIGTERM datang di tengah start
          return rakitAsli(s);
        },
      }),
    ).rejects.toMatchObject({ kode: "DAEMON_DIHENTIKAN_SAAT_START" });
    expect(d.urutan).not.toContain("server");
    expect(d.urutan.some((x) => x.startsWith("jadwal"))).toBe(false);
    expect(d.urutan.slice(-2)).toEqual(["tutup", "lepas"]);
  });

  it("susulan #107: sinyal SELAMA rakit → server tak menyala (juga tanpa rekonsiliasi); sinyal tepat sesudah server menyala → server dihentikan", async () => {
    const a = new AbortController();
    const d = dasar();
    const rakitAsli = d.opsi.rakit;
    await expect(
      mulaiDaemon({
        ...d.opsi,
        sinyal: a.signal,
        rakit: async (s) => {
          const r = await rakitAsli(s);
          a.abort();
          return { ...r, rekonsiliasi: [] };
        },
      }),
    ).rejects.toMatchObject({ kode: "DAEMON_DIHENTIKAN_SAAT_START" });
    expect(d.urutan).not.toContain("server");
    expect(d.urutan.slice(-2)).toEqual(["tutup", "lepas"]);
    // Sinyal datang tepat sesudah mulaiServer: server yang sudah menyala dihentikan sebelum status/kunci dilepas.
    const b = new AbortController();
    const e = dasar();
    const rakitE = e.opsi.rakit;
    await expect(
      mulaiDaemon({
        ...e.opsi,
        sinyal: b.signal,
        rakit: async (s) => {
          const r = await rakitE(s);
          return {
            ...r,
            mulaiServer: async () => {
              e.urutan.push("server");
              b.abort();
              return async () => void e.urutan.push("server_henti");
            },
          };
        },
      }),
    ).rejects.toMatchObject({ kode: "DAEMON_DIHENTIKAN_SAAT_START" });
    expect(e.urutan.slice(-4)).toEqual(["server", "server_henti", "tutup", "lepas"]);
    expect(e.urutan.some((x) => x.startsWith("jadwal"))).toBe(false);
  });

  it("sinyal di tiap titik start: sesudah buka/alarm → rakit tak dijalankan; sebelum kunci → tak disentuh", async () => {
    const a = new AbortController();
    const d = dasar({
      sinyal: a.signal,
      alarm: {
        kirim: async () => {
          a.abort(); // sinyal datang saat alarm status baru
        },
      },
    });
    await expect(mulaiDaemon(d.opsi)).rejects.toMatchObject({
      kode: "DAEMON_DIHENTIKAN_SAAT_START",
    });
    expect(d.urutan).toEqual(["kunci", "buka", "tutup", "lepas"]);
    const b = new AbortController();
    const e = dasar({
      sinyal: b.signal,
      bukaStatus: async () => {
        b.abort();
        e.urutan.push("buka");
        return e.status;
      },
    });
    await expect(mulaiDaemon(e.opsi)).rejects.toMatchObject({
      kode: "DAEMON_DIHENTIKAN_SAAT_START",
    });
    expect(e.urutan).toEqual(["kunci", "buka", "tutup", "lepas"]); // tanpa alarm
    const c = new AbortController();
    c.abort();
    const f = dasar({ sinyal: c.signal });
    await expect(mulaiDaemon(f.opsi)).rejects.toMatchObject({
      kode: "DAEMON_DIHENTIKAN_SAAT_START",
    });
    expect(f.urutan).toEqual([]);
  });

  it("W2: langkah() yang melempar SINKRON dicatat, timer jalan terus; penjadwal timer melempar → fatal", async () => {
    const catat: Apa[] = [];
    const d = dasar({
      rekonsiliasiSekali: async () => {
        throw Object.assign(new Error("x"), { kode: "CAIRN_GAGAL" });
      },
    });
    let n = 0;
    const siklus = {
      langkah(): Promise<void> {
        n++;
        throw Object.assign(new Error("x"), { kode: "BOOM" });
      },
    };
    const fatal: unknown[] = [];
    const rakitAsli = d.opsi.rakit;
    const h = await mulaiDaemon({
      ...d.opsi,
      catat: (k) => void catat.push(k),
      padaGalatFatal: (e) => void fatal.push(e),
      rakit: async (s) => ({ ...(await rakitAsli(s)), siklus }),
    });
    expect(catat).toContainEqual(expect.objectContaining({ kejadian: "rekonsiliasi_start_galat" }));
    d.j.jalankan(0);
    await tunggu();
    d.j.jalankan(30_000);
    await tunggu();
    expect(n).toBe(2);
    expect(catat).toContainEqual({ kejadian: "langkah_galat", kode: "BOOM" });
    d.j.lempar = true; // penjadwalan berikutnya gagal
    d.j.jalankan(30_000);
    await tunggu();
    expect(fatal).toEqual([expect.objectContaining({ kode: "TIMER_RUSAK" })]);
    d.j.lempar = false;
    await h.henti();
  });
});

describe("jalankanDaemonCli: seneschal daemon --status-dir", () => {
  const io = (env: Record<string, string | undefined>, sinyal?: AbortSignal) => {
    const log: Apa[] = [];
    return { log, io: { env, galat: (t: string) => void log.push(JSON.parse(t)), sinyal } };
  };
  /** `process` palsu: penangan galat global dicatat, `exit` dicatat. */
  const prosesPalsu = () => {
    const h = new Map<string, (e: unknown) => void>();
    const keluar: number[] = [];
    return {
      h,
      keluar,
      proses: {
        on: (ev: string, f: (e: unknown) => void) => h.set(ev, f),
        off: (ev: string) => h.delete(ev),
        exit: (k: number) => void keluar.push(k),
      } as Apa,
    };
  };
  const opsiUji = (p = prosesPalsu()) => ({ proses: p.proses, awalanKredensial: "/" });
  const rakitSederhana = (langkah: () => Promise<void>) => () => async () => ({
    siklus: { langkah },
    rekonsiliasi: [],
  });

  it("rahasia di env → 1; konfigurasi salah → 2; credential hilang → 1 (tanpa menyentuh status)", async () => {
    const dir = dirSementara();
    const cred = dirKredensial();
    const p = prosesPalsu();
    const a = io({ ...ENV_SAH, CREDENTIALS_DIRECTORY: cred, GH_TOKEN: "x" });
    expect(await jalankanDaemonCli(["--status-dir", dir], a.io, undefined, opsiUji(p))).toBe(1);
    expect(a.log.at(-1)).toMatchObject({ kejadian: "daemon_gagal", kode_galat: "RAHASIA_DI_ENV" });
    const b = io({ SENESCHAL_PROJECT: "PRJ-1", CREDENTIALS_DIRECTORY: cred });
    expect(await jalankanDaemonCli(["--status-dir", dir], b.io, undefined, opsiUji(p))).toBe(2);
    const c = io({ ...ENV_SAH });
    expect(await jalankanDaemonCli(["--status-dir", dir], c.io, undefined, opsiUji(p))).toBe(1);
    expect(c.log.at(-1)).toMatchObject({ kode_galat: "KREDENSIAL_TIDAK_VALID" });
    expect(existsSync(join(dir, "daemon.lock"))).toBe(false);
    expect(p.h.size).toBe(0); // penangan global dilepas
  });

  it("perakitan produksi belum ada → 1 PERAKITAN_BELUM_ADA SEBELUM kunci/status diambil", async () => {
    const dir = dirSementara();
    const a = io({ ...ENV_SAH, CREDENTIALS_DIRECTORY: dirKredensial() });
    expect(await jalankanDaemonCli(["--status-dir", dir], a.io, undefined, opsiUji())).toBe(1);
    expect(a.log.at(-1)).toMatchObject({ kode_galat: "PERAKITAN_BELUM_ADA" });
    expect(existsSync(join(dir, "daemon.lock"))).toBe(false);
    expect(existsSync(join(dir, NAMA_DB_STATUS))).toBe(false);
  });

  it("jalur penuh (kunci + status asli): sinyal → henti bersih (0), kunci dilepas; rahasia tak tertulis", async () => {
    const dir = dirSementara();
    const henti = new AbortController();
    let langkah = 0;
    const a = io({ ...ENV_SAH, CREDENTIALS_DIRECTORY: dirKredensial() }, henti.signal);
    const dilihat: Apa[] = [];
    const jalan = jalankanDaemonCli(
      ["--status-dir", dir],
      a.io,
      (_k, kred) => {
        dilihat.push(kred);
        return async () => ({
          siklus: {
            async langkah() {
              langkah++;
              henti.abort();
            },
          },
          rekonsiliasi: [],
        });
      },
      opsiUji(),
    );
    expect(await jalan).toBe(0);
    expect(langkah).toBe(1);
    expect(dilihat[0]).toEqual({
      github: "token-github-token-0123456789",
      cairnAgent: "token-cairn-agent-token-0123456789",
      cairnSystem: "token-cairn-system-token-0123456789",
    });
    expect(a.log.map((x) => x.kejadian)).toEqual(
      expect.arrayContaining(["daemon_mulai", "daemon_berhenti"]),
    );
    expect(JSON.stringify(a.log)).not.toContain("token-");
    kunciInstansDaemon(dir).lepas(); // kunci sudah dilepas
    const k = kunciInstansDaemon(dir);
    const b = io({ ...ENV_SAH, CREDENTIALS_DIRECTORY: dirKredensial() });
    expect(
      await jalankanDaemonCli(
        ["--status-dir", dir],
        b.io,
        rakitSederhana(async () => {}),
        opsiUji(),
      ),
    ).toBe(1);
    expect(b.log.at(-1)).toMatchObject({ kode_galat: "DAEMON_SUDAH_BERJALAN" });
    k.lepas();
  });

  it("sinyal sebelum/selama start → keluar 0 tanpa server/timer, kunci tak tertinggal", async () => {
    const dir = dirSementara();
    const s = new AbortController();
    s.abort();
    const a = io({ ...ENV_SAH, CREDENTIALS_DIRECTORY: dirKredensial() }, s.signal);
    let langkah = 0;
    expect(
      await jalankanDaemonCli(
        ["--status-dir", dir],
        a.io,
        rakitSederhana(async () => void langkah++),
        opsiUji(),
      ),
    ).toBe(0);
    expect(langkah).toBe(0);
    expect(a.log.at(-1)).toMatchObject({ kejadian: "daemon_berhenti_saat_start" });
    kunciInstansDaemon(dir).lepas();
  });

  it("W1: henti tak bersih (langkah tak selesai dalam anggaran) → keluar 1, kunci TETAP dipegang sampai proses keluar", async () => {
    const dir = dirSementara();
    const s = new AbortController();
    const a = io(
      { ...ENV_SAH, CREDENTIALS_DIRECTORY: dirKredensial(), SENESCHAL_HENTI_DETIK: "1" },
      s.signal,
    );
    const kodeKeluar = await jalankanDaemonCli(
      ["--status-dir", dir],
      a.io,
      rakitSederhana(() => {
        s.abort();
        return new Promise<void>(() => {}); // tak pernah selesai
      }),
      opsiUji(),
    );
    expect(kodeKeluar).toBe(1);
    expect(a.log.map((x) => x.kejadian)).toContain("henti_tidak_bersih");
    expect(() => kunciInstansDaemon(dir)).toThrow(kode("DAEMON_SUDAH_BERJALAN"));
  });

  it("W2: unhandledRejection/uncaughtException → SATU baris {kejadian:'daemon_galat_global', kode} tanpa pesan + keluar 70", async () => {
    const dir = dirSementara();
    const s = new AbortController();
    const p = prosesPalsu();
    const a = io({ ...ENV_SAH, CREDENTIALS_DIRECTORY: dirKredensial() }, s.signal);
    await jalankanDaemonCli(
      ["--status-dir", dir],
      a.io,
      rakitSederhana(async () => {
        p.h.get("unhandledRejection")?.(
          Object.assign(new Error("PESAN-RAHASIA stack"), { kode: "GALAT_LEPAS" }),
        );
        p.h.get("uncaughtException")?.(new Error("tanpa kode"));
        s.abort();
      }),
      opsiUji(p),
    );
    expect(p.keluar).toEqual([KELUAR_GALAT_GLOBAL, KELUAR_GALAT_GLOBAL]);
    const global = a.log.filter((x) => x.kejadian === "daemon_galat_global");
    expect(global.map((x) => x.kode)).toEqual(["GALAT_LEPAS", "GALAT"]);
    expect(JSON.stringify(global)).not.toContain("PESAN-RAHASIA");
    expect(Object.keys(global[0]).sort()).toEqual(["kejadian", "kode", "waktu"]);
  });
});
