import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buatPeluncurSystemd,
  bukaStatusDaemon,
  envGit,
  type JembatanSlot,
  jalankanDaemonCli,
  jalankanGit,
  KendaliJeda,
  konfigGit,
  kredensialGitDaemon,
  NAMA_KREDENSIAL,
  opsiKonfigGit,
  type Peluncur,
  PenghitungHarian,
  PenghitungProbe,
  PROMPT_PROBE,
  peluncurProduksi,
  perakitanProduksi,
  periksaPerakitan,
  ruangSpool,
  unitWajib,
  uraiKonfigDaemon,
  uraiKonfigPerakitan,
} from "../src/index.js";
import { slotSandbox } from "../src/reviewer/sandbox.js";
import { giliran, siapkanDir, UUID_A } from "./helpers.js";
import { Klien, PeerPalsu, tungguHingga } from "./jembatan-helpers.js";
import { dirSementara } from "./penjadwal-bantu.js";

// biome-ignore lint/suspicious/noExplicitAny: palsu
type Apa = any;

const SLOT = ["p1", "p2", "rev", "plan"] as const;
const UUID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const kode = (k: string) => expect.objectContaining({ kode: k });
const UID_PWA = 3100;

/** Bacaan kuota segar di bawah ambang untuk tes yang memulai sesi (tanpa berkas egress/probe nyata). */
const KUOTA_UJI = {
  bacaKuota: () => ({
    utilisasi: 0.1,
    resetsAt: Math.floor(Date.now() / 1000) + 86_400,
    status: "allowed",
    dibaca: Date.now(),
  }),
};

/** Gerbang sumber daya longgar: tes tak bergantung pada keadaan sumber daya (disk/memori) host. */
const SUMBER_DAYA_LONGGAR = async () => ({ boleh: true }) as const;

/** Spool + direktori unit lengkap seperti sesudah MS2; `kurang` = jalur relatif yang TIDAK dibuat. */
function lingkungan(kurang: string[] = []) {
  const akar = dirSementara();
  const spool = join(akar, "spool");
  const dirUnit = join(akar, "unit");
  const dir = ["", "sesi", "karantina", "akar", ...SLOT.map((s) => `akar/${s}`)];
  for (const d of dir)
    if (!kurang.includes(`spool/${d}`)) mkdirSync(join(spool, d), { recursive: true });
  mkdirSync(dirUnit, { recursive: true });
  for (const s of SLOT)
    for (const u of unitWajib(s))
      if (!kurang.includes(`unit/${u}`)) writeFileSync(join(dirUnit, u), "[Unit]\n");
  const dirJembatan = join(akar, "jembatan");
  for (const s of SLOT)
    if (!kurang.includes(`jembatan/${s}`)) mkdirSync(join(dirJembatan, s), { recursive: true });
  const passwd = join(akar, "passwd");
  writeFileSync(
    passwd,
    SLOT.filter((s) => !kurang.includes(`passwd/${s}`))
      .map(
        (s, i) =>
          `seneschal-agent-${s}:x:${2101 + i}:${2101 + i}::/nonexistent:/usr/sbin/nologin\n`,
      )
      .join("") +
      (kurang.includes("passwd/pwa") ? "" : `hermes-pwa:x:${UID_PWA}:${UID_PWA}::/x:/bin/false\n`) +
      (kurang.includes("passwd/egress")
        ? ""
        : "seneschal-egress:x:2200:2200::/nonexistent:/usr/sbin/nologin\n"),
  );
  const dirPwa = join(akar, "pwa");
  if (!kurang.includes("pwa")) mkdirSync(dirPwa);
  return { akar, spool, dirUnit, dirJembatan, dirPwa, passwd, ...KUOTA_UJI };
}

