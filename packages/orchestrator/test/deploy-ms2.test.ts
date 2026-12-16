import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dirSementara } from "./deploy-helpers.js";

/** Runbook MS2 (`deploy/ms2/`): logika non-sepele yang dipanggil blok README, dites tanpa root. */
const DEPLOY = join(import.meta.dirname, "../../../deploy");
const FUNGSI = join(DEPLOY, "ms2/fungsi.sh");
const PASANG = join(DEPLOY, "ms2/pasang.sh");
const tmp = dirSementara();
const server: net.Server[] = [];
afterAll(() => {
  for (const s of server) s.close();
  tmp.bersihkan();
});

function fn(skrip: string, env: Record<string, string> = {}, input?: string) {
  const r = spawnSync("sh", ["-c", `set -eu; . "$1"; ${skrip}`, "sh", FUNGSI], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    input,
    timeout: 30_000,
  });
  return { status: r.status, out: r.stdout + r.stderr };
}
let n = 0;
function berkas(isi: string) {
  const f = join(tmp.akar, `f${n++}`);
  writeFileSync(f, isi);
  return f;
}
function stub(nama: string, isi: string) {
  const d = join(tmp.akar, "bin");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, nama), `#!/bin/sh\n${isi}\n`);
  chmodSync(join(d, nama), 0o755);
  return d;
}

