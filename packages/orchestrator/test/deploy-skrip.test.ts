import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dirSementara, ID } from "./deploy-helpers.js";

/** Skrip shell MS1a: sintaks POSIX (`sh -n`; shellcheck tak tersedia) dan penjaga keamanan. */
const DEPLOY = join(import.meta.dirname, "../../../deploy");
const SKRIP = [
  "periksa-unit.sh",
  "spool/siapkan-spool.sh",
  "matriks/matriks-host.sh",
  "matriks/matriks-sesi.sh",
  "matriks/matriks-claude-palsu.sh",
];
const FUNGSI = join(DEPLOY, "matriks/matriks-fungsi.sh");

/** Jalankan fungsi matriks bersama di sh dan kembalikan stdout (baris ok/not ok). */
function fungsi(skrip: string): string {
  return execFileSync("sh", ["-c", `. "$1"; ${skrip}; echo "gagal=$gagal"`, "sh", FUNGSI], {
    encoding: "utf8",
  });
}
const tmp = dirSementara();
afterAll(tmp.bersihkan);

describe("matriks-fungsi: cek MS2 p4 (InaccessiblePaths berkas, cgroup.procs)", () => {
  const jalan = (f: string, ...a: string[]) =>
    spawnSync("sh", ["-c", `. "$0"; ${f} "$@"`, FUNGSI, ...a], { encoding: "utf8" }).status;
  it("tak_terbaca: berkas ditimpa simpul inaccessible (0000, 0 byte) lulus; berkas biasa terbaca gagal", () => {
    const d = join(tmp.akar, "inacc");
    mkdirSync(d);
    const simpul = join(d, "simpul");
    writeFileSync(simpul, "");
    chmodSync(simpul, 0);
    const biasa = join(d, "srv.log");
    writeFileSync(biasa, "isi host");
    chmodSync(biasa, 0o644);
    const kosong = join(d, "kosong");
    mkdirSync(kosong);
    const isi = join(d, "isi");
    mkdirSync(isi);
    writeFileSync(join(isi, "a"), "");
    if (process.getuid?.() !== 0) expect(jalan("tak_terbaca", simpul)).toBe(0);
    expect(jalan("tak_terbaca", biasa)).not.toBe(0);
    // Direktori: hanya simpul inaccessible/dir (mode 0) yang lulus; direktori kosong biasa atau 0311
    // (bisa ditelusuri, tak bisa di-list — isinya tetap terbaca bila namanya diketahui) gagal.
    expect(jalan("tak_terbaca", kosong)).not.toBe(0);
    const simpulDir = join(d, "simpul-dir");
    mkdirSync(simpulDir);
    chmodSync(simpulDir, 0);
    if (process.getuid?.() !== 0) expect(jalan("tak_terbaca", simpulDir)).toBe(0);
    const telusur = join(d, "telusur");
    mkdirSync(telusur);
    writeFileSync(join(telusur, "rahasia"), "isi");
    chmodSync(telusur, 0o311);
    expect(jalan("tak_terbaca", telusur)).not.toBe(0);
    chmodSync(telusur, 0o755);
    chmodSync(simpulDir, 0o755);
    expect(jalan("tak_terbaca", isi)).not.toBe(0);
    expect(jalan("tak_terbaca", join(d, "tak-ada"))).toBe(0);
    // `kosong` lama untuk berkas selalu gagal (ls -A mencetak nama berkas), juga untuk simpul inaccessible.
    expect(jalan("kosong", simpul)).not.toBe(0);
  });
  it("cgroup_hanya_hidup: semua pid hidup lulus; pid mati/0/kosong gagal", () => {
    const f = join(tmp.akar, "procs");
    writeFileSync(f, `${process.pid}\n1\n`);
    expect(jalan("cgroup_hanya_hidup", f)).toBe(0);
    writeFileSync(f, `${process.pid}\n999999999\n`);
    expect(jalan("cgroup_hanya_hidup", f)).not.toBe(0);
    writeFileSync(f, "0\n");
    expect(jalan("cgroup_hanya_hidup", f)).not.toBe(0);
    writeFileSync(f, "");
    expect(jalan("cgroup_hanya_hidup", f)).not.toBe(0);
    // Nama cek tak tertimpa variabel fungsi (cek memakai $n).
    writeFileSync(f, `${process.pid}\n`);
    const r = spawnSync(
      "sh",
      ["-c", `. "$0"; cek "nama cek x" cgroup_hanya_hidup "$1"`, FUNGSI, f],
      {
        encoding: "utf8",
      },
    );
    expect(r.stdout.trim()).toBe("ok - nama cek x");
  });
  it("matriks-sesi memakai builtin read (bukan cat) dan tak_terbaca untuk InaccessiblePaths", () => {
    const m = readFileSync(join(DEPLOY, "matriks/matriks-sesi.sh"), "utf8");
    expect(m).toContain(
      'cek "cgroup.procs hanya proses sesi" cgroup_hanya_hidup /sys/fs/cgroup/cgroup.procs',
    );
    expect(m).toContain('cek "tak terbaca: $p" tak_terbaca "$p"');
    expect(m).not.toMatch(/cat \/sys\/fs\/cgroup\/cgroup.procs/);
  });
  it("matriks-host: tunggu_berhenti menunggu ActiveState inactive/failed (bukan is-active)", () => {
    const h = readFileSync(join(DEPLOY, "matriks/matriks-host.sh"), "utf8");
    const t = h.slice(
      h.indexOf("tunggu_berhenti() {"),
      h.indexOf("\n}\n", h.indexOf("tunggu_berhenti() {")),
    );
    expect(t).toContain("systemctl show -P ActiveState");
    expect(t).toMatch(/inactive \| failed\) return 0/);
    expect(t).not.toContain("is-active");
  });
});