describe("perakitan produksi (M5b-5): konfigurasi, ruang spool Z18, gagal-tertutup", () => {
  it("uraiKonfigPerakitan: akun GitHub wajib; MC2 0/1; sesi per hari 0..10000; workflow CI opsional", () => {
    expect(uraiKonfigPerakitan({ SENESCHAL_AKUN_GITHUB: "seneschal-bot" })).toEqual({
      akunGithub: "seneschal-bot",
      cairnMc2: false,
      sesiPerHari: 20,
      pwaUser: "hermes-pwa",
      ambangMaks: 80,
      probePerHari: 24,
      lepasBilaAmbangDinaikkan: false,
    });
    expect(
      uraiKonfigPerakitan({
        SENESCHAL_AKUN_GITHUB: "a-b",
        SENESCHAL_CAIRN_MC2: "1",
        SENESCHAL_SESI_PER_HARI: "5",
        SENESCHAL_WORKFLOW_CI: "ci.yml",
        SENESCHAL_PWA_USER: "pwa_x",
        SENESCHAL_PWA_CGROUP: "/system.slice/hermes-client.service",
      }),
    ).toEqual({
      akunGithub: "a-b",
      cairnMc2: true,
      sesiPerHari: 5,
      workflowCI: "ci.yml",
      pwaUser: "pwa_x",
      pwaCgroup: "/system.slice/hermes-client.service",
      ambangMaks: 80,
      probePerHari: 24,
      lepasBilaAmbangDinaikkan: false,
    });
    expect(
      uraiKonfigPerakitan({
        SENESCHAL_AKUN_GITHUB: "a",
        SENESCHAL_AMBANG_MINGGUAN_MAKS: "100",
        SENESCHAL_PROBE_PER_HARI: "0",
      }),
    ).toMatchObject({ ambangMaks: 100, probePerHari: 0 });
    expect(
      uraiKonfigPerakitan({
        SENESCHAL_AKUN_GITHUB: "a",
        SENESCHAL_AMBANG_MINGGUAN_MAKS: "1",
        SENESCHAL_PROBE_PER_HARI: "1000",
      }),
    ).toMatchObject({ ambangMaks: 1, probePerHari: 1000 });
    expect(
      uraiKonfigPerakitan({
        SENESCHAL_AKUN_GITHUB: "a",
        SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN: "1",
      }),
    ).toMatchObject({ lepasBilaAmbangDinaikkan: true });
    for (const v of ["2", "true", "", "01", " 1"])
      expect(() =>
        uraiKonfigPerakitan({
          SENESCHAL_AKUN_GITHUB: "a",
          SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN: v,
        }),
      ).toThrow(kode("KONFIG_DAEMON_TIDAK_VALID"));
    for (const env of [
      {},
      { SENESCHAL_AKUN_GITHUB: "-salah" },
      { SENESCHAL_AKUN_GITHUB: "a", SENESCHAL_CAIRN_MC2: "ya" },
      { SENESCHAL_AKUN_GITHUB: "a", SENESCHAL_SESI_PER_HARI: "99999" },
      { SENESCHAL_AKUN_GITHUB: "a", SENESCHAL_SESI_PER_HARI: "-1" },
      { SENESCHAL_AKUN_GITHUB: "a", SENESCHAL_WORKFLOW_CI: "../x" },
      { SENESCHAL_AKUN_GITHUB: "a", SENESCHAL_PWA_USER: "Root:x" },
      { SENESCHAL_AKUN_GITHUB: "a", SENESCHAL_PWA_CGROUP: "/system.slice/../x" },
      { SENESCHAL_AKUN_GITHUB: "a", SENESCHAL_PWA_CGROUP: "relatif" },
      // Plafon kuota 1..100 bulat kanonis; anggaran probe 0..1000 bulat kanonis.
      ...["0", "101", "-1", "08", "80.5", "1e2", "abc", " 80", ""].map((v) => ({
        SENESCHAL_AKUN_GITHUB: "a",
        SENESCHAL_AMBANG_MINGGUAN_MAKS: v,
      })),
      ...["1001", "-1", "024", "2.5", "1e3", "x", " 5", ""].map((v) => ({
        SENESCHAL_AKUN_GITHUB: "a",
        SENESCHAL_PROBE_PER_HARI: v,
      })),
    ])
      expect(() => uraiKonfigPerakitan(env)).toThrow(kode("KONFIG_DAEMON_TIDAK_VALID"));
  });

  it("ruangSpool (Z18): jalur SESI (sesi/<id>/…) untuk --add-dir/brief, jalur HOST (akar/<slot>/<id>/…) untuk daemon", () => {
    const { spool } = lingkungan();
    const r = ruangSpool(spool)("reviewer", "rev", UUID, "T-1");
    expect(r).toEqual({
      masuk: join(spool, "sesi", UUID, "masuk"),
      keluar: join(spool, "akar", "rev", UUID, "keluar"),
      jalurSesi: {
        bundle: join(spool, "sesi", UUID, "siap", "basis.bundle"),
        kerja: join(spool, "sesi", UUID, "kerja"),
        keluar: join(spool, "sesi", UUID, "keluar"),
      },
      clone: join(spool, "sesi", UUID, "kerja"),
      cloneSesi: true,
      // W2 #111: HEAD sesudah giliran dari berkas milik ROOT yang ditulis helper pasca (bukan git di clone slot).
      headPasca: { berkas: join(spool, "akar", "rev", UUID, "klon.head"), uidPemilik: 0 },
    });
    expect(statSync(r.masuk).isDirectory()).toBe(true);
    // <id> milik daemon hanya berisi masuk/ (helper pra menolak tanaman lain).
    expect(readdirSync(join(spool, "sesi", UUID))).toEqual(["masuk"]);
    // Deps offline: hanya pekerja mendapat jalur `deps` (bind read-only opsional dari cache root).
    expect(ruangSpool(spool)("pekerja", "p1", UUID, "T-1").jalurSesi.deps).toBe(
      join(spool, "sesi", UUID, "deps"),
    );
    expect(() => ruangSpool(spool)("pekerja", "x" as never, UUID, "T-1")).toThrow();
    expect(() => ruangSpool(spool)("pekerja", "p1", "../x", "T-1")).toThrow();
  });

  it("periksaPerakitan: spool/slot/unit sesi+kotak kurang → PERAKITAN_TIDAK_LENGKAP dengan daftar jalur", () => {
    const ok = lingkungan();
    expect(() => periksaPerakitan(ok.spool, ok.dirUnit, ok.dirJembatan)).not.toThrow();
    for (const kurang of [
      "spool/akar/rev",
      "spool/karantina",
      "spool/sesi",
      "unit/seneschal-sesi-p2@.service",
      "unit/seneschal-kotak-plan@.service",
      "jembatan/rev",
    ]) {
      const l = lingkungan([kurang]);
      let pesan = "";
      try {
        periksaPerakitan(l.spool, l.dirUnit, l.dirJembatan);
      } catch (e) {
        expect(e).toMatchObject({ kode: "PERAKITAN_TIDAK_LENGKAP" });
        pesan = (e as Error).message;
      }
      expect(pesan).toContain(kurang.replace(/^(spool|unit)\//, ""));
    }
  });
});

describe("W1 #111: credential git ke github.com (repo privat) tanpa token di argv/env/log", () => {
  const TOKEN = "ghs_RAHASIAuji0123456789abcdef";
  it("berkas 0600 di <status>/git (0700); helper hanya memuat jalur; git credential fill mendapat token HANYA untuk https://github.com", async () => {
    const status = dirSementara();
    const helper = kredensialGitDaemon(status, TOKEN);
    expect(helper).not.toContain(TOKEN);
    const berkas = join(status, "git", "kredensial");
    expect(helper).toContain(berkas);
    expect(statSync(berkas).mode & 0o777).toBe(0o600);
    expect(statSync(join(status, "git")).mode & 0o777).toBe(0o700);
    expect(readFileSync(berkas, "utf8")).toBe(`${TOKEN}\n`);
    const k = konfigGit({ helperKredensial: helper, batasWaktuMs: 10_000 });
    // argv git (`-c` tetap) dan env git tak memuat token.
    expect(JSON.stringify([opsiKonfigGit(k), envGit(k)])).not.toContain(TOKEN);
    const isi = await jalankanGit(k, ["credential", "fill"], {
      stdin: "protocol=https\nhost=github.com\npath=adamramadhn/seneschal-oss.git\n\n",
    });
    expect(isi.kode).toBe(0);
    expect(isi.stdout).toContain("username=x-access-token\n");
    expect(isi.stdout).toContain(`password=${TOKEN}\n`);
    // Host lain: helper tak dipanggil (dicakup ke https://github.com), tanpa prompt → gagal, tanpa token.
    const lain = await jalankanGit(k, ["credential", "fill"], {
      stdin: "protocol=https\nhost=contoh.invalid\n\n",
    });
    expect(lain.kode).not.toBe(0);
    expect(lain.stdout + lain.stderr).not.toContain(TOKEN);
    // Ditulis ulang atomik saat start berikutnya (token berganti), tanpa sisa tmp.
    kredensialGitDaemon(status, `${TOKEN}2`);
    expect(readFileSync(berkas, "utf8")).toBe(`${TOKEN}2\n`);
    expect(readdirSync(join(status, "git"))).toEqual(["kredensial"]);
  });

  it("jalur status yang tak bisa dikutip / token berbentuk salah → ditolak", () => {
    expect(() => kredensialGitDaemon("/a'b", TOKEN)).toThrow(kode("KONFIG_DAEMON_TIDAK_VALID"));
    expect(() => kredensialGitDaemon("relatif", TOKEN)).toThrow(kode("KONFIG_DAEMON_TIDAK_VALID"));
    expect(() => kredensialGitDaemon(dirSementara(), "a b'c;d")).toThrow(
      kode("KREDENSIAL_TIDAK_VALID"),
    );
  });
});

describe("W3 #111: pemetaan slot → peluncur produksi", () => {
  const tanpa = (): Peluncur => ({
    jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }),
  });

  it("pabrik: p1/p2 = unit sesi slot itu sendiri; rev/plan = sandbox slot itu; spool sama (S3)", () => {
    const panggil: unknown[] = [];
    const pabrik = {
      sistem: (k: unknown) => {
        panggil.push(["sistem", k]);
        return tanpa();
      },
      sandbox: (s: string, sp: string) => {
        panggil.push(["sandbox", s, sp]);
        return tanpa();
      },
    };
    for (const s of SLOT) peluncurProduksi(s, "/sp", pabrik);
    expect(panggil).toEqual([
      ["sistem", { slot: "p1", spool: "/sp" }],
      ["sistem", { slot: "p2", spool: "/sp" }],
      ["sandbox", "rev", "/sp"],
      ["sandbox", "plan", "/sp"],
    ]);
  });

  it("systemctl palsu: giliran p2 men-start seneschal-sesi-p2@<id> (bukan p1), masuk/ di spool perakitan", async () => {
    const d = siapkanDir();
    const spool = join(d.akar, "spool");
    const log = join(d.akar, "sesilog");
    mkdirSync(spool);
    mkdirSync(log);
    const argv: string[][] = [];
    const systemctl = async (a: readonly string[]) => {
      argv.push([...a]);
      return a[0] === "list-units" ? { kode: 0, stdout: "" } : { kode: 1, stdout: "" };
    };
    for (const slot of ["p1", "p2"] as const) {
      const p = peluncurProduksi(slot, spool, {
        sistem: (k) => buatPeluncurSystemd({ ...k, logSesi: log, systemctl, pollMs: 1 }),
        sandbox: () => {
          throw new Error("bukan sandbox");
        },
      });
      await giliran("x", d, { peluncur: p });
    }
    expect(argv.filter((a) => a.includes("start")).map((a) => a.at(-1))).toEqual([
      `seneschal-sesi-p1@${UUID_A}.service`,
      `seneschal-sesi-p2@${UUID_A}.service`,
    ]);
    expect(existsSync(join(spool, "sesi", UUID_A, "masuk", "parameter.json"))).toBe(true);
  });

  it("produksi: rev/plan didaftarkan sebagai sandbox SLOT MASING-MASING (tak tertukar)", () => {
    const spool = dirSementara();
    // S3: spool perakitan diteruskan ke sandbox (jalur relatif ditolak SEBELUM pendaftaran → bukti diteruskan).
    for (const slot of ["rev", "plan"] as const)
      expect(() => peluncurProduksi(slot, "relatif")).toThrow(
        expect.objectContaining({ kode: "KONFIG_TIDAK_VALID" }),
      );
    expect(slotSandbox(peluncurProduksi("rev", spool))).toBe("rev");
    expect(slotSandbox(peluncurProduksi("plan", spool))).toBe("plan");
  });
});