describe("ms2: sintaks", () => {
  it.each(["ms2/pasang.sh", "ms2/fungsi.sh", "spool/siapkan-spool.sh"])("%s: sh -n", (s) => {
    execFileSync("sh", ["-n", join(DEPLOY, s)]);
  });
  it("KP-14: fungsi.sh (validator cek_repo_lain) tetap sh POSIX tanpa bashisme", () => {
    execFileSync("sh", ["-n", join(DEPLOY, "ms2/fungsi.sh")]);
    expect(readFileSync(join(DEPLOY, "ms2/fungsi.sh"), "utf8")).not.toMatch(/\[\[|\$\{[a-z_]+\/\//);
  });
});

describe("ms2: token (W1, isi tak pernah dicetak)", () => {
  const T = `sk-ant-oat01-${"aB3_-".repeat(18)}`;
  it.each([
    ["satu newline akhir", `${T}\n`, 0],
    ["tanpa newline", T, 0],
    ["dua newline", `${T}\n\n`, 99],
    ["spasi akhir", `${T} \n`, 99],
    ["baris lain", `${T}\nx\n`, 99],
    ["prefiks lain", `x${T}\n`, 99],
    ["terlalu pendek", "sk-ant-oat01-abc\n", 99],
    ["terlalu panjang", `sk-ant-oat01-${"a".repeat(401)}\n`, 99],
  ])("OAuth %s", (_n, isi, kode) => {
    const r = fn('cek_oauth "$F"', { F: berkas(isi) });
    expect(r.status).toBe(kode);
    if (kode) {
      expect(r.out).toBe(
        "GAGAL: format token OAuth tak dikenal — jangan tampilkan isinya, laporkan ke pemilik\n",
      );
    }
    expect(r.out).not.toContain("sk-ant");
    expect(r.out).not.toMatch(/SyntaxError|Traceback/);
  });
  it("GitHub: fine-grained github_pat_ satu baris; lainnya gagal tanpa isi", () => {
    const g = `github_pat_${"A1_".repeat(30)}`;
    expect(fn('cek_github "$F"', { F: berkas(`${g}\n`) }).status).toBe(0);
    for (const isi of [`ghp_${"a".repeat(36)}\n`, `${g} x\n`, `${g}\n\n`]) {
      const r = fn('cek_github "$F"', { F: berkas(isi) });
      expect(r.status).toBe(99);
      expect(r.out).toMatch(/^GAGAL: format token GitHub tak dikenal/);
      expect(r.out).not.toContain("github_pat_A");
    }
  });
  it("gh_kode: token lewat env (bukan argv), kode HTTP dari pesan gh; config gh sementara", () => {
    const log = join(tmp.akar, "gh.log");
    const bin = stub(
      "gh",
      `printf '%s|%s|%s\\n' "$GH_TOKEN" "$GH_CONFIG_DIR" "$*" >>"${log}"
case "$*" in *repo-lain*) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;; *rusak*) echo "jaringan" >&2; exit 1 ;; esac`,
    );
    const env = { PATH: `${bin}:${process.env.PATH}`, F: berkas("github_pat_RAHASIA\n") };
    expect(fn('gh_kode "$F" repos/a/seneschal', env).out).toBe("200\n");
    expect(fn('gh_kode "$F" repos/contoh-pemilik/repo-lain', env).out).toBe("404\n");
    expect(fn('gh_kode "$F" repos/a/rusak', env).out).toBe("galat\n");
    const baris = readFileSync(log, "utf8").trim().split("\n");
    for (const b of baris) {
      const [tok, cfg, argv] = b.split("|");
      expect(tok).toBe("github_pat_RAHASIA");
      expect(cfg).toMatch(/^\/.+/);
      expect(argv).not.toContain("RAHASIA");
    }
  });
});

describe("ms2: repo privat lain lewat env SENESCHAL_CEK_REPO_LAIN (cek 404 token GitHub)", () => {
  const LAIN = "contoh-pemilik/repo-lain";
  /** cek_izin_github hidup di pasang.sh (bukan fungsi.sh): diekstrak apa adanya lalu dijalankan dengan stub gh. */
  const izin = (env: Record<string, string>, bin: string) => {
    const bersih: NodeJS.ProcessEnv = {
      ...process.env,
      ...env,
      PATH: `${bin}:${process.env.PATH}`,
    };
    if (!("SENESCHAL_CEK_REPO_LAIN" in env)) delete bersih.SENESCHAL_CEK_REPO_LAIN;
    const r = spawnSync(
      "sh",
      [
        "-c",
        'set -eu; . "$1"; eval "$(sed -n \'/^cek_izin_github() {/,/^}/p\' "$2")"; cek_izin_github "$F"',
        "sh",
        FUNGSI,
        PASANG,
      ],
      { encoding: "utf8", env: bersih, timeout: 30_000 },
    );
    return { status: r.status, out: r.stdout + r.stderr };
  };
  it("env kosong atau tak disetel → GAGAL jelas tanpa nilai bawaan", () => {
    for (const env of [{ SENESCHAL_CEK_REPO_LAIN: "" }, {}] as Record<string, string>[]) {
      const r = fn("cek_repo_lain", env);
      expect(r.status).toBe(99);
      expect(r.out).toMatch(/^GAGAL: env SENESCHAL_CEK_REPO_LAIN kosong/);
    }
  });
  it.each([
    ["KP-13", "tanpa-garis-miring"],
    ["KP-13", "/repo"],
    ["KP-13", "pemilik/"],
    ["KP-13", "a/b/c"],
    ["KP-13", "pem ilik/repo"],
    ["KP-13", "pemilik/re po"],
    ["KP-13", "pem_ilik/repo"],
    ["KP-13", "pemilik/repo;ls"],
    ["KP-13", "pemilik/$(id)"],
    ["KP-13", "pemilik/repo\nlain/baris"],
    ["KP-1", `${"a".repeat(40)}/repo`], // owner 40 karakter
    ["KP-3", "-pemilik/repo"], // owner berawalan -
    ["KP-4", "pemilik-/repo"], // owner berakhiran -
    ["KP-5", "pem--ilik/repo"], // owner memuat --
    ["KP-7", `a/${"r".repeat(101)}`], // nama repo 101 karakter
    ["KP-9", "pemilik/."], // nama repo .
    ["KP-10", "pemilik/.."], // nama repo ..
  ])("%s: format tidak valid %j → GAGAL tanpa mencetak nilainya (KP-12, KP-15)", (_kp, v) => {
    const r = fn("cek_repo_lain", { SENESCHAL_CEK_REPO_LAIN: v });
    expect(r.status).toBe(99);
    expect(r.out).toMatch(/^GAGAL: SENESCHAL_CEK_REPO_LAIN bukan format owner\/nama/);
    expect(r.out).not.toContain(v);
  });
  it.each([
    ["KP-13", LAIN],
    ["KP-13", "A-1/x.y_z-9"],
    ["KP-11", "a/.hidden"], // diawali titik tetapi bukan . atau ..
    ["KP-11", "a/..."],
    ["KP-6", "a/repo"], // owner satu karakter
    ["KP-2", `${"a".repeat(39)}/repo`], // owner tepat 39 karakter
    ["KP-8", `a/${"r".repeat(100)}`], // nama repo tepat 100 karakter
  ])("%s: format valid %s lolos (KP-15)", (_kp, v) => {
    const r = fn("cek_repo_lain", { SENESCHAL_CEK_REPO_LAIN: v });
    expect(r.status).toBe(0);
    expect(r.out).toBe("");
  });
  it("cek_izin_github: env kosong/tak valid → GAGAL sebelum gh dipanggil", () => {
    const log = join(tmp.akar, "gh-valid.log");
    const bin = stub("gh", `echo "$*" >>"${log}"; exit 0`);
    const f = berkas("github_pat_X\n");
    for (const env of [{}, { SENESCHAL_CEK_REPO_LAIN: "bukan format" }] as Record<
      string,
      string
    >[]) {
      const r = izin({ ...env, F: f, SHA: "a".repeat(40) }, bin);
      expect(r.status).toBe(99);
      expect(r.out).toMatch(
        /^GAGAL: (env SENESCHAL_CEK_REPO_LAIN kosong|SENESCHAL_CEK_REPO_LAIN bukan format)/,
      );
    }
    expect(existsSync(log)).toBe(false);
  });
  it("cek_izin_github: env valid → panggilan 404 memakai nilai env; 200 di sana → GAGAL tanpa nama", () => {
    const log = join(tmp.akar, "gh-env.log");
    const bin = stub(
      "gh",
      `echo "$*" >>"${log}"
case "$*" in *${LAIN}*) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;; esac`,
    );
    const env = { F: berkas("github_pat_X\n"), SHA: "a".repeat(40), SENESCHAL_CEK_REPO_LAIN: LAIN };
    const r = izin(env, bin);
    expect(r.status).toBe(0);
    const baris = readFileSync(log, "utf8").trim().split("\n");
    expect(baris.at(-1)).toContain(`repos/${LAIN}`);
    expect(baris.filter((b) => b.includes(LAIN))).toHaveLength(1);
    expect(baris.filter((b) => !b.includes(LAIN))).toHaveLength(10);
    // Cek 200 hanya ke repo -oss (lima jalur tiap repo), tak pernah ke nama lama.
    const dasar = baris.filter((b) => !b.includes(LAIN));
    for (const r of ["seneschal-oss", "hermes-client-oss"])
      expect(dasar.filter((b) => b.includes(`repos/adamramadhn/${r}`))).toHaveLength(5);
    expect(
      dasar.filter((b) => /repos\/adamramadhn\/(seneschal|hermes-client)([/?\s]|$)/.test(b)),
    ).toEqual([]);
    // Repo lain terjangkau (200) → GAGAL; pesan tidak menyebut nama dari env.
    const bin2 = stub("gh", "exit 0");
    const r2 = izin(env, bin2);
    expect(r2.status).toBe(99);
    expect(r2.out).toMatch(
      /^GAGAL: token GitHub menjangkau repo di luar seneschal-oss\/hermes-client-oss/,
    );
    expect(r2.out).not.toContain(LAIN);
  });
});

describe("ms2: apt, ruang spool, jalur biner", () => {
  it("apt -s: pasang baru lolos; Remv atau upgrade paket terpasang → GAGAL", () => {
    const baru = "Inst tini (0.19.0-1 Ubuntu:24.04/noble [arm64])\nConf tini (0.19.0-1)\n";
    expect(fn("cek_apt_simulasi", {}, baru).status).toBe(0);
    const remv = `${baru}Remv systemd-oomd [255.4]\n`;
    const r1 = fn("cek_apt_simulasi", {}, remv);
    expect(r1.status).toBe(99);
    expect(r1.out).toMatch(/^GAGAL: apt akan menghapus paket: Remv systemd-oomd/);
    const up = `Inst libc6 [2.39-0ubuntu8] (2.39-0ubuntu9 Ubuntu:24.04/noble-updates [arm64])\n${baru}`;
    expect(fn("cek_apt_simulasi", {}, up).out).toMatch(
      /^GAGAL: apt akan meng-upgrade paket terpasang: Inst libc6/,
    );
  });
  it("ruang spool: n GiB <= avail - 20% size", () => {
    const G = 1073741824;
    expect(fn(`cek_ruang_spool 60 ${100 * G} ${200 * G}`).status).toBe(0);
    const r = fn(`cek_ruang_spool 61 ${100 * G} ${200 * G}`);
    expect(r.status).toBe(99);
    expect(r.out).toMatch(
      /^GAGAL: spool 61G tidak muat: tersedia 100G, wajib sisa 20% root fs \(40G\); pilih <n> <= 60/,
    );
    expect(fn(`cek_ruang_spool x ${G} ${G}`).status).toBe(99);
  });
  it("jalur biner: setiap komponen o+rx tanpa tulis g/o (umask 077 → 0700 ditolak)", () => {
    const akar = join(tmp.akar, "jalur");
    const bin = join(akar, "claude/bin");
    mkdirSync(bin, { recursive: true });
    for (const d of [akar, join(akar, "claude"), bin]) chmodSync(d, 0o755);
    writeFileSync(join(bin, "claude"), "x");
    chmodSync(join(bin, "claude"), 0o755);
    const env = {
      PEMILIK_UID: String(process.getuid?.()),
      AKAR_JALUR: akar,
      F: join(bin, "claude"),
    };
    expect(fn('cek_jalur_terbuka "$F"', env).status).toBe(0);
    chmodSync(join(akar, "claude"), 0o700);
    expect(fn('cek_jalur_terbuka "$F"', env).out).toMatch(/^GAGAL: .*\/claude mode 700/);
    chmodSync(join(akar, "claude"), 0o775);
    expect(fn('cek_jalur_terbuka "$F"', env).status).toBe(99);
    chmodSync(join(akar, "claude"), 0o755);
    expect(fn('cek_jalur_terbuka "$F"', { ...env, PEMILIK_UID: "12345" }).out).toMatch(
      /bukan milik uid 12345/,
    );
  });
});

describe("ms2: tunggu socket egress (W2)", () => {
  const dir = join(tmp.akar, "egress");
  const SLOT = ["p1", "p2", "rev", "plan"];
  async function socketSemua() {
    for (const s of SLOT) {
      mkdirSync(join(dir, s), { recursive: true });
      const srv = net.createServer();
      await new Promise<void>((ok) => srv.listen(join(dir, s, "api.sock"), ok));
      server.push(srv);
    }
  }
  const sekarang = () => Math.floor(Date.now() / 1000);
  function jalankan(mulai: number, pidStub: string, pid0: string, aktif = true) {
    const bin = stub(
      "systemctl",
      `case "$*" in *MainPID*) echo ${pidStub} ;; *is-active*) exit ${aktif ? 0 : 3} ;; esac`,
    );
    stub("journalctl", "echo log-egress");
    return fn(`tunggu_egress ${mulai} ${pid0}`, {
      PATH: `${bin}:${process.env.PATH}`,
      EGRESS_DIR: dir,
      TUNGGU_DTK: "1",
      JEDA_DTK: "0",
    });
  }
  it("empat socket baru + MainPID tetap → siap; PID baru, PID 0, atau tak aktif → GAGAL", async () => {
    await socketSemua();
    // Bukan NRestarts: start manual setelah stop penuh mereset NRestarts (GAGAL palsu saat tahap 7 diulang).
    expect(jalankan(sekarang() - 5, "4242", "4242").status).toBe(0);
    const r = jalankan(sekarang() - 5, "4243", "4242");
    expect(r.status).toBe(99);
    expect(r.out).toContain("log-egress");
    expect(r.out).toMatch(
      /GAGAL: egress tidak siap: unit tak aktif atau restart sendiri \(MainPID 4242 -> 4243\)/,
    );
    expect(jalankan(sekarang() - 5, "0", "0").status).toBe(99);
    expect(jalankan(sekarang() - 5, "4242", "4242", false).status).toBe(99);
  });
  it("socket basi (mtime sebelum restart) → GAGAL dengan log, bukan lolos", () => {
    const lama = sekarang() - 600;
    utimesSync(join(dir, "rev", "api.sock"), lama, lama);
    const r = jalankan(sekarang() - 5, "4242", "4242");
    expect(r.status).toBe(99);
    expect(r.out).toContain("log-egress");
    expect(r.out).toMatch(/GAGAL: egress tidak siap: empat api.sock baru tak muncul dalam 1 dtk/);
  }, 20_000);
});

describe("ms2: kepemilikan checkout dan git aman (W1 r2)", () => {
  it("cek_dir_root: milik uid lain, tulis g/o, atau symlink → GAGAL", () => {
    const d = join(tmp.akar, "milik");
    mkdirSync(d);
    chmodSync(d, 0o755);
    const uid = String(process.getuid?.());
    expect(fn('cek_dir_root "$D"', { D: d, PEMILIK_UID: uid }).status).toBe(0);
    expect(fn('cek_dir_root "$D"', { D: d, PEMILIK_UID: "0" }).out).toMatch(/harus milik uid 0/);
    chmodSync(d, 0o775);
    expect(fn('cek_dir_root "$D"', { D: d, PEMILIK_UID: uid }).status).toBe(99);
    chmodSync(d, 0o755);
    symlinkSync(d, `${d}-l`);
    expect(fn('cek_dir_root "$D"', { D: `${d}-l`, PEMILIK_UID: uid }).out).toMatch(/symlink/);
  });
  it("git_aman: safe.directory dikosongkan, tanpa fsmonitor/hook, -C checkout", () => {
    const log = join(tmp.akar, "git.log");
    const bin = stub("git", `printf '%s\\n' "$*" >"${log}"`);
    fn("git_aman status --porcelain", { PATH: `${bin}:${process.env.PATH}`, CO: "/co" });
    expect(readFileSync(log, "utf8").trim()).toBe(
      "-c safe.directory= -c core.fsmonitor= -c core.hooksPath=/dev/null -C /co status --porcelain",
    );
  });
});

describe("ms2: pasang.sh gagal-tertutup", () => {
  const pasang = (env: Record<string, string>, skrip: string, ...a: string[]) => {
    const r = spawnSync("sh", [skrip, ...a], {
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, ...env },
    });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  // Tata letak tahap 0 (B/co) berisi salinan skrip; milik user tes (bukan root) → harus ditolak.
  const B = join(tmp.akar, "b.acak");
  const CO = join(B, "co");
  mkdirSync(join(CO, "deploy/ms2"), { recursive: true });
  for (const f of ["pasang.sh", "fungsi.sh"]) {
    writeFileSync(join(CO, "deploy/ms2", f), readFileSync(join(DEPLOY, "ms2", f)));
  }
  mkdirSync(join(CO, ".git"));
  for (const d of [B, CO, join(CO, ".git")]) chmodSync(d, 0o755);
  const skrip = join(CO, "deploy/ms2/pasang.sh");
  const envf = (b: string, co: string, ekstra = "") =>
    berkas(
      `TS='T'\nSHA='${"a".repeat(40)}'\nB='${b}'\nCO='${co}'\nIP_HARAP='192.0.2.1'\n${ekstra}`,
    );
  it("berkas variabel hilang atau tahap tak dikenal → GAGAL eksplisit", () => {
    expect(pasang({}, skrip, "/tidak/ada.env", "1").out).toMatch(/^GAGAL: berkas variabel/);
    expect(pasang({}, skrip, envf(B, CO), "13").out).toMatch(/^GAGAL: tahap '13' tidak dikenal/);
  });
  it("skrip bukan dari B/co di berkas variabel → GAGAL", () => {
    expect(pasang({}, skrip, envf(B, "/x"), "1").out).toMatch(
      /^GAGAL: skrip dijalankan dari .*, bukan checkout/,
    );
    expect(pasang({}, skrip, envf("/lain", CO), "1").out).toMatch(/^GAGAL: skrip dijalankan dari/);
  });
  it("checkout milik non-root → GAGAL sebelum git apa pun, walau env/berkas variabel menyetel kait tes", () => {
    const bin = stub("git", 'echo "git dipanggil" >&2; exit 1');
    const env = { PATH: `${bin}:${process.env.PATH}`, PEMILIK_UID: String(process.getuid?.()) };
    for (const e of [envf(B, CO), envf(B, CO, `PEMILIK_UID='${process.getuid?.()}'\n`)]) {
      const r = pasang(env, skrip, e, "1");
      expect(r.status).toBe(99);
      expect(r.out).toMatch(/^GAGAL: .*b\.acak harus milik uid 0 tanpa tulis g\/o/);
      expect(r.out).not.toContain("git dipanggil");
    }
  });
  it("keluar tak terduga karena set -e tetap mencetak GAGAL (trap EXIT)", () => {
    const r = pasang({}, skrip, envf(B, CO, "false\n"), "1");
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/GAGAL: tahap 1 berhenti tak terduga \(kode 1\)/);
  });
});

describe("ms2: salin_rahasia (--dari orkestrator, tanpa symlink)", () => {
  const uid = String(process.getuid?.());
  function siapkan(nama: string) {
    const d = join(tmp.akar, nama);
    mkdirSync(d);
    chmodSync(d, 0o700);
    writeFileSync(join(d, "oauth"), "isi-rahasia\n");
    chmodSync(join(d, "oauth"), 0o600);
    return d;
  }
  const salin = (d: string, u = uid) => {
    const t = join(tmp.akar, `tujuan-${n++}`);
    return { ...fn(`salin_rahasia "$D" oauth "$T" ${u}`, { D: d, T: t }), t };
  };
  it("direktori 0700 + berkas biasa 0600 milik uid → disalin 0600; sumber tak berubah", () => {
    const d = siapkan("rahasia-ok");
    const r = salin(d);
    expect(r.status).toBe(0);
    expect(readFileSync(r.t, "utf8")).toBe("isi-rahasia\n");
    expect(statSync(r.t).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(d, "oauth"), "utf8")).toBe("isi-rahasia\n");
    expect(r.out).toBe("");
  });
  it("symlink (berkas atau direktori), izin g/o, uid lain → GAGAL tanpa isi", () => {
    const d1 = siapkan("rahasia-l");
    const lain = berkas("rahasia-lain\n");
    chmodSync(lain, 0o600); // hanya O_NOFOLLOW yang menolaknya
    rmSync(join(d1, "oauth"));
    symlinkSync(lain, join(d1, "oauth"));
    const d2 = siapkan("rahasia-g");
    chmodSync(join(d2, "oauth"), 0o640);
    const d3 = siapkan("rahasia-d");
    chmodSync(d3, 0o755);
    const d4 = siapkan("rahasia-dl0");
    symlinkSync(d4, join(tmp.akar, "rahasia-dl"));
    for (const [d, u] of [
      [d1, uid],
      [d2, uid],
      [d3, uid],
      [join(tmp.akar, "rahasia-dl"), uid],
      [siapkan("rahasia-u"), "12345"],
    ] as const) {
      const r = salin(d, u);
      expect(r.status).toBe(99);
      expect(r.out).toMatch(/^GAGAL: sumber token .* tidak sah/);
      expect(r.out).not.toContain("rahasia-lain");
      expect(existsSync(r.t)).toBe(false);
    }
  });
});

describe("ms2: README memanggil skrip dengan blok lengkap", () => {
  const readme = readFileSync(join(DEPLOY, "README.md"), "utf8");
  const ms2 = readme.slice(
    readme.indexOf("## Urutan pemasangan MS2"),
    readme.indexOf("### Rollback"),
  );
  it("tahap 0..12: blok ( set -eu; umask 022 … ) dengan penutup TAHAP n OK terisi", () => {
    for (let t = 0; t <= 12; t++) {
      expect(ms2).toContain(`**Tahap ${t} — `);
      expect(ms2).toContain(`echo "TAHAP ${t} OK" | tee -a "/root/seneschal-ms2-$TS.tahap"`);
    }
    for (let t = 1; t <= 12; t++) {
      expect(ms2).toMatch(new RegExp(`sh "\\$CO/deploy/ms2/pasang.sh" "\\$E" ${t}( |\\n)`));
    }
    const blok = ms2.match(/```sh\n\(\nset -eu\numask 022\n/g) ?? [];
    expect(blok.length).toBe(16); // 13 tahap + varian --dari + ulang tahap 5 + blok pra-pembaruan
    // umask 077 hanya untuk berkas variabel tahap 0, tak pernah di kepala blok (induk 0700 → slot tak bisa exec).
    expect(ms2.match(/umask 077/g)?.length).toBe(1);
    expect(ms2).toContain("(umask 077 && printf");
    expect(ms2).not.toMatch(/python3 -/);
    expect(ms2).not.toMatch(/(^|[^r])\/tmp\/seneschal-ms2/);
    // Placeholder tak bisa jadi redireksi (<TS>) dan dijaga; checkout di mktemp milik root.
    const kode = (ms2.match(/```sh\n[\s\S]*?```/g) ?? []).join("\n");
    expect(kode).not.toMatch(/<TS>|<n>/);
    expect(
      kode.match(/case \$E in \*__\*\) echo "GAGAL: placeholder __TS__ belum diganti"/g)?.length,
    ).toBe(16); // + blok pra-pembaruan + blok hapus checkout percobaan gagal
    expect(kode.match(/\[ -r "\$E" \] \|\|/g)?.length).toBe(16);
    // Berkas variabel lama tanpa B → GAGAL jelas (bukan "parameter not set" dari set -u).
    expect(
      kode.match(/B=\$\{B:-\} CO=\$\{CO:-\}\n\[ -n "\$B" \] \|\| \{ echo "GAGAL: B kosong/g)
        ?.length,
    ).toBe(14);
    expect(kode).toContain('B=$(mktemp -d "/var/tmp/seneschal-ms2-$TS.XXXXXXXX")');
    // Pembaruan setelah MS2: blok pra-pembaruan gagal-tertutup (systemctl gagal ≠ kosong) dan tercatat.
    const pemb = readme.slice(
      readme.indexOf("### Pembaruan setelah MS2"),
      readme.indexOf("### Rollback\n"),
    );
    expect(pemb).toContain(
      "aktif=$(systemctl list-units --plain --no-legend 'seneschal-sesi-*@*' 'seneschal-kotak-*@*') ||",
    );
    expect(pemb).toContain(
      'echo "TAHAP pra-pembaruan OK" | tee -a "/root/seneschal-ms2-$TS.tahap"',
    );
    expect(pemb).toMatch(/tahap 0 → blok pra-pembaruan → 3 → 6 → 9 → 10 → 11 → 12/);
    const mh = readFileSync(join(DEPLOY, "matriks/matriks-host.sh"), "utf8");
    expect(mh).toMatch(
      /aktif=\$\(systemctl list-units [^\n]*\) \|\|\n {2}\{ echo "GAGAL: systemctl list-units" >&2; exit 2; \}/,
    );
    expect(mh).not.toMatch(/\[ -n "\$\(systemctl list-units/);
    expect(kode).toContain("-c safe.directory= -c core.fsmonitor= -c core.hooksPath=/dev/null");
    const rollback = readme.slice(
      readme.indexOf("### Rollback"),
      readme.indexOf("## Ringkasan MS2"),
    );
    expect(rollback).not.toMatch(/rm -rf \/var\/tmp\/seneschal-ms2-\*/);
  });
  it("tahap 4: sha256 dipaku; sha tujuan sebelum biner dijalankan; jalur diperiksa", () => {
    const sha = readFileSync(join(DEPLOY, "claude/claude-2.1.325.sha256"), "utf8");
    expect(sha).toMatch(/^[0-9a-f]{64} {2}claude\.exe\n$/);
    const t4 = readFileSync(PASANG, "utf8").split("\nt4() {")[1]?.split("\n}\n")[0] ?? "";
    const iTujuan = t4.indexOf('sha256sum <"$TUJUAN"');
    expect(t4.indexOf('sha256sum <"$SUMBER"')).toBeGreaterThan(-1);
    expect(iTujuan).toBeGreaterThan(t4.indexOf('sha256sum <"$SUMBER"'));
    expect(t4.indexOf('"$TUJUAN" --version')).toBeGreaterThan(iTujuan);
    expect(t4.indexOf('"$SUMBER" --version')).toBe(-1);
    expect(t4).toContain('cek_jalur_terbuka "$TUJUAN"');
  });
  it("tahap 5: token root:root 0600 via LoadCredential; salinan /root di-shred; cek negatif 404", () => {
    const t5 = readFileSync(PASANG, "utf8").split("\nt5() {")[1]?.split("\n}\n")[0] ?? "";
    expect(t5).toContain('cek_mode "$G" 600');
    expect(t5).toContain("cek_mode /etc/seneschal 700");
    expect(t5).toContain('shred -u "$1" "$2"');
    // Cek izin memakai salinan dan mendahului pemasangan ke tujuan.
    expect(t5.indexOf('cek_izin_github "$2"')).toBeGreaterThan(-1);
    expect(t5.indexOf('cek_izin_github "$2"')).toBeLessThan(
      t5.indexOf('install -m 0600 -o root -g root "$2" "$G"'),
    );
    const izin = readFileSync(PASANG, "utf8");
    expect(izin).toMatch(/repos\/\$SENESCHAL_CEK_REPO_LAIN"\)\n\s+\[ "\$k" = 404 \]/);
    // Fail-closed: validasi env mendahului salinan/pemasangan apa pun di tahap 5.
    expect(t5.indexOf("cek_repo_lain")).toBeGreaterThan(-1);
    expect(t5.indexOf("cek_repo_lain")).toBeLessThan(t5.indexOf("salin_rahasia"));
    expect(t5.indexOf("cek_repo_lain")).toBeLessThan(t5.indexOf("install -d"));
    for (const j of [
      "/commits/HEAD",
      "/pulls?per_page=1",
      "/actions/runs?head_sha=$SHA&per_page=1",
      "/commits/HEAD/status",
    ]) {
      expect(izin).toContain(j);
    }
    // Checks:read tak tersedia untuk fine-grained PAT (403) → tak dicek (S14).
    expect(izin).not.toContain("/check-runs");
    expect(izin).toContain('find "$CO" \\( ! -uid 0 -o -perm /022 \\) ! -type l -print -quit');
    // --dari: sumber hanya dibaca ke salinan /root; shred hanya pada salinan /root.
    const iSet = t5.indexOf("set -- /root/seneschal-ms2-oauth.tmp /root/seneschal-ms2-github.tmp");
    expect(iSet).toBeGreaterThan(t5.indexOf('salin_rahasia "$2" github'));
    expect(iSet).toBeLessThan(t5.indexOf('shred -u "$1" "$2"'));
    expect(ms2).toContain('pasang.sh" "$E" 5 --dari "$D" agent');
    // Env repo privat lain: lewat awalan perintah di ketiga blok tahap 5 (tahan env -i/sudo), dengan penjaga placeholder.
    expect(
      ms2.match(/SENESCHAL_CEK_REPO_LAIN="\$R" sh "\$CO\/deploy\/ms2\/pasang\.sh" "\$E" 5( |\n)/g),
    ).toHaveLength(3);
    expect(
      ms2.match(
        /R=__REPO_LAIN__\ncase \$R in \*__\*\) echo "GAGAL: placeholder __REPO_LAIN__ belum diganti"; exit 1 ;; esac\n/g,
      ),
    ).toHaveLength(3);
    expect(ms2).toContain("`__REPO_LAIN__` (semua blok tahap 5)");
    expect(ms2).toContain(
      'D=__DIR_RAHASIA__\ncase $D in *__*) echo "GAGAL: placeholder __DIR_RAHASIA__ belum diganti"',
    );
    expect(ms2).not.toContain("<DIR_RAHASIA>");
    expect(ms2).not.toContain("Checks read");
    const rollback = readme.slice(
      readme.indexOf("### Rollback"),
      readme.indexOf("## Ringkasan MS2"),
    );
    expect(rollback).toContain('case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"');
    expect(ms2).toContain("LoadCredential=");
    expect(ms2).not.toMatch(/root:seneschal 0?640/);
  });
});

describe("pembaruan setelah MS2: cek 'tak ada unit sesi/kotak' dijalankan dengan systemctl tiruan", () => {
  const readme = readFileSync(join(DEPLOY, "README.md"), "utf8");
  const pemb = readme.slice(
    readme.indexOf("### Pembaruan setelah MS2"),
    readme.indexOf("### Rollback\n"),
  );
  // Blok pra-pembaruan = blok sh pertama yang mencatat "TAHAP pra-pembaruan OK".
  const blokReadme = (pemb.match(/```sh\n([\s\S]*?)```/g) ?? [])
    .map((b) => b.slice(6, -3))
    .find((b) => b.includes("TAHAP pra-pembaruan OK")) as string;
  const mh = readFileSync(join(DEPLOY, "matriks/matriks-host.sh"), "utf8");
  // Dibatasi penanda eksplisit di matriks-host.sh (bukan "fi" pertama sesudah aktif=…).
  const awalM = mh.indexOf("# >>> cek-unit-aktif");
  const akhirM = mh.indexOf("# <<< cek-unit-aktif\n");
  const blokMatriks = mh.slice(mh.indexOf("\n", awalM) + 1, akhirM);
  const KASUS = [
    ["gagal tanpa keluaran", "exit 1", false],
    ["gagal dengan teks", "echo 'Failed to connect to bus'; exit 1", false],
    ["unit aktif", "echo 'seneschal-sesi-p1@x.service loaded active running Sesi'", false],
    ["unit failed", "echo 'seneschal-kotak-p1@x.service loaded failed failed Sandbox'", false],
    ["kosong", "exit 0", true],
  ] as const;
  function siapkanAkar(stub: string, versiGit = "2.43.0") {
    const d = join(tmp.akar, `pemb${n++}`);
    const bin = join(d, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "systemctl"), `#!/bin/sh\n${stub}\n`);
    chmodSync(join(bin, "systemctl"), 0o755);
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "git version ${versiGit}"\n`);
    chmodSync(join(bin, "git"), 0o755);
    writeFileSync(join(d, "seneschal-ms2-T.env"), "TS='T'\nSHA='x'\nB='/x'\nCO='/x/co'\n");
    return { d, bin };
  }
  it("blok README dan matriks-host memuat cek 'harus kosong' (mutan penghapusnya tertangkap)", () => {
    expect(awalM).toBeGreaterThan(-1);
    expect(akhirM).toBeGreaterThan(awalM);
    expect(blokMatriks.startsWith("# Gagal-tertutup")).toBe(true);
    // Rollback: B harus milik TS percobaan itu; env tak ada = tahap 0 gagal/belum dijalankan.
    expect(readme).toContain('case "${B:-}" in "/var/tmp/seneschal-ms2-${TS:-?}".*) ;;');
    expect(readme).toContain("tidak ada (tahap 0 gagal atau belum dijalankan)");
    // C6 #88: tahap 1 menolak git < 2.32 (helper pra memakai GIT_CONFIG_GLOBAL untuk clone rev/plan).
    expect(readFileSync(join(DEPLOY, "ms2/pasang.sh"), "utf8")).toContain(
      'gagal "/usr/bin/git ${gv:-tidak ada} < 2.32',
    );
    expect(blokReadme).toContain(
      '[ -z "$aktif" ] || { printf \'GAGAL: masih ada unit sesi/kotak termuat (aktif/failed):\\n%s\\n\' "$aktif"; exit 1; }',
    );
    expect(blokMatriks).toMatch(/if \[ -n "\$aktif" \]; then\n[\s\S]*exit 2\nfi\n$/);
    // Review #88: prasyarat git jalur pembaruan = cek eksplisit di blok, bukan "periksa manual".
    expect(blokReadme).toContain('echo "GAGAL: /usr/bin/git ${gv:-tidak ada} < 2.32');
    expect(pemb).not.toContain("periksa manual");
  });
  for (const sh of ["dash", "bash"]) {
    it.each([
      ["2.31.9", false],
      ["2.32.0", true],
      ["2.43.0", true],
      ["10.0", true],
      ["", false],
    ] as const)(`${sh}: blok pra-pembaruan, git versi '%s' → lolos=%s`, (versi, lolos) => {
      const { d, bin } = siapkanAkar("exit 0", versi);
      if (versi === "") rmSync(join(bin, "git"));
      const skrip = blokReadme
        .replaceAll("/root", d)
        .replaceAll("__TS__", "T")
        .replaceAll("/usr/bin/git", join(bin, "git"));
      const r = spawnSync(sh, ["-c", skrip], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
      const tahap = join(d, "seneschal-ms2-T.tahap");
      if (lolos) {
        expect(r.status).toBe(0);
        expect(readFileSync(tahap, "utf8")).toBe("TAHAP pra-pembaruan OK\n");
      } else {
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/^GAGAL: \/\S+\/git .+ < 2\.32/);
        expect(existsSync(tahap)).toBe(false);
      }
    });
  }
  for (const sh of ["dash", "bash"]) {
    it.each(KASUS)(
      `${sh}: blok README pra-pembaruan, systemctl %s → lolos=%s`,
      (_n, stub, lolos) => {
        const { d, bin } = siapkanAkar(stub);
        const skrip = blokReadme
          .replaceAll("/root", d)
          .replaceAll("__TS__", "T")
          .replaceAll("/usr/bin/git", join(bin, "git"));
        const r = spawnSync(sh, ["-c", skrip], {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        });
        const tahap = join(d, "seneschal-ms2-T.tahap");
        if (lolos) {
          expect(r.status).toBe(0);
          expect(readFileSync(tahap, "utf8")).toBe("TAHAP pra-pembaruan OK\n");
        } else {
          expect(r.status).toBe(1);
          expect(r.stdout).toMatch(/^GAGAL: /);
          expect(existsSync(tahap)).toBe(false);
        }
      },
    );
    it.each(KASUS)(`${sh}: cek awal matriks-host, systemctl %s → lolos=%s`, (_n, stub, lolos) => {
      const { bin } = siapkanAkar(stub);
      const r = spawnSync(sh, ["-c", `${blokMatriks}echo LANJUT`], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
      if (lolos) {
        expect(r.status).toBe(0);
        expect(r.stdout).toBe("LANJUT\n");
      } else {
        expect(r.status).toBe(2);
        expect(r.stdout).not.toContain("LANJUT");
      }
    });
  }
});

describe("tahap 3 berkas root (review #128 r4)", () => {
  it("t3 memasang resolv-bangun.conf (resolver statis unit build deps) bersama lib lain", () => {
    const s = readFileSync(PASANG, "utf8");
    const t3 = s.split("\nt3() {")[1]?.split("\n}\n")[0] ?? "";
    expect(t3).toContain("deploy/lib/resolv-bangun.conf");
    expect(t3).toContain("install -m 0644 deploy/lib/sesi-lib.mjs");
    expect(readFileSync(join(DEPLOY, "lib/resolv-bangun.conf"), "utf8")).toMatch(
      /^nameserver 127\.0\.0\.53$/m,
    );
    expect(readFileSync(join(DEPLOY, "lib/resolv-bangun.conf"), "utf8")).not.toMatch(/^search/m);
  });
});