describe("skrip deploy", () => {
  it.each(SKRIP)("%s: sintaks sh valid, set -u/-eu", (s) => {
    execFileSync("sh", ["-n", join(DEPLOY, s)]);
    expect(readFileSync(join(DEPLOY, s), "utf8")).toMatch(/^set -e?u$/m);
  });

  it("matriks-fungsi.sh: sintaks sh valid dan di-source kedua skrip matriks", () => {
    execFileSync("sh", ["-n", FUNGSI]);
    for (const m of ["matriks/matriks-host.sh", "matriks/matriks-sesi.sh"]) {
      expect(readFileSync(join(DEPLOY, m), "utf8")).toMatch(
        /^\. "\$\(dirname "\$0"\)\/matriks-fungsi\.sh"$/m,
      );
      expect(readFileSync(join(DEPLOY, m), "utf8")).not.toMatch(/^(tolak|cek|buruk)\(\) \{/m);
    }
  });

  it.each([
    ["perintah tak ada (127)", 'tolak "x" "denied" perintah-yang-tidak-ada-sama-sekali', "not ok"],
    ["sukses (0)", 'tolak "x" "denied" true', "not ok"],
    ["tak bisa dieksekusi (126)", 'tolak "x" "denied" sh -c "exit 126"', "not ok"],
    ["gagal, pesan tak cocok (ENOENT)", 'tolak "x" "$RO" touch /tidak/ada/sama/sekali', "not ok"],
    [
      "gagal, pesan cocok",
      'tolak "x" "Access denied" sh -c "echo Access denied >&2; exit 1"',
      "ok",
    ],
    [
      "pembungkus sen → systemctl tak ada",
      'sen() { "$@"; }; tolak "x" "y" sen systemctl-palsu-x',
      "not ok",
    ],
    [
      "pembungkus runuser → perintah inti tak ada",
      'cek "x" runuser -u nobody -- perintah-yang-tidak-ada-x',
      "not ok",
    ],
    ["cek perintah tak ada", 'cek "x" perintah-yang-tidak-ada-x', "not ok"],
    [
      "tidak_ada: symlink rusak tetap dihitung ada",
      'd=$(mktemp -d); ln -s /tidak/ada "$d/l"; tidak_ada "x" "$d/l"; rm -r "$d"',
      "not ok",
    ],
    ["tidak_ada: jalur memang tak ada", 'tidak_ada "x" /tidak/ada/sama/sekali', "ok"],
  ])("tolak/cek: %s → %s", (_, skrip, hasil) => {
    const out = fungsi(skrip);
    expect(out.split("\n")[0]).toMatch(hasil === "ok" ? /^ok - x$/ : /^not ok - x/);
    expect(out).toMatch(hasil === "ok" ? /gagal=0/ : /gagal=1/);
  });

  it("inti() melewati pembungkus sen dan runuser -u <user> --", () => {
    expect(
      fungsi(
        "inti sen systemctl start x; echo; inti runuser -u seneschal -- ls /; echo; inti runuser x; echo",
      ),
    ).toBe("systemctl\nls\nrunuser\ngagal=0\n");
  });

  it("MS2 (systemd 259): pola BUS cocok dengan pesan bus baru dan lama", () => {
    const ms = readFileSync(join(DEPLOY, "matriks/matriks-sesi.sh"), "utf8");
    const bus = ms.match(/^BUS='([^']+)'$/m)?.[1];
    expect(bus).toBeDefined();
    const cocok = (pesan: string) =>
      spawnSync("grep", ["-Eq", bus as string], { input: pesan }).status === 0;
    expect(
      cocok("Failed to connect to system scope bus via local transport: No such file or directory"),
    ).toBe(true);
    expect(cocok("Failed to connect to bus: No such file or directory")).toBe(true);
    expect(cocok("Interactive authentication required.")).toBe(true);
    expect(cocok("Unit not found")).toBe(false);
  });

  it("#116: uji jaringan unit luar memakai `start --wait` + penanda, bukan ExecMainCode unit yang sudah di-GC", () => {
    const mh = readFileSync(join(DEPLOY, "matriks/matriks-host.sh"), "utf8");
    const bagian = mh.slice(
      mh.indexOf("Z15: $U9 IPAddressDeny = any"),
      mh.indexOf('cek "seneschal: stop unit sesi"'),
    );
    // CollectMode=inactive-or-failed unit luar: sesudah sukses unit di-GC → show memberi ExecMainCode=0.
    expect(bagian).not.toContain("ExecMainCode");
    expect(bagian).not.toContain("ExecMainStatus");
    expect(bagian).toContain('timeout 120 systemctl --no-ask-password start --wait "$U9"');
    expect(bagian).toContain("open(sys.argv[2], 'w').write('ditolak')");
    expect(bagian).toContain('test "$(cat "/run/seneschal-matriks-ip-$I" 2>/dev/null)" = ditolak');
    // Staging clone Z15 #116 (akar/rev/.klon-<id>-*) ikut diperiksa bersih sesudah bundle rusak.
    expect(mh).toContain(
      `! ls -A /var/spool/seneschal/akar/rev | grep -q "^\\.klon-$2-"' sh "$A9" "$I"`,
    );
    // Review #116: bereskan ikut membuang staging clone per id.
    expect(mh).toContain(`/var/spool/seneschal/akar/*/".klon-$i-"*`);
  });

  it("MS2 (systemd 259): cek IPAddressDeny memakai cakupan subnet, bukan awalan teks", () => {
    const mh = readFileSync(join(DEPLOY, "matriks/matriks-host.sh"), "utf8");
    const py = mh.match(/IPAddressDeny mencakup[^\n]*python3 -c '([^']+)'/)?.[1];
    expect(py).toBeDefined();
    const jalan = (deny: string, ...ip: string[]) =>
      spawnSync("python3", ["-c", py as string, deny, ...ip]).status;
    const deny = "10.0.0.0/8 172.16.0.0/12 100.64.0.0/10 fc00::/7 203.0.113.10/32";
    expect(jalan(deny, "203.0.113.10", "10.0.0.5", "172.17.0.1", "fd7a::1")).toBe(0);
    expect(jalan(deny, "203.0.113.10", "192.168.1.5")).toBe(1);
    expect(jalan(deny, "203.0.113.11")).toBe(1);
    expect(jalan(deny)).toBe(1);
  });

  it("MS2 (systemd 259): verify tahap 9 mengabaikan galat unit dependensi host; tahap 10 menaikkan lo", () => {
    const ps = readFileSync(join(DEPLOY, "ms2/pasang.sh"), "utf8");
    expect(ps).toMatch(/systemd-analyze verify --recursive-errors=no /);
    expect(ps).toMatch(/unshare --net sh -c 'ip link set lo up && exec "\$@"'/);
    const mh = readFileSync(join(DEPLOY, "matriks/matriks-host.sh"), "utf8");
    expect(mh).toMatch(/_SYSTEMD_INVOCATION_ID="\$m"/);
    expect(mh).toMatch(/"system": "You are Claude Code, Anthropic's official CLI for Claude\."/);
  });

  it("siapkan-spool.sh: label mkfs.xfs ≤ 12 karakter (batas XFS; xfsprogs 6.18 menolak lebih)", () => {
    const sp = readFileSync(join(DEPLOY, "spool/siapkan-spool.sh"), "utf8");
    const label = sp.match(/mkfs\.xfs [^\n]*-L (\S+)/)?.[1];
    expect(label).toBeDefined();
    expect(label?.length).toBeLessThanOrEqual(12);
  });

  it("siapkan-spool.sh: mode/pemilik persis untuk sesi/ (sticky), karantina, image", () => {
    const sp = readFileSync(join(DEPLOY, "spool/siapkan-spool.sh"), "utf8");
    expect(sp).toMatch(/^install -d -o root -g seneschal -m 1770 "\$MNT\/sesi"$/m);
    expect(sp).toMatch(/^install -d -o seneschal -g seneschal -m 0700 "\$MNT\/karantina"$/m);
    expect(sp).toMatch(/^install -d -o root -g root -m 0700 \/var\/lib\/seneschal-spool$/m);
    expect(sp).toMatch(/^install -d -o root -g root -m 0755 "\$MNT"$/m);
    // W1 MS1b-5 r2: akar/ dan akar/<slot> milik root, tanpa tulis selain root (daemon hanya menelusuri).
    expect(sp).toMatch(/^install -d -o root -g root -m 0711 "\$MNT\/akar"$/m);
    expect(sp).toMatch(
      /^for s in p1 p2 rev plan; do install -d -o root -g root -m 0711 "\$MNT\/akar\/\$s"; done$/m,
    );
    expect(sp.match(/-m [0-7]{4}/g)?.sort()).toEqual([
      "-m 0644",
      "-m 0700",
      "-m 0700",
      "-m 0711",
      "-m 0711",
      "-m 0755",
      "-m 1770",
    ]);
  });

  it("matriks-sesi: daftar tak terjangkau diturunkan dari drop-in (satu sumber)", () => {
    const m = readFileSync(join(DEPLOY, "matriks/matriks-sesi.sh"), "utf8");
    expect(m).toMatch(/sed -n 's\/\^InaccessiblePaths=\/\/p' "\$DROPIN"/);
    expect(m).toMatch(/^for p in \$tak_terjangkau /m);
    // Baris turunan ASLI dari skrip dijalankan atas drop-in repo dan drop-in sintetis.
    const baris = /^tak_terjangkau=\$\((.*)\)$/m.exec(m)?.[1];
    expect(baris).toBeDefined();
    const turunkan = (dropin: string) =>
      execFileSync("sh", ["-c", `DROPIN="$1"; ${baris}`, "sh", dropin], { encoding: "utf8" })
        .trim()
        .split("\n");
    const sintetis = join(tmp.akar, "dropin-sintetis.conf");
    writeFileSync(sintetis, "InaccessiblePaths=-/a /tanpa-awalan -/b\nBindPaths=/x\n");
    expect(turunkan(sintetis)).toEqual(["/a", "/tanpa-awalan", "/b"]);
    const dropin = join(DEPLOY, "systemd/seneschal-kotak-.service.d/10-sandbox.conf");
    const keluar = turunkan(dropin);
    for (const p of [
      "/etc/credstore.encrypted",
      "/etc/sudoers.d",
      "/etc/containerd",
      "/etc/cloud",
      "/etc/oracle-cloud-agent",
      "/etc/insta-waker",
      "/lost+found",
      "/.local",
    ]) {
      expect(keluar).toContain(p);
    }
    expect(keluar.length).toBeGreaterThanOrEqual(20);
  });

  it("matriks-host: sisa .hapus dicek dengan glob; R1 memakai unit yang ada, tanpa pola 'not found'", () => {
    const h = readFileSync(join(DEPLOY, "matriks/matriks-host.sh"), "utf8");
    expect(h).toMatch(/\.hapus-"\$2"-\*/);
    expect(h).not.toMatch(/"[^"]*\|not found"/);
    expect(h).toMatch(/start var-spool-seneschal\.mount/);
    expect(h).toMatch(/POHON_TIDAK_VALID/);
    expect(h).toMatch(/SLOT_BEDA/);
    expect(h).toMatch(/--job-mode=restart-dependencies/);
  });

  it("uji-claude-tiruan.mjs: sintaks valid, menolak tanpa argumen biner", () => {
    const f = join(DEPLOY, "matriks/uji-claude-tiruan.mjs");
    execFileSync(process.execPath, ["--check", f]);
    const r = spawnSync(process.execPath, [f], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/pemakaian/);
    // Penjaga namespace: daftar antarmuka disuntik (tak bergantung pada antarmuka runner CI).
    const netDev = (nama: string[]) => {
      const f = join(tmp.akar, `net-dev-${nama.join("-")}`);
      const kepala = "Inter-|   Receive\n face |bytes\n";
      writeFileSync(
        f,
        kepala + nama.map((x) => `  ${x}: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n`).join(""),
      );
      return f;
    };
    const jalankan = (nama: string[], nodeEnv = "test") =>
      spawnSync(process.execPath, [f, "/bin/false"], {
        encoding: "utf8",
        env: { ...process.env, NODE_ENV: nodeEnv, UCT_UJI_NET_DEV: netDev(nama), TMPDIR: tmp.akar },
        timeout: 60_000,
      });
    // Di luar NODE_ENV=test suntikan diabaikan: daftar "lo,eth0" palsu tidak pernah terbaca.
    const produksi = jalankan(["lo", "eth0"], "production");
    expect(produksi.stderr).not.toMatch(/\(lo,eth0\)/);
    const ada = jalankan(["lo", "eth0"]);
    expect(ada.status).toBe(2);
    expect(ada.stderr).toMatch(/ada antarmuka jaringan \(lo,eth0\)/);
    // Hanya lo → penjaga lolos (biner palsu /bin/false lalu gagal di cek, bukan di penjaga).
    const lo = jalankan(["lo"]);
    expect(lo.stderr).not.toMatch(/ada antarmuka jaringan/);
    // Dulu kosong sesekali: /bin/false keluar sebelum stdin ditulis → EPIPE tak tertangani mematikan harness.
    const diag = `status=${lo.status} sinyal=${lo.signal} stderr=${lo.stderr.slice(0, 800)}`;
    expect(lo.stdout, diag).toMatch(/^not ok - pekerja giliran 1: claude keluar 0/m);
  });

  it("matriks-sesi menolak berjalan di luar sandbox sebelum menulis apa pun", () => {
    const r = spawnSync("sh", [join(DEPLOY, "matriks/matriks-sesi.sh"), "p1", ID], {
      encoding: "utf8",
      env: { HOME: tmp.akar, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(existsSync(join(tmp.akar, ".bashrc"))).toBe(false);
  });

  it.each([
    ["siapkan-spool.sh", "spool/siapkan-spool.sh", ["40G"]],
    ["matriks-host.sh", "matriks/matriks-host.sh", ["p1"]],
  ])("%s menolak non-root", (_, s, arg) => {
    if (process.getuid?.() === 0) return;
    const r = spawnSync("sh", [join(DEPLOY, s), ...arg], { encoding: "utf8" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/harus root/);
  });

  it("unit mount: XFS prjquota, nosuid/nodev, tanpa noexec (alasan di README)", () => {
    const m = readFileSync(join(DEPLOY, "systemd/var-spool-seneschal.mount"), "utf8");
    expect(m).toMatch(/^Where=\/var\/spool\/seneschal$/m);
    expect(m).toMatch(/^Type=xfs$/m);
    expect(m).toMatch(/^Options=loop,prjquota,nodev,nosuid,noatime$/m);
  });
});