describe("seneschal daemon dengan perakitan produksi", () => {
  const io = (env: Record<string, string | undefined>, sinyal?: AbortSignal) => {
    const log: Apa[] = [];
    return { log, io: { env, galat: (t: string) => void log.push(JSON.parse(t)), sinyal } };
  };
  const dirKredensial = () => {
    const d = dirSementara();
    for (const n of NAMA_KREDENSIAL)
      writeFileSync(join(d, n), `RAHASIA-${n}-0123456789\n`, { mode: 0o600 });
    return d;
  };
  const prosesPalsu = { on: () => {}, off: () => {}, exit: () => {} } as Apa;
  const ENV = {
    SENESCHAL_REPO: "adamramadhn/seneschal-oss",
    SENESCHAL_PROJECT: "PRJ-1",
    SENESCHAL_CAIRN_URL: "http://127.0.0.1:9",
    SENESCHAL_AKUN_GITHUB: "seneschal-bot",
    SENESCHAL_SESI_PER_HARI: "7",
  };

  it("spool/unit/jembatan/user slot tak lengkap → keluar 1 PERAKITAN_TIDAK_LENGKAP SEBELUM kunci/status disentuh", async () => {
    // passwd/pwa: direktori PWA ada (tmpfiles terpasang) tetapi user PWA tidak → gagal-tertutup.
    for (const kurang of ["spool/akar/p2", "jembatan/p1", "passwd/rev", "passwd/pwa"]) {
      const l = lingkungan([kurang]);
      const status = dirSementara();
      const a = io({ ...ENV, CREDENTIALS_DIRECTORY: dirKredensial() });
      expect(
        await jalankanDaemonCli(["--status-dir", status], a.io, perakitanProduksi(l), {
          proses: prosesPalsu,
          awalanKredensial: "/",
        }),
      ).toBe(1);
      expect([kurang, a.log.at(-1)]).toMatchObject([
        kurang,
        { kode_galat: "PERAKITAN_TIDAK_LENGKAP" },
      ]);
      expect(existsSync(join(status, "daemon.lock"))).toBe(false);
    }
  });

  it("lengkap (S2 #111): task SIAP di status + Cairn palsu → terjeda (tanpa jeda.json) TAK ada sesi/jatah; sesudah lanjut sesi dimulai; rahasia tak di env/log", async () => {
    const l = lingkungan(["pwa"]); // tanpa /run/seneschal/pwa: tanpa server PWA
    const status = dirSementara();
    // Task siap: alur pekerja T-5 di status daemon (seperti sesudah spec/kontrak disetujui).
    const st0 = await bukaStatusDaemon({ dir: status });
    st0.mulaiAlur("T-5", "adamramadhn/seneschal-oss");
    st0.tutup();
    // Harian baru = habis (gagal-tertutup) sampai pemilik me-reset; jatah tersedia agar jeda satu-satunya penahan.
    new PenghitungHarian(status, 7).reset();
    const henti = new AbortController();
    const dipakai: string[] = [];
    let dijalankan = 0;
    const palsu = (slot: string): Peluncur => {
      dipakai.push(slot);
      return {
        jalankan: async () => {
          dijalankan++;
          return { jenis: "spawn_gagal", alasan: "UJI" };
        },
      };
    };
    // Cairn palsu: task T-5 ada (build), tanpa approval menunggu → bukan `waiting`, kandidat penjadwal.
    const cairn: string[] = [];
    const kirimCairn = async (_m: string, j: string) => {
      cairn.push(j);
      if (j === "/ledger/tasks/T-5")
        return {
          id: "T-5",
          project: "PRJ-1",
          status: "build",
          judul: "fitur",
          repo: ENV.SENESCHAL_REPO,
        };
      return [];
    };
    const a = io(
      { ...ENV, SENESCHAL_INTERVAL_DETIK: "5", CREDENTIALS_DIRECTORY: dirKredensial() },
      henti.signal,
    );
    const catatan: Apa[] = [];
    let socket = false;
    const jalan = jalankanDaemonCli(
      ["--status-dir", status],
      a.io,
      perakitanProduksi({
        ...KUOTA_UJI,
        spool: l.spool,
        dirUnit: l.dirUnit,
        dirJembatan: l.dirJembatan,
        passwd: l.passwd,
        dirPwa: l.dirPwa,
        peluncurSlot: palsu,
        timpa: {
          sumberDaya: SUMBER_DAYA_LONGGAR,
          unit: { daftarUnitAktif: async () => [] },
          kirimCairn: kirimCairn as Apa,
          catat: (k) => {
            if (catatan.length === 0)
              socket = ["p1", "p2", "rev", "plan"].every((x) =>
                existsSync(join(l.dirJembatan, x, "sock")),
              );
            catatan.push(k);
          },
        },
      }),
      { proses: prosesPalsu, awalanKredensial: "/" },
    );
    const mulai = () => catatan.filter((k) => k.kejadian === "sesi_mulai");
    try {
      // Langkah pertama menilai T-5 sebagai kandidat (data Cairn dibaca) ...
      expect(await tungguHingga(() => cairn.includes("/ledger/tasks/T-5"), 10_000)).toBe(true);
      await new Promise((r) => setTimeout(r, 300));
      // ... tetapi tanpa jeda.json = terjeda: tak ada sesi, spawn, atau jatah harian.
      expect(mulai()).toEqual([]);
      expect(dijalankan).toBe(0);
      expect(existsSync(join(status, "jeda.json"))).toBe(false); // daemon tak menulis jeda
      expect(new PenghitungHarian(status, 7).intip()).toEqual({ boleh: true, sisa: 7 });
      // Kontrol: pemilik melanjutkan → langkah berikut (≤ interval 5 dtk) memulai sesi T-5.
      new KendaliJeda(status).lanjut();
      expect(await tungguHingga(() => mulai().length > 0, 15_000)).toBe(true);
      expect(mulai()[0]).toMatchObject({ kunci: "T-5", jenis: "pekerja" });
    } finally {
      henti.abort();
    }
    expect(await jalan).toBe(0);
    expect(dipakai.sort()).toEqual(["p1", "p2", "plan", "rev"]);
    expect(socket).toBe(true); // jembatan per slot menyala (langkah 5) selama daemon berjalan
    expect(existsSync(join(l.dirJembatan, "p1", "sock"))).toBe(false); // dan ditutup saat henti
    expect(a.log).toContainEqual(
      expect.objectContaining({ kejadian: "pwa_tak_dipasang", dir: l.dirPwa }),
    );
    expect(existsSync(join(status, "mirror", "adamramadhn__seneschal-oss.git"))).toBe(true);
    // W1 #111: credential git dari credential github-token (berkas 0600), tak pernah di log.
    expect(readFileSync(join(status, "git", "kredensial"), "utf8")).toBe(
      "RAHASIA-github-token-0123456789\n",
    );
    expect(statSync(join(status, "git", "kredensial")).mode & 0o777).toBe(0o600);
    expect(statSync(join(status, "log")).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(join(status, "harian-maks.json"), "utf8")).maks).toBe(7);
    const semua = JSON.stringify([a.log, catatan]);
    expect(semua).not.toContain("RAHASIA-");
    for (const k of ["GH_TOKEN", "CAIRN_TOKEN"]) expect(process.env[k]).toBeUndefined();
    expect(JSON.stringify(process.env)).not.toContain("RAHASIA-");
  }, 40_000);

  it("W1 #111: KlienGh (push) memakai git BER-credential berkas status; token tak di process.env", async () => {
    const l = lingkungan();
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    try {
      const rakit = perakitanProduksi({
        ...l,
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
      })(k, kred, { env: ENV, catat: () => {} });
      const r = await rakit(st);
      const git = (r.rekonsiliasi[0] as Apa).github.c.git;
      expect(git.helperKredensial).toContain(join(status, "git", "kredensial"));
      expect(git.helperKredensial).not.toContain("RAHASIA");
      expect(readFileSync(join(status, "git", "kredensial"), "utf8")).toBe(
        "RAHASIA-gh-0123456789\n",
      );
      expect(JSON.stringify(process.env)).not.toContain("RAHASIA");
    } finally {
      st.tutup();
    }
  });

  it("kuota: berkas egress nyata dibaca (pemilik/grup/mode); bacaan basi → SATU probe lewat peluncur probe slot plan, lalu sesi mulai; pemilik salah → ditahan", async () => {
    const uid = process.getuid?.() as number;
    for (const uidEgress of [uid, uid + 1]) {
      const l = lingkungan();
      const status = dirSementara();
      const berkas = join(l.akar, `7d-${uidEgress}.json`);
      const tulisBacaan = (umurMs: number) => {
        writeFileSync(
          berkas,
          JSON.stringify({
            versi: 1,
            utilisasi: 0.2,
            resetsAt: Math.floor(Date.now() / 1000) + 86_400,
            status: "allowed",
            dibaca: Date.now() - umurMs,
          }),
        );
        chmodSync(berkas, 0o640);
      };
      tulisBacaan(360_000); // basi (> 5 menit): wajib probe
      const k = uraiKonfigDaemon(["--status-dir", status], ENV);
      const kred = {
        github: "RAHASIA-gh-0123456789",
        cairnAgent: "RAHASIA-ag-0123456789",
        cairnSystem: "RAHASIA-sy-0123456789",
      };
      const st = await bukaStatusDaemon({ dir: status });
      const probe: { argumen: readonly string[]; stdin: string }[] = [];
      const catatan: Apa[] = [];
      try {
        st.mulaiAlur("T-5", "adamramadhn/seneschal-oss");
        new PenghitungHarian(status, 7).reset();
        new KendaliJeda(status).lanjut();
        const r = await perakitanProduksi({
          ...l,
          uidEgress,
          berkasKuota: berkas,
          bacaKuota: undefined,
          peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
          peluncurProbe: {
            jalankan: async (s) => {
              probe.push({ argumen: s.argumen, stdin: s.stdin });
              tulisBacaan(500); // egress menulis bacaan segar setelah probe
              return { jenis: "keluar", kode: 0, sinyal: null };
            },
          },
          timpa: {
            sumberDaya: SUMBER_DAYA_LONGGAR,
            unit: { daftarUnitAktif: async () => [] },
            kirimCairn: (async () => []) as Apa,
            catat: (x) => void catatan.push(x),
          },
        })(k, kred, { env: ENV, catat: () => {} })(st).then((x) => x);
        await r.siklus.langkah();
        await (r.siklus as Apa).tunggu();
        const mulai = catatan.filter((x) => x.kejadian === "sesi_mulai");
        if (uidEgress === uid) {
          expect(probe).toHaveLength(1);
          expect(probe[0]?.stdin).toBe(PROMPT_PROBE);
          expect(probe[0]?.argumen).toEqual([
            "--session-id",
            expect.stringMatching(/^[0-9a-f-]{36}$/),
          ]);
          expect(mulai).toHaveLength(1);
          expect(new PenghitungProbe(status, 24).sisa()).toBe(23);
          expect(readdirSync(join(status, "log")).filter((n) => n.startsWith("probe-"))).toEqual(
            [],
          );
        } else {
          // Pemilik berkas ≠ uid egress: ditolak, probe pun tak menolong → sesi baru ditahan.
          expect(mulai).toEqual([]);
          expect(catatan).toContainEqual({
            kejadian: "kuota_menahan_sesi",
            sebab: "KUOTA_TAK_TERBACA",
          });
          expect(new PenghitungHarian(status, 7).intip()).toEqual({ boleh: true, sisa: 7 });
        }
      } finally {
        st.tutup();
      }
    }
  });

  it("perencana memegang slot plan (unit aktif): probe ditunda tanpa anggaran; sesi baru ditahan", async () => {
    const l = lingkungan(["pwa"]);
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    let probe = 0;
    const catatan: Apa[] = [];
    try {
      st.mulaiAlur("T-5", "adamramadhn/seneschal-oss");
      new PenghitungHarian(status, 7).reset();
      new KendaliJeda(status).lanjut();
      const r = await perakitanProduksi({
        ...l,
        bacaKuota: () => ({
          utilisasi: 0.1,
          resetsAt: Math.floor(Date.now() / 1000) + 86_400,
          status: null,
          dibaca: Date.now() - 360_000,
        }),
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
        peluncurProbe: {
          jalankan: async () => {
            probe++;
            return { jenis: "keluar", kode: 0, sinyal: null };
          },
        },
        timpa: {
          sumberDaya: SUMBER_DAYA_LONGGAR,
          unit: { daftarUnitAktif: async () => [`seneschal-sesi-plan@${UUID_A}.service`] },
          kirimCairn: (async () => []) as Apa,
          catat: (x) => void catatan.push(x),
        },
      })(k, kred, { env: ENV, catat: () => {} })(st);
      await r.siklus.langkah();
      expect(probe).toBe(0);
      expect(new PenghitungProbe(status, 24).sisa()).toBe(24);
      expect(catatan.filter((x) => x.kejadian === "sesi_mulai")).toEqual([]);
    } finally {
      st.tutup();
    }
  });

  it.each([
    ["R4: perencana proses ini berjalan", "perencana"],
    ["R5: daftar unit gagal dibaca", "daftar_gagal"],
  ] as const)(
    "slotProbeBebas salah (%s): probe tak diluncurkan dan anggaran tak terpakai; sesi baru ditahan",
    async (_nama, kasus) => {
      const l = lingkungan(["pwa"]);
      const status = dirSementara();
      const k = uraiKonfigDaemon(["--status-dir", status], ENV);
      const kred = {
        github: "RAHASIA-gh-0123456789",
        cairnAgent: "RAHASIA-ag-0123456789",
        cairnSystem: "RAHASIA-sy-0123456789",
      };
      const st = await bukaStatusDaemon({ dir: status });
      let probe = 0;
      let daftarPanggilan = 0;
      const catatan: Apa[] = [];
      try {
        st.mulaiAlur("T-5", "adamramadhn/seneschal-oss");
        new PenghitungHarian(status, 7).reset();
        new KendaliJeda(status).lanjut();
        const r = await perakitanProduksi({
          ...l,
          bacaKuota: () => ({
            utilisasi: 0.1,
            resetsAt: Math.floor(Date.now() / 1000) + 86_400,
            status: null,
            dibaca: Date.now() - 360_000,
          }),
          peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
          peluncurProbe: {
            jalankan: async () => {
              probe++;
              return { jenis: "keluar", kode: 0, sinyal: null };
            },
          },
          timpa: {
            sumberDaya: SUMBER_DAYA_LONGGAR,
            unit: {
              daftarUnitAktif: async () => {
                // Berdasarkan URUTAN panggilan (bukan stack): panggilan 1 = rekonstruksi slot siklus (harus
                // berhasil agar jadwal berjalan sampai gerbang kuota); sesudahnya (slotProbeBebas) gagal.
                daftarPanggilan++;
                if (kasus === "daftar_gagal" && daftarPanggilan > 1)
                  throw new Error("systemctl tak tersedia");
                return [];
              },
            },
            kirimCairn: (async () => []) as Apa,
            catat: (x) => void catatan.push(x),
          },
        })(k, kred, { env: ENV, catat: (x) => void catatan.push(x as Apa) })(st);
        if (kasus === "perencana")
          (r.siklus as Apa).berjalan = () => [
            { kunci: "T-5", slot: "plan", jenis: "perencana", sesi: UUID_A },
          ];
        await r.siklus.langkah();
        // Bukti positif: gerbang kuota benar-benar berjalan dan menunda probe karena slot (bukan siklus yang diam).
        expect(catatan).toContainEqual(
          expect.objectContaining({ kejadian: "kuota_probe_ditunda", sebab: "slot_dipakai" }),
        );
        expect(probe).toBe(0);
        expect(new PenghitungProbe(status, 24).sisa()).toBe(24);
        expect(catatan.filter((x) => x.kejadian === "sesi_mulai")).toEqual([]);
      } finally {
        st.tutup();
      }
    },
  );

  it("probe saja berjalan pada utilisasi ≥ plafon: tak dihitung sebagai sesi, tak ada henti_plafon (jumlah 0) dan tak ada henti paksa", async () => {
    const l = lingkungan(["pwa"]);
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    let units: string[] = [];
    let utilisasi = 0.1;
    let dibaca = Date.now() - 360_000;
    const dihentikan: string[] = [];
    try {
      st.mulaiAlur("T-5", "adamramadhn/seneschal-oss");
      new PenghitungHarian(status, 7).reset();
      new KendaliJeda(status).lanjut();
      const r = await perakitanProduksi({
        ...l,
        bacaKuota: () => ({
          utilisasi,
          resetsAt: Math.floor(Date.now() / 1000) + 86_400,
          status: null,
          dibaca,
        }),
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
        peluncurProbe: {
          jalankan: async (s) => {
            // Probe menghasilkan bacaan segar di atas plafon; hanya unit probe yang masih terdaftar.
            utilisasi = 0.95;
            dibaca = Date.now();
            units = [`seneschal-sesi-plan@${s.argumen[1] as string}.service`];
            return { jenis: "keluar", kode: 0, sinyal: null };
          },
        },
        penghenti: { hentikan: async (slot, id) => void dihentikan.push(`${slot}:${id}`) },
        timpa: {
          sumberDaya: SUMBER_DAYA_LONGGAR,
          unit: { daftarUnitAktif: async () => units },
          kirimCairn: (async () => []) as Apa,
        },
      })(k, kred, { env: ENV, catat: () => {} })(st);
      await (r.siklus as Apa).langkah();
      expect(units).toHaveLength(1); // probe memang terdaftar saat lintasan plafon
      expect(dihentikan).toEqual([]);
      expect(st.daftarAuditKuota(20).filter((a) => a.kejadian === "henti_plafon")).toEqual([]);
    } finally {
      st.tutup();
    }
  });

  it("restart + daftar unit gagal dibaca + utilisasi ≥ plafon: henti paksa TETAP dicoba dan audit henti_plafon ditulis (gagal-tertutup)", async () => {
    const l = lingkungan(["pwa"]);
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    let daftar = 0;
    try {
      const r = await perakitanProduksi({
        ...l,
        // Daemon baru start: `siklus.berjalan()` kosong; sesi nyata hanya ada sebagai unit systemd (tak terdaftar).
        bacaKuota: () => ({
          utilisasi: 0.95,
          resetsAt: Math.floor(Date.now() / 1000) + 86_400,
          status: null,
          dibaca: Date.now(),
        }),
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
        timpa: {
          sumberDaya: SUMBER_DAYA_LONGGAR,
          unit: {
            daftarUnitAktif: async () => {
              daftar++;
              throw new Error("systemctl tak tersedia");
            },
          },
          kirimCairn: (async () => []) as Apa,
        },
      })(k, kred, { env: ENV, catat: () => {} })(st);
      await (r.siklus as Apa).langkah();
      // jumlahBerjalan + hentikanSemua masing-masing membaca daftar unit: henti paksa benar-benar dicoba.
      expect(daftar).toBeGreaterThanOrEqual(2);
      expect(st.daftarAuditKuota(20).find((a) => a.kejadian === "henti_plafon")).toMatchObject({
        sebab: "daftar_unit_gagal",
        jumlah: 0,
      });
    } finally {
      st.tutup();
    }
  });

  it("henti_plafon: sesi probe ikut dihentikan tetapi TAK dihitung di audit (hanya sesi kerja)", async () => {
    const l = lingkungan(["pwa"]);
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    let units: string[] = [];
    let utilisasi = 0.1;
    let dibaca = Date.now() - 360_000; // basi: sesi baru wajib probe
    const dihentikan: string[] = [];
    try {
      st.mulaiAlur("T-5", "adamramadhn/seneschal-oss");
      new PenghitungHarian(status, 7).reset();
      new KendaliJeda(status).lanjut();
      const r = await perakitanProduksi({
        ...l,
        bacaKuota: () => ({
          utilisasi,
          resetsAt: Math.floor(Date.now() / 1000) + 86_400,
          status: null,
          dibaca,
        }),
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
        peluncurProbe: {
          jalankan: async (s) => {
            // Probe menghasilkan bacaan segar di atas plafon; unit probe + satu sesi kerja masih aktif.
            const id = s.argumen[1] as string;
            utilisasi = 0.95;
            dibaca = Date.now();
            units = [`seneschal-sesi-plan@${id}.service`, `seneschal-sesi-p1@${UUID_A}.service`];
            return { jenis: "keluar", kode: 0, sinyal: null };
          },
        },
        penghenti: { hentikan: async (slot, id) => void dihentikan.push(`${slot}:${id}`) },
        timpa: {
          sumberDaya: SUMBER_DAYA_LONGGAR,
          unit: { daftarUnitAktif: async () => units },
          kirimCairn: (async () => []) as Apa,
        },
      })(k, kred, { env: ENV, catat: () => {} })(st);
      await (r.siklus as Apa).langkah();
      expect(dihentikan).toHaveLength(2); // probe tetap dihentikan
      expect(dihentikan).toContain(`p1:${UUID_A}`);
      expect(st.daftarAuditKuota(20).find((a) => a.kejadian === "henti_plafon")).toMatchObject({
        jumlah: 1, // hanya sesi kerja
        gagal: 0,
      });
    } finally {
      st.tutup();
    }
  });

  it("M30: perencana NYATA di slot plan (bukan probe) tetap dihitung sebagai sesi berjalan pada utilisasi ≥ plafon", async () => {
    const l = lingkungan(["pwa"]);
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    const dihentikan: string[] = [];
    try {
      const r = await perakitanProduksi({
        ...l,
        // Bacaan segar di atas plafon: tak ada probe (tak perlu), hanya unit perencana nyata yang aktif.
        bacaKuota: () => ({
          utilisasi: 0.95,
          resetsAt: Math.floor(Date.now() / 1000) + 86_400,
          status: null,
          dibaca: Date.now(),
        }),
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
        penghenti: { hentikan: async (slot, id) => void dihentikan.push(`${slot}:${id}`) },
        timpa: {
          sumberDaya: SUMBER_DAYA_LONGGAR,
          unit: { daftarUnitAktif: async () => [`seneschal-sesi-plan@${UUID_A}.service`] },
          kirimCairn: (async () => []) as Apa,
        },
      })(k, kred, { env: ENV, catat: () => {} })(st);
      await (r.siklus as Apa).langkah();
      expect(dihentikan).toEqual([`plan:${UUID_A}`]);
      expect(st.daftarAuditKuota(20).find((a) => a.kejadian === "henti_plafon")).toMatchObject({
        jumlah: 1, // perencana nyata dihitung; hanya sesi probe yang dikecualikan
        gagal: 0,
      });
    } finally {
      st.tutup();
    }
  });

  it("pemantau kuota berjalan di timer SENDIRI ~60 dtk (terpisah dari interval siklus), berhenti saat server dihentikan", async () => {
    const l = lingkungan(["pwa"]);
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    let dibaca = 0;
    try {
      const r = await perakitanProduksi({
        ...l,
        bacaKuota: () => {
          dibaca++;
          return {
            utilisasi: 0.1,
            resetsAt: Math.floor(Date.now() / 1000) + 86_400,
            status: null,
            dibaca: Date.now(),
          };
        },
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
      })(k, kred, { env: ENV, catat: () => {} })(st);
      // `Date` TIDAK dipalsukan: cache 60 dtk tak pernah kedaluwarsa, jadi hanya baca paksa yang menambah hitungan.
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const henti = await (r.mulaiServer as () => Promise<() => Promise<void>>)();
      expect(dibaca).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(dibaca).toBe(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(dibaca).toBe(2);
      await henti();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(dibaca).toBe(2); // timer dibersihkan
    } finally {
      vi.useRealTimers();
      st.tutup();
    }
  });

  it("sapuan pohon lewat perakitan: unit aktif, sesi berjalan, slot yang dipegang sesi bersiap, dan plan saat probe berjalan TIDAK disentuh; sisanya diakhiri", async () => {
    const l = lingkungan(["pwa"]);
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    const idBaru = () => randomUUID();
    const tua = new Date(Date.now() - 48 * 3_600_000);
    const pohon = (slot: string) => {
      const id = idBaru();
      mkdirSync(join(l.spool, "sesi", id, "masuk"), { recursive: true });
      mkdirSync(join(l.spool, "akar", slot, id), { recursive: true });
      utimesSync(join(l.spool, "sesi", id), tua, tua);
      return id;
    };
    const dgnUnit = pohon("p1");
    const berjalan = pohon("rev");
    const slotBersiap = pohon("rev"); // sesi lain di slot yang dipegang `berjalan`
    const diPlan = pohon("plan");
    const bebas = pohon("p2");
    const start: string[] = [];
    let lepasProbe: () => void = () => {};
    const probeTahan = new Promise<void>((r) => {
      lepasProbe = r;
    });
    let probeMulai = false;
    const kosongkanSetelahStart = (a: readonly string[]) => {
      const unit = a.at(-1) as string;
      const id = /@(.+)\.service$/.exec(unit)?.[1] as string;
      start.push(unit);
      rmSync(join(l.spool, "sesi", id), { recursive: true, force: true });
    };
    try {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const r = await perakitanProduksi({
        ...l,
        intervalSapuPohonMs: 1000,
        systemctlPohon: async (a) => {
          if (a[0] === "list-units")
            return {
              kode: 0,
              stdout: `seneschal-sesi-p1@${dgnUnit}.service loaded active running x\n`,
            };
          if (a.includes("start")) {
            kosongkanSetelahStart(a);
            return { kode: 0, stdout: "" };
          }
          return { kode: 3, stdout: "inactive\n" };
        },
        bacaKuota: () => ({
          utilisasi: 0.1,
          resetsAt: Math.floor(Date.now() / 1000) + 86_400,
          status: null,
          dibaca: Date.now() - 3_600_000,
        }),
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
        peluncurProbe: {
          jalankan: async () => {
            probeMulai = true;
            await probeTahan;
            return { jenis: "keluar", kode: 0, sinyal: null };
          },
        },
        timpa: { unit: { daftarUnitAktif: async () => [] }, kirimCairn: (async () => []) as Apa },
      })(k, kred, { env: ENV, catat: () => {} })(st);
      // Sesi berjalan di slot rev (terdaftar di siklus, belum punya unit).
      (r.siklus as Apa).jalan.set("T-9", {
        slot: "rev",
        sesi: berjalan,
        jenis: "reviewer",
        janji: Promise.resolve(),
        batal: new AbortController(),
      });
      new PenghitungHarian(status, 7).reset();
      new KendaliJeda(status).lanjut();
      // Probe berjalan (diblok): slot plan dipegang.
      const gerbang = (r.siklus as Apa).k.kuota.gerbangMulai() as Promise<unknown>;
      await vi.waitFor(() => expect(probeMulai).toBe(true), { timeout: 5000 });
      const henti = await (r.mulaiServer as () => Promise<() => Promise<void>>)();
      await vi.advanceTimersByTimeAsync(1500);
      await vi.waitFor(() => expect(start.length).toBeGreaterThan(0), { timeout: 5000 });
      expect(start).toEqual([`seneschal-sesi-p2@${bebas}.service`]);
      for (const id of [dgnUnit, berjalan, slotBersiap, diPlan])
        expect(existsSync(join(l.spool, "sesi", id))).toBe(true);
      await henti();
      lepasProbe();
      await gerbang;
    } finally {
      lepasProbe();
      vi.useRealTimers();
      st.tutup();
    }
  });

  it("user seneschal-egress wajib ada di passwd (penulis bacaan kuota): tanpa itu PERAKITAN_TIDAK_LENGKAP", async () => {
    const l = lingkungan(["passwd/egress"]);
    const status = dirSementara();
    const a = io({ ...ENV, CREDENTIALS_DIRECTORY: dirKredensial() });
    expect(
      await jalankanDaemonCli(["--status-dir", status], a.io, perakitanProduksi(l), {
        proses: prosesPalsu,
        awalanKredensial: "/",
      }),
    ).toBe(1);
    expect(a.log.at(-1)).toMatchObject({ kode_galat: "PERAKITAN_TIDAK_LENGKAP" });
  });

  it("PWA (PR-3): socket <dirPwa>/pwa.sock 0660, uid PWA dari passwd; henti_paksa slot = jeda tercatat lalu batalkan", async () => {
    const l = lingkungan();
    const status = dirSementara();
    // Pilot T-4: PR/head task berasal dari alur daemon (Cairn tanpa MC2 tak membawa `pr`/`head_sha`).
    const H = "d".repeat(40);
    const st0 = await bukaStatusDaemon({ dir: status });
    st0.mulaiAlur("T-9", "adamramadhn/seneschal-oss");
    st0.terapkanAlur("T-9", { jenis: "pr", pr: 124, head: H });
    st0.tutup();
    const henti = new AbortController();
    const a = io({ ...ENV, CREDENTIALS_DIRECTORY: dirKredensial() }, henti.signal);
    const peer = new PeerPalsu({
      uid: UID_PWA,
      pid: 9,
      cgroup: "0::/system.slice/hermes-client.service\n",
    });
    const catatan: Apa[] = [];
    const jalan = jalankanDaemonCli(
      ["--status-dir", status],
      a.io,
      perakitanProduksi({
        ...l,
        peer,
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
        timpa: {
          sumberDaya: SUMBER_DAYA_LONGGAR,
          unit: { daftarUnitAktif: async () => [] },
          catat: (k) => void catatan.push(k),
        },
      }),
      { proses: prosesPalsu, awalanKredensial: "/" },
    );
    const sock = join(l.dirPwa, "pwa.sock");
    try {
      expect(await tungguHingga(() => existsSync(sock), 10_000)).toBe(true);
      expect(statSync(sock).mode & 0o777).toBe(0o660);
      const k = await Klien.hubung(sock);
      k.kirim({ v: 2, id: "t-2", op: "tugas" });
      expect(await k.baca()).toMatchObject({
        v: 2,
        id: "t-2",
        ok: true,
        hasil: {
          tugas: [{ task: "T-9", pr: 124, head: H, repo: "adamramadhn/seneschal-oss", putaran: 0 }],
        },
      });
      k.kirim({ v: 1, id: "t-1", op: "tugas" });
      const v1 = (await k.baca()) as Apa;
      expect(v1).toMatchObject({ v: 1, id: "t-1", ok: true });
      expect(v1.hasil.tugas[0]).toMatchObject({ task: "T-9", pr: 124, head: H });
      expect(Object.keys(v1.hasil.tugas[0]).sort()).toEqual(
        ["diperbarui", "head", "pr", "slot", "status", "task"].sort(),
      );
      k.kirim({ v: 1, id: "r-1", op: "lanjut" });
      expect(await k.baca()).toMatchObject({
        id: "r-1",
        ok: true,
        hasil: { jeda: { terjeda: false } },
      });
      k.kirim({ v: 1, id: "r-2", op: "henti_paksa", arg: { slot: "p1" } });
      expect(await k.baca()).toMatchObject({
        id: "r-2",
        ok: true,
        hasil: { jeda: { terjeda: true, sebab: "DIJEDA" } },
      });
      k.tutup();
      // uid lain ditolak.
      peer.info = { uid: UID_PWA + 1, pid: 9, cgroup: "0::/x\n" };
      const asing = await Klien.hubung(sock);
      asing.kirim({ v: 1, id: "r-3", op: "status" });
      expect(await asing.baca()).toMatchObject({ ok: false, galat: "PEER_DITOLAK" });
      asing.tutup();
    } finally {
      henti.abort();
    }
    expect(await jalan).toBe(0);
    expect(existsSync(sock)).toBe(false);
    expect(JSON.stringify(catatan)).not.toContain("RAHASIA-");
  }, 30_000);

  it("S1 #113: henti_paksa <slot> lewat socket PWA → jeda tercatat LALU SiklusDaemon.batalkanSesi membatalkan sesi berjalan", async () => {
    const l = lingkungan();
    const status = dirSementara();
    const st0 = await bukaStatusDaemon({ dir: status });
    st0.mulaiAlur("T-5", "adamramadhn/seneschal-oss");
    st0.tutup();
    new PenghitungHarian(status, 7).reset();
    new KendaliJeda(status).lanjut();
    const henti = new AbortController();
    const catatan: Apa[] = [];
    // Sesudah sesi T-5 dimulai, data Cairn sesi itu DITAHAN: sesi tetap berjalan sampai dilepas tes.
    let lepas: () => void = () => {};
    const ditahan = new Promise<void>((r) => {
      lepas = r;
    });
    const kirimCairn = async (_m: string, j: string) => {
      if (j === "/ledger/tasks/T-5" && catatan.some((k) => k.kejadian === "sesi_mulai"))
        await ditahan;
      if (j === "/ledger/tasks/T-5")
        return { id: "T-5", project: "PRJ-1", status: "build", repo: ENV.SENESCHAL_REPO };
      return [];
    };
    const peer = new PeerPalsu({ uid: UID_PWA, pid: 9, cgroup: "0::/x\n" });
    const a = io({ ...ENV, CREDENTIALS_DIRECTORY: dirKredensial() }, henti.signal);
    const jalan = jalankanDaemonCli(
      ["--status-dir", status],
      a.io,
      perakitanProduksi({
        ...l,
        peer,
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
        timpa: {
          sumberDaya: SUMBER_DAYA_LONGGAR,
          unit: { daftarUnitAktif: async () => [] },
          kirimCairn: kirimCairn as Apa,
          catat: (k) => void catatan.push(k),
        },
      }),
      { proses: prosesPalsu, awalanKredensial: "/" },
    );
    const sock = join(l.dirPwa, "pwa.sock");
    try {
      expect(
        await tungguHingga(() => catatan.some((k) => k.kejadian === "sesi_mulai"), 10_000),
      ).toBe(true);
      const mulai = catatan.find((k) => k.kejadian === "sesi_mulai");
      expect(mulai).toMatchObject({ kunci: "T-5", jenis: "pekerja" });
      expect(await tungguHingga(() => existsSync(sock), 10_000)).toBe(true);
      const k = await Klien.hubung(sock);
      k.kirim({ v: 1, id: "r-1", op: "henti_paksa", arg: { slot: mulai.slot } });
      expect(await k.baca()).toMatchObject({ ok: true, hasil: { jeda: { terjeda: true } } });
      k.tutup();
      expect(catatan).toContainEqual({
        kejadian: "sesi_dibatalkan",
        target: mulai.slot,
        jumlah: 1,
      });
      expect(JSON.parse(readFileSync(join(status, "jeda.json"), "utf8"))).toMatchObject({
        terjeda: true,
      });
    } finally {
      lepas();
      henti.abort();
    }
    expect(await jalan).toBe(0);
  }, 30_000);

  it("S2 #113: server PWA gagal menyala → jembatan yang sudah menyala dihentikan, galat diteruskan (keluar non-nol)", async () => {
    const l = lingkungan();
    const status = dirSementara();
    chmodSync(l.dirPwa, 0o500); // socket PWA tak bisa dibuat (EACCES)
    const a = io({ ...ENV, CREDENTIALS_DIRECTORY: dirKredensial() });
    let socketJembatan = false;
    try {
      const kode = await jalankanDaemonCli(
        ["--status-dir", status],
        a.io,
        perakitanProduksi({
          ...l,
          peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
          timpa: {
            sumberDaya: SUMBER_DAYA_LONGGAR,
            unit: { daftarUnitAktif: async () => [] },
            catat: () => {
              socketJembatan ||= existsSync(join(l.dirJembatan, "p1", "sock"));
            },
          },
        }),
        { proses: prosesPalsu, awalanKredensial: "/" },
      );
      expect(kode).not.toBe(0);
    } finally {
      chmodSync(l.dirPwa, 0o700);
    }
    for (const s of SLOT) expect(existsSync(join(l.dirJembatan, s, "sock"))).toBe(false);
    expect(existsSync(join(l.dirPwa, "pwa.sock"))).toBe(false);
    expect(socketJembatan).toBe(false); // timer tak pernah jalan: start gagal di langkah 5
    // Galat EACCES listen PWA diteruskan ke titik masuk (bukan ditelan): daemon_gagal, tanpa server/timer.
    expect(a.log.at(-1)).toMatchObject({ kejadian: "daemon_gagal" });
  });

  it("S4 #112: setelahSesi siklus produksi = JembatanSlot.cabut (kapabilitas sesi dicabut sesudah sesi)", async () => {
    const l = lingkungan();
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    let j: JembatanSlot | undefined;
    const st = await bukaStatusDaemon({ dir: status });
    try {
      const r = await perakitanProduksi({
        ...l,
        amatiJembatan: (x) => {
          j = x;
        },
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
      })(k, kred, { env: ENV, catat: () => {} })(st);
      const masuk = join(l.spool, "sesi", UUID, "masuk");
      mkdirSync(masuk, { recursive: true });
      const kap = j?.registri.terbitkan({
        dirSpool: masuk,
        slot: "p1",
        sesi: UUID,
        uid: 2101,
        task: "T-5",
        project: "PRJ-1",
        ttlMs: 60_000,
      });
      expect(j?.registri.berlakuId(kap?.id as string)).toBe(true);
      (r.siklus as Apa).k.setelahSesi("p1", UUID);
      expect(j?.registri.berlakuId(kap?.id as string)).toBe(false);
      expect(existsSync(kap?.path as string)).toBe(false);
    } finally {
      st.tutup();
    }
  });

  it("pohon sesi: peluncur disuntik tanpa systemctlPohon → hook akhir pohon tak dipasang (tes tak menyentuh systemctl host)", async () => {
    const l = lingkungan();
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    try {
      const r = await perakitanProduksi({
        ...l,
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
      })(k, kred, { env: ENV, catat: () => {} })(st);
      expect((r.siklus as Apa).k.akhiriPohon).toBeUndefined();
    } finally {
      st.tutup();
    }
  });

  it("pohon sesi: hook produksi mengakhiri pohon sesi SELESAI lewat masuk/akhir + start; sesi belum selesai tak disentuh", async () => {
    const l = lingkungan();
    const status = dirSementara();
    const k = uraiKonfigDaemon(["--status-dir", status], ENV);
    const kred = {
      github: "RAHASIA-gh-0123456789",
      cairnAgent: "RAHASIA-ag-0123456789",
      cairnSystem: "RAHASIA-sy-0123456789",
    };
    const st = await bukaStatusDaemon({ dir: status });
    const sesiLain = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
    const argv: string[][] = [];
    const log: Record<string, unknown>[] = [];
    try {
      const r = await perakitanProduksi({
        ...l,
        peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "UJI" }) }),
        systemctlPohon: async (a) => {
          argv.push([...a]);
          if (a.includes("start"))
            rmSync(join(l.spool, "sesi", UUID), { recursive: true, force: true });
          return {
            kode: a[0] === "is-active" ? 3 : 0,
            stdout: a[0] === "is-active" ? "inactive\n" : "",
          };
        },
      })(k, kred, { env: ENV, catat: (x) => void log.push(x) })(st);
      for (const id of [UUID, sesiLain]) {
        mkdirSync(join(l.spool, "sesi", id, "masuk"), { recursive: true });
        mkdirSync(join(l.spool, "akar", "p1", id), { recursive: true }); // pernah dikunci pra
        st.mulaiSesi({ sesi: id, task: "T-5", jenis: "pekerja", slot: "p1", putaran: 0 });
      }
      st.selesaiSesi(UUID, "SELESAI");
      await (r.siklus as Apa).k.akhiriPohon("p1", UUID);
      await (r.siklus as Apa).k.akhiriPohon("p1", sesiLain); // belum selesai menurut status
      const start = argv.filter((a) => a.includes("start"));
      expect(start).toEqual([
        ["--no-ask-password", "start", "--", `seneschal-sesi-p1@${UUID}.service`],
      ]);
      expect(existsSync(join(l.spool, "sesi", UUID))).toBe(false);
      expect(existsSync(join(l.spool, "sesi", sesiLain, "masuk"))).toBe(true);
      expect(log).toContainEqual(
        expect.objectContaining({
          kejadian: "pohon_sesi_diakhiri",
          sumber: "setelah_sesi",
          sesi: UUID,
          hasil: "diakhiri",
        }),
      );
    } finally {
      st.tutup();
    }
  });

  it("daemon tak pernah membaca /etc/seneschal-sesi (token OAuth sesi milik egress): tak ada di kode", () => {
    const src = join(import.meta.dirname, "..", "src");
    const berkas = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? berkas(join(d, e.name)) : e.name.endsWith(".ts") ? [join(d, e.name)] : [],
      );
    for (const f of berkas(src)) {
      const kode = readFileSync(f, "utf8")
        .split("\n")
        .filter((b) => !/^\s*(\*|\/\/|\/\*)/.test(b))
        .join("\n");
      expect([f, kode.includes("/etc/seneschal-sesi")]).toEqual([f, false]);
    }
  });
});
