import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { uraiKonfigDaemon, uraiKonfigPerakitan } from "../src/index.js";
import { dirSementara } from "./deploy-helpers.js";

/** Runbook M5b (`deploy/m5b/pasang.sh` + bagian README "Pemasangan M5b"), dites tanpa root. */
const DEPLOY = join(import.meta.dirname, "../../../deploy");
const PASANG = join(DEPLOY, "m5b/pasang.sh");
const MATRIKS = join(DEPLOY, "matriks/matriks-daemon.sh");
const skrip = readFileSync(PASANG, "utf8");
const readme = readFileSync(join(DEPLOY, "README.md"), "utf8");
const m5b = readme.slice(
  readme.indexOf("## Pemasangan M5b"),
  readme.indexOf("## Risiko sisa dan catatan"),
);
/** Blok `PY_OPENER` skrip (opener urllib tanpa proxy env dan tanpa redirect), diteruskan lewat env seperti m2/m6. */
const PY_OPENER = (() => {
  const a = skrip.indexOf("PY_OPENER='") + "PY_OPENER='".length;
  return skrip.slice(a, skrip.indexOf("'\n", a));
})();
/** Prelude: opener wajib ProxyHandler kosong + handler redirect yang menolak (redirect_request → None). */
const CEK_OPENER = `def _cek_opener(h):
    assert any(isinstance(x, urllib.request.ProxyHandler) for x in h), "opener wajib tanpa proxy env"
    r = [x for x in h if isinstance(x, urllib.request.HTTPRedirectHandler)]
    assert r and all(x.redirect_request(None, None, 302, "", {}, "https://lain.invalid/") is None for x in r), "opener wajib tanpa redirect"
`;
const tahap = (t: string) => skrip.split(`\n${t}() {`)[1]?.split("\n}\n")[0] ?? "";
const tmp = dirSementara();
afterAll(() => tmp.bersihkan());

describe("m5b: README memanggil skrip dengan blok lengkap", () => {
  const TAHAP = ["m1", "m2", "m3", "m4", "m5", "m6"];
  it("tiap tahap: blok ( set -eu; umask 022 … ) → pasang.sh m5b → TAHAP <t> OK", () => {
    expect(m5b.length).toBeGreaterThan(1000);
    for (const t of TAHAP) {
      expect(m5b).toMatch(new RegExp(`sh "\\$CO/deploy/m5b/pasang.sh" "\\$E" ${t}( |\\n)`));
      expect(m5b).toContain(`echo "TAHAP ${t} OK" | tee -a "/root/seneschal-ms2-$TS.tahap"`);
    }
    const semua = m5b.match(/```sh\n\(\nset -eu\numask 022\n[\s\S]*?```/g) ?? [];
    expect(semua).toHaveLength(TAHAP.length + 1); // + blok Rollback M5b (mandiri, tanpa checkout)
    const blok = semua.filter((b) => b.includes("deploy/m5b/pasang.sh"));
    expect(blok).toHaveLength(TAHAP.length);
    for (const b of semua) {
      expect(b).not.toMatch(/python3 -/);
      expect(b.replace(/\|\||\| tee -a/g, "")).not.toContain("|");
    }
    for (const b of blok) {
      expect(b).toContain('case $E in *__*) echo "GAGAL: placeholder __TS__ belum diganti"');
      expect(b).toContain('[ "$(stat -c \'%u %a\' "$B")" = "0 755" ]');
    }
    // Gerbang m6: pernyataan pemilik sebagai placeholder terjaga, diteruskan ke skrip.
    const m6 = blok.find((b) => b.includes('"$E" m6')) ?? "";
    expect(m6).toContain("P1=__MS2_DISETUJUI__\nP2=__CREDITS_OFF__\nP3=__KUOTA__\n");
    expect(m6).toContain('case "$P1 $P2 $P3" in *__*) echo "GAGAL: pernyataan pemilik');
    expect(m6).toContain('sh "$CO/deploy/m5b/pasang.sh" "$E" m6 "$P1" "$P2" "$P3"');
    // Rollback M5b (susulan #106): skrip terpasang, tanpa $E/$CO/TS; kait tes tak terwarisi (env -i).
    const mundur = semua.find((b) => b.includes("m5b-mundur.sh")) ?? "";
    expect(mundur).not.toMatch(/\$E\b|\$CO\b|__TS__/);
    expect(mundur).toContain(
      'case "$MODE $C" in *__*) echo "GAGAL: placeholder __MODE__/__CADANGAN__',
    );
    expect(mundur).toContain('copot) env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin sh "$M" copot ;;');
    expect(mundur).toContain(
      'pulihkan) env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin sh "$M" pulihkan "$C" ;;',
    );
    // Rollback MS2 diawali M5b (copot) dan membuang salinan token Cairn.
    const rb = readme.slice(readme.indexOf("### Rollback\n"), readme.indexOf("## Ringkasan MS2"));
    const iM5b = rb.indexOf('env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin sh "$M" copot ||');
    // S2 review #110: copot gagal → rollback MS2 BERHENTI (subshell exit 1, blok berikut tak dijalankan).
    expect(rb).toContain('{ echo "GAGAL: copot M5b — HENTIKAN rollback, laporkan"; exit 1; }');
    expect(rb).toContain("**bila mencetak `GAGAL:`, HENTIKAN rollback");
    expect(iM5b).toBeGreaterThan(-1);
    expect(iM5b).toBeLessThan(rb.indexOf("systemctl stop 'seneschal-sesi-*@*.service'"));
    expect(rb).toContain(
      "rm -f /etc/seneschal/cairn-agent-token /etc/seneschal/cairn-system-token",
    );
  });
  it("urutan: tahap 3 MS2 WAJIB (klon.head #111) pada TS yang sama dengan m1..m5; m6 sesudahnya", () => {
    expect(m5b).toContain(
      "tahap 0 → blok pra-pembaruan → **3** → 6 → 7 → 9 → 10 →\n11 → **m1 → m2 → m3 → m4 → m5** → 12",
    );
    expect(m5b).toContain("**Tahap 3 MS2 WAJIB pada TS yang sama dengan m5** (review #111 S4)");
    expect(m5b).toMatch(/\| m5 \|[^\n]*\| siap \(gerbang kode lolos sejak #112 \+ #113;/);
    // m5: argumen pemilik KUNCI=NILAI; placeholder wajib terjaga (AKUN_GITHUB wajib, review M5b-6).
    expect(m5b).toContain(
      'P1=__REPO__\nP2=__PROJECT__\nP3=__AKUN_GITHUB__\ncase "$P1 $P2 $P3" in *__*) echo "GAGAL: placeholder',
    );
    expect(m5b).toContain(
      'sh "$CO/deploy/m5b/pasang.sh" "$E" m5 "REPO=$P1" "PROJECT=$P2" "AKUN_GITHUB=$P3"',
    );
    expect(m5b).toMatch(
      /\| m6 \|[^\n]*\| siap sesudah m5 \(juga menunggu butir pemilik dan T5\/MG;/,
    );
    // Host dengan daemon aktif: stop wajib sebelum mengulang m4 (m4 menolak); helper J1 cukup m3, tanpa restart.
    expect(m5b).toContain(
      "**`systemctl stop seneschal.service` wajib** (atas izin pemilik) sebelum\nmengulang m4",
    );
    expect(tahap("m4")).toMatch(/^\s*daemon_berhenti\n/);
    expect(m5b).toContain(
      "Helper peer J1 dipasang **m3** dan berlaku **segera tanpa\nrestart daemon**",
    );
    // Spesifikasi: helper ADA, dipasang m3; tabel isi + prasyarat diperbarui.
    expect(readme).toContain(
      "**helper C ada**\n(`lib/seneschal-peer.c`), dikompilasi `gcc` dan dipasang **tahap m3** M5b",
    );
    expect(readme).not.toContain("**helper C belum**");
    expect(readme).toContain(
      "| `lib/seneschal-peer.c` (M5b, J1) | `/usr/local/lib/seneschal/seneschal-peer` (root 0755",
    );
    expect(m5b).toMatch(/\| m3 \| Helper peer J1 dikompilasi `gcc`/);
    expect(m5b).toContain("**Uji peer ujung-ke-ujung (J1/A3).**");
    // Rahasia: tak ada token yang dicetak; GitHub dari MS2 tahap 5 (alur request_secret), Cairn dari cairn.env.
    expect(m5b).toContain("request_secret");
    expect(m5b).toContain("/etc/cairn/cairn.env");
  });
});

describe("m5b: pasang.sh", () => {
  it("sintaks sh valid (skrip + matriks daemon)", () => {
    for (const f of [PASANG, MATRIKS]) expect(spawnSync("sh", ["-n", f]).status, f).toBe(0);
  });
  it("tahap tak dikenal / berkas variabel hilang → GAGAL (kode 99) sebelum apa pun", () => {
    const env = join(tmp.akar, "x.env");
    writeFileSync(env, "TS='T'\nSHA='x'\nB='/nonexistent'\nCO='/nonexistent/co'\n");
    let r = spawnSync("sh", [PASANG, env, "m9"], { encoding: "utf8" });
    expect(r.status).toBe(99);
    expect(r.stdout).toBe("GAGAL: tahap 'm9' tidak dikenal (m1..m6)\n");
    r = spawnSync("sh", [PASANG, env, "mundur"], { encoding: "utf8" });
    expect(r.stdout).toBe("GAGAL: tahap 'mundur' tidak dikenal (m1..m6)\n");
    r = spawnSync("sh", [PASANG, join(tmp.akar, "tak-ada.env"), "m1"], { encoding: "utf8" });
    expect(r.status).toBe(99);
    expect(r.stdout).toMatch(/^GAGAL: berkas variabel .* tidak ada/);
    // Checkout bukan milik variabel → GAGAL sebelum git/root apa pun.
    r = spawnSync("sh", [PASANG, env, "m1"], { encoding: "utf8" });
    expect(r.status).toBe(99);
    expect(r.stdout).toMatch(/^GAGAL: skrip dijalankan dari .*, bukan checkout \/nonexistent\/co/);
  });
  it("m1 menuntut tahap 11 MS2 (matriks dengan WAJIB_SHIM=1) dan shim = checkout", () => {
    const t = tahap("m1");
    expect(t).toContain("grep -qx 'TAHAP 11 OK' \"$L.tahap\"");
    expect(t).toContain('cmp -s deploy/lib/seneschal-mcp-shim.cjs "$SHIM"');
    expect(t).toContain('cek_jalur_terbuka "$SHIM"');
    expect(t).toContain("cek_github /etc/seneschal/github-token");
    // Induk akar/p1 wajib sudah ada root 0711 (m4 tak membuat induk implisit 0755).
    expect(t).toContain('= "0 711" ] || gagal "$d harus direktori root 0711');
    expect(tahap("m4")).not.toMatch(/install -d[^\n]*"\$A/);
    expect(tahap("m4")).toContain('mkdir -m 0750 "$A" && chown root:seneschal "$A"');
    expect(tahap("m4")).toContain("systemctl daemon-reload || true");
  });
  it("m3: tmpfiles → daemon-reload → verify → enable TANPA start; PWA hanya bila grup hermes-pwa ada", () => {
    const t = tahap("m3");
    const i = (s: string) => {
      const k = t.indexOf(s);
      expect(k, s).toBeGreaterThan(-1);
      return k;
    };
    expect(i("systemd-tmpfiles --create /etc/tmpfiles.d/seneschal.conf")).toBeLessThan(
      i("systemctl daemon-reload"),
    );
    expect(i("systemctl daemon-reload")).toBeLessThan(i("systemd-analyze verify"));
    expect(i("systemd-analyze verify")).toBeLessThan(i("systemctl enable seneschal.service"));
    expect(t).not.toMatch(/systemctl (start|restart)|enable --now/);
    expect(i("getent group hermes-pwa")).toBeLessThan(i("seneschal-pwa.conf /etc/tmpfiles.d/"));
    expect(t).toContain("bak=/root/seneschal-m5b-$TS.bak");
    expect(t).toContain('rm -f "$bak/.$n.baru/99-matriks.conf"'); // S7: drop-in matriks tak dicadangkan
    // Cadangan: dilengkapi bila terputus (penanda .lengkap), status enable/aktif dicatat, tak pernah ditimpa;
    // skrip mundur mandiri dipasang sebelum unit baru.
    expect(i('if [ ! -e "$bak/.lengkap" ]')).toBeLessThan(
      i('if [ -e "$f" ] && [ ! -e "$bak/$n" ]'),
    );
    expect(i('if [ -e "$f" ] && [ ! -e "$bak/$n" ]')).toBeLessThan(i(': >"$bak/.lengkap"'));
    expect(i(': >"$bak/.lengkap"')).toBeLessThan(
      i("deploy/m5b/mundur.sh /usr/local/lib/seneschal/m5b-mundur.sh"),
    );
    expect(i("m5b-mundur.sh")).toBeLessThan(i("install -m 0644 deploy/systemd/seneschal.service"));
    expect(t).toContain("printf 'UnitFileState=%s\\nActiveState=%s\\n'");
  });
  it("m3: helper peer J1 dikompilasi + diuji SEBELUM mutasi, dicadangkan, dipasang atomik root 0755 sesudah mundur.sh", () => {
    const t = tahap("m3");
    const i = (s: string) => {
      const k = t.indexOf(s);
      expect(k, s).toBeGreaterThan(-1);
      return k;
    };
    expect(skrip).toContain("PEER=/usr/local/lib/seneschal/seneschal-peer\n");
    // Kompilasi + uji socketpair di direktori root sementara (/var/tmp, bukan tmpfs /tmp) sebelum cadangan.
    expect(t).toContain("PB=$(mktemp -d /var/tmp/seneschal-m3-peer.XXXXXXXX)");
    expect(t).toMatch(/trap 'rc=\$\?; rm -rf "\$PB";/);
    expect(i('bangun_peer deploy/lib/seneschal-peer.c "$PB/seneschal-peer"')).toBeLessThan(
      i('python3 -I -c "$UJI_PEER_PY" "$PB/seneschal-peer"'),
    );
    expect(i('python3 -I -c "$UJI_PEER_PY" "$PB/seneschal-peer"')).toBeLessThan(
      i("bak=/root/seneschal-m5b-$TS.bak"),
    );
    // Cadangan memuat helper lama; pasang sesudah mundur.sh (rollback mampu mencopotnya), sebelum unit.
    expect(t).toContain('/etc/tmpfiles.d/seneschal-pwa.conf "$U/seneschal.service.d" "$PEER"; do');
    const pasang = i(
      'install -m 0755 -o root -g root "$PB/seneschal-peer" "$PEER.baru" && mv -f "$PEER.baru" "$PEER"',
    );
    expect(i("deploy/m5b/mundur.sh /usr/local/lib/seneschal/m5b-mundur.sh")).toBeLessThan(pasang);
    expect(pasang).toBeLessThan(i("install -m 0644 deploy/systemd/seneschal.service"));
    expect(t).toContain(`[ "$(stat -c '%u %g %a' "$PEER")" = "0 0 755" ]`);
    // m1: gcc prasyarat (baca saja).
    expect(tahap("m1")).toContain("systemd-analyze gcc; do command -v");
    // Flag pengerasan produksi; kait tes escape TIDAK pernah dipakai build m3.
    const fungsi = readFileSync(join(DEPLOY, "m5b/fungsi.sh"), "utf8");
    expect(fungsi).toContain(
      "PEER_CFLAGS='-O2 -Wall -Wextra -D_FORTIFY_SOURCE=2 -fstack-protector-strong -fPIE -pie -Wl,-z,relro,-z,now'",
    );
    expect(skrip).not.toContain("SENESCHAL_PEER_UJI");
    expect(fungsi.split("PEER_CFLAGS='")[1]?.split("'")[0]).not.toContain("UJI");
  });
  it("bangun_peer: gcc tak ada → pesan jelas + kode 1 (m3 GAGAL tanpa perubahan)", () => {
    const r = spawnSync(
      "/bin/sh",
      [
        "-c",
        '. "$1"; PATH=/nonexistent; bangun_peer x "$2"; echo "rc=$?"',
        "sh",
        join(DEPLOY, "m5b/fungsi.sh"),
        join(tmp.akar, "peer-x"),
      ],
      { encoding: "utf8" },
    );
    expect(r.stdout).toBe("gcc tidak ada (apt-get install gcc)\nrc=1\n");
  });
  it("m4: credential DUMMY (bukan token asli) di drop-in sementara yang selalu dibereskan", () => {
    const t = tahap("m4");
    expect(t).toContain("daemon_berhenti");
    const lc = t.match(/LoadCredential=[^']*/g) ?? [];
    expect(lc).toEqual([
      "LoadCredential=",
      "LoadCredential=github-token:/etc/seneschal/matriks-github-token",
      "LoadCredential=cairn-agent-token:/etc/seneschal/matriks-cairn-agent-token",
      "LoadCredential=cairn-system-token:/etc/seneschal/matriks-cairn-system-token",
    ]);
    expect(t).toContain("printf 'matriks-dummy-%s' \"$n\"");
    expect(t).toContain("'ConditionPathExists='");
    expect(t).toContain("trap 'rc=$?; bereskan;");
    expect(t).toMatch(/bereskan\(\) \{\n[^}]*\n {4}rm -f "\$D\/99-matriks.conf"/);
    // Isi yang diperiksa matriks-daemon.sh = yang disiapkan m4.
    const m = readFileSync(MATRIKS, "utf8");
    expect(t).toContain('printf \'matriks-keluar-%s\' "$id" >"$A/keluar/hasil"');
    expect(m).toContain('"/var/spool/seneschal/akar/p1/$ID/keluar/hasil"');
    expect(m).toContain('= "matriks-keluar-$ID"');
    expect(m).toContain('= "matriks-dummy-$n"');
  });
  it("m5: urutan m1/m4 → lib → gerbang → build DynamicUser → ekstrak + periksa staging → validasi → cadangan → stop → jeda → tukar → start", () => {
    const m5 = tahap("m5");
    const i = (x: string) => {
      const k = m5.indexOf(x);
      expect(k, x).toBeGreaterThan(-1);
      return k;
    };
    const urut = [
      'for t in m1 m4; do grep -qx "TAHAP $t OK"',
      "cek_lib_terpasang",
      'urai_konfig_m5 "$@"',
      'gerbang_kode "$CO"',
      'systemd-run --quiet --wait --pipe --collect --expand-environment=no --service-type=exec --unit="seneschal-bangun-$TS"',
      "--frozen-lockfile --ignore-scripts",
      'ekstrak_dist "$BB/dist.tar" "$KODE.baru/dist"',
      'printf \'%s\\n\' "$SHA" >"$KODE.baru/SHA"',
      'periksa_staging "$KODE.baru" 0',
      'uraiKonfigDaemon(["--status-dir", "/var/lib/seneschal"], process.env)',
      "uraiKonfigPerakitan(process.env)",
      'cp -a "$KODE" "$bak/.orkestrator.baru"',
      "systemctl stop seneschal.service",
      'python3 -I -c "$JEDA_PY" /var/lib/seneschal/jeda.json ||',
      'mv --exchange -T "$KODE.baru" "$KODE"',
      '[ "$(cat "$KODE/SHA")" = "$SHA" ]',
      'isi_konfig_m5 "$TS" "$SHA"',
      // Pilot M7: harian.json instalasi baru diinisialisasi (hanya bila belum ada) sebelum start.
      "if [ ! -e /var/lib/seneschal/harian.json ] && [ ! -L /var/lib/seneschal/harian.json ]; then",
      'runuser -u seneschal -- env -i PATH=/usr/bin:/bin /usr/bin/node "$KODE/dist/bin/seneschal.js"',
      "systemctl start seneschal.service",
      '"kejadian":"daemon_mulai"',
    ];
    for (let k = 1; k < urut.length; k++)
      expect(i(urut[k - 1] as string), urut[k]).toBeLessThan(i(urut[k] as string));
    // Build tak pernah sebagai root di direktori checkout; tak ada `systemctl enable` (m3 sudah).
    expect(m5).not.toMatch(/pnpm[^\n]*\n?[^\n]*"\$CO"/);
    expect(m5).not.toContain("systemctl enable");
    // Galat start → stop + petunjuk per kode (PERAKITAN_TIDAK_LENGKAP / KONFIG_DAEMON_TIDAK_VALID …).
    expect(m5).toContain('petunjuk_galat "${kode:-?}"');
    expect(m5).toMatch(
      /systemctl stop seneschal\.service 2>\/dev\/null \|\| true\n\s+printf '%s\\n' "\$log" \| tail -n 20/,
    );
    // m1 + m5: tahap 3 MS2 ditegakkan (lib terpasang = checkout, S5 review #114).
    expect(tahap("m1")).toContain("cek_lib_terpasang");
    expect(tahap("cek_lib_terpasang")).toContain(
      'cmp -s "deploy/lib/$f" "/usr/local/lib/seneschal/$f"',
    );
    expect(tahap("cek_lib_terpasang")).toContain("sesi-helper.mjs");
    // Review #128 r4: resolver statis unit build deps ikut diperiksa (tanpanya sesi diam-diam tanpa deps).
    expect(tahap("cek_lib_terpasang")).toContain("resolv-bangun.conf");
    // W1 review #114: tak ada build/validasi sebagai `nobody` (uid bersama); keduanya unit DynamicUser.
    const perintahM5 = m5
      .split("\n")
      .filter((l) => !l.trim().startsWith("#"))
      .join("\n");
    expect(perintahM5).not.toMatch(/nobody/);
    // Satu-satunya runuser: inisialisasi harian.json sebagai `seneschal` (kode terpasang milik root), bukan build.
    expect(perintahM5.match(/runuser/g)?.length).toBe(1);
    expect(perintahM5).toContain(
      'runuser -u seneschal -- env -i PATH=/usr/bin:/bin /usr/bin/node "$KODE/dist/bin/seneschal.js"',
    );
    // + pra-cek DynamicUser (exit 3), build, validasi.
    expect(m5.match(/-p DynamicUser=yes/g)?.length).toBe(3);
    expect(m5).toContain("-p PrivateNetwork=yes"); // validasi konfigurasi tanpa jaringan
    expect(m5).toContain('<"$BB/src.tar" >"$BB/dist.tar"'); // sumber/hasil lewat pipa, bukan direktori bersama
    // Percobaan 4 M5b: GNU tar (openat2) gagal ENOSYS di bawah RestrictSUIDSGID (tersirat DynamicUser) →
    // arsip di dalam unit build lewat python3 tarfile (ekstraksi filter data).
    expect(perintahM5).not.toMatch(/\btar -[xc]/);
    expect(perintahM5).toContain(
      'python3 -I -c "import sys,tarfile; tarfile.open(fileobj=sys.stdin.buffer,mode=sys.argv[2]).extractall(sys.argv[1],filter=sys.argv[3])" "$d" "r|" data',
    );
    expect(perintahM5).toContain(
      'python3 -I -c "import sys,tarfile; t=tarfile.open(fileobj=sys.stdout.buffer,mode=sys.argv[1]); t.add(sys.argv[2]); t.close()" "w|" dist',
    );
    // S1: jeda sesudah stop; cek akhir gagal → stop dulu baru gagal.
    expect(m5).toMatch(
      /systemctl stop seneschal\.service 2>\/dev\/null \|\| true\n\s+gagal "daemon start tetapi jeda\.json tidak terjeda/,
    );
    // S2: cadangan tak bersarang; S3: trap tak membuang .lama.
    expect(m5).toContain('rm -rf "$bak/.orkestrator.baru" "$bak/orkestrator" && cp -a');
    expect(m5).toContain('mv -T "$bak/.orkestrator.baru" "$bak/orkestrator"');
    expect(m5).toContain(`trap 'rc=$?; rm -rf "$BB" "$KODE.baru";`);
    expect(m5).not.toMatch(/trap '[^']*KODE\.lama/);
    // S4: m6 memverifikasi kode terpasang = SHA.
    expect(tahap("m6")).toContain('[ "$(cat "$KODE/SHA")" = "$SHA" ]');
    // m6: jejak titik masuk dan berkas status final (#107: daemon.lock, daemon.sqlite; socket jembatan/PWA).
    const g6 = tahap("m6");
    expect(g6).toContain(`grep -q '"kejadian":"daemon_mulai"'`);
    expect(g6).toContain("for f in daemon.lock daemon.sqlite; do");
    expect(g6).toContain('"/run/seneschal/jembatan/$sl/sock"');
    expect(g6).toContain("/run/seneschal/pwa/pwa.sock");
    // #112/#113: direktori jembatan 2750 seneschal:seneschal-agent-<slot>, uid slot unik, user PWA; $ev dikutip.
    expect(g6).toContain('= "seneschal seneschal-agent-$sl 2750"');
    expect(g6).toContain('getent passwd "seneschal-agent-$sl"');
    expect(g6).toContain("pwa=${pwa:-hermes-pwa}");
    expect(g6).toContain(`printf '%s\\n' "$ev" | tr ' ' '\\n'`);
    expect(g6).not.toMatch(/printf '%s\\n' \$ev/);
    // Matriks rev (review #111 S4): klon.head root:seneschal 0440 berisi HEAD clone.
    const mh = readFileSync(join(DEPLOY, "matriks/matriks-host.sh"), "utf8");
    expect(mh).toContain('test "$(stat -c "%U:%G %a" "$1")" = "root:seneschal 440"');
    expect(mh).toContain('sh "$A9/klon.head" "$B2"');
    const t = tahap("m6");
    expect(t).toContain('[ "${1:-}" = MS2-DISETUJUI ]');
    expect(t).toContain('[ "${2:-}" = CREDITS-OFF ]');
    expect(t).toContain("systemctl show -P User hermes-client.service");
    expect(t).toContain("https://api.anthropic.com/api/oauth/usage");
    expect(t).toContain('"anthropic-beta": "oauth-2025-04-20"');
    // Token OAuth hanya dibaca untuk header; yang dicetak hanya angka utilisasi.
    expect(t).not.toMatch(/print\([^)]*token/);
    // S4: ambang = argumen ke-4 (bawaan 40), divalidasi 0..100 dan dicetak; tak pernah dari env root.
    // Gerbang m6 = cadangan SEKALI untuk pemilik (pemakaian Claude pribadinya), BUKAN ambang runtime daemon:
    // runtime memakai `SENESCHAL_AMBANG_MINGGUAN_MAKS` (plafon) + ambang di DB, yang ditulis tahap m5 ke
    // 20-konfig.conf. Maka m6 sengaja TIDAK membaca kunci itu; tahap m5 yang menuliskannya.
    expect(tahap("m6")).not.toContain("AMBANG_MINGGUAN");
    expect(tahap("m6")).not.toContain("PROBE_PER_HARI");
    expect(tahap("m5")).toContain(
      "AMBANG_MINGGUAN_MAKS PROBE_PER_HARI LEPAS_BILA_AMBANG_DINAIKKAN",
    );
    expect(tahap("m6")).not.toContain("LEPAS_BILA");
    // Ekspansi shell `${4:-40}` disusun dari potongan: literal biasa memicu noTemplateCurlyInString.
    const ekspansi = ["ambang=$", "{4:-40}"].join("");
    expect(t).toContain(ekspansi);
    const val = t.slice(t.indexOf(`  ${ekspansi}`), t.indexOf('  echo "ambang cadangan'));
    for (const [v, ok] of [
      ["", true],
      ["0", true],
      ["40", true],
      ["100", true],
      ["101", false],
      ["07", false],
      ["4o", false],
      ["-1", false],
    ] as const) {
      const r = spawnSync(
        "sh",
        ["-c", `gagal() { echo "GAGAL: $*"; exit 99; }\nset -- a b c "$1"\n${val}echo OK`, "sh", v],
        {
          encoding: "utf8",
        },
      );
      expect(r.stdout, v).toMatch(ok ? /^OK\n$/ : /^GAGAL: /);
    }
    expect(t).toContain('echo "ambang cadangan kuota mingguan: $ambang%"');
    expect(t).toContain(
      'PY_OPENER=$PY_OPENER python3 -I - /etc/seneschal-sesi/claude-oauth "$ambang"',
    );
    // S3: drop-in persis 20-konfig.conf, tanpa EnvironmentFile, Environment hanya SENESCHAL_*.
    expect(t).toContain('[ "$dp" = "$U/seneschal.service.d/20-konfig.conf" ]');
    expect(t).toContain("systemctl show -P EnvironmentFiles seneschal.service");
    expect(t).toContain("sed 's/^\"\\(.*\\)\"$/\\1/' | grep -qv '^SENESCHAL_[A-Z0-9_]*='");
    // J1: helper ada (berkas biasa root:root 0755) + uji socketpair sebagai seneschal.
    expect(t).toContain(
      `if [ -f "$PEER" ] && [ ! -L "$PEER" ] && [ "$(stat -c '%u %g %a' "$PEER")" = "0 0 755" ]; then`,
    );
    expect(t).toContain(
      'setpriv --reuid=seneschal --regid=seneschal --init-groups -- python3 -I -c "$UJI_PEER_PY" "$PEER"',
    );
    // A3 ujung-ke-ujung: probe uid PWA di cgroup unit PWA (cgroup.procs, pola matriks-host) → diterima;
    // kontrol di luar cgroup → PEER_DITOLAK (kode 2); cgroup konfigurasi ≠ unit → not ok.
    expect(t).toContain("systemctl show -P ControlGroup hermes-client.service");
    // Review #121: masuk cgroup gagal → kode 7 tersendiri; batas waktu LUAR untuk probe dan kontrol.
    expect(t).toContain(`echo $$ >"/sys/fs/cgroup$1/cgroup.procs" || exit 7`);
    expect(t).toContain(
      'exec timeout -k 2 20 setpriv --reuid="$2" --regid="$3" --init-groups -- python3 -I -c "$4"',
    );
    expect(t).toContain('elif [ "$rc" = 7 ]; then');
    expect(t).toContain('o=$(timeout -k 2 20 setpriv --reuid="$pwa" --regid="$gpwa" --init-groups');
    expect(t).toContain('sh "$cgu" "$pwa" "$gpwa" "$PWA_PROBE"');
    expect(t).toContain('if [ "$rc" = 2 ]; then lapor ok "A3: kontrol');
    expect(t).toContain('elif [ -n "$cgpwa" ] && [ "$cgpwa" != "$cgu" ]; then');
    expect(t.indexOf("J1: helper peer")).toBeLessThan(t.indexOf("/api/oauth/usage"));
  });

  it("m6: pemeriksa Environment dijalankan nyata — kunci berdigit (SENESCHAL_CAIRN_MC2) diterima, kunci asing/kosong ditolak", () => {
    // Bagian 2 M5b: pola lama [A-Z_] menolak SENESCHAL_CAIRN_MC2 (dipasang m5) → gerbang m6 not ok.
    const baris = skrip.split("\n").find((l) => l.includes("Environment hanya SENESCHAL_*")) ?? "";
    const cek = baris
      .trim()
      .replace(/; then lapor ok .*$/, "")
      .replace(/^if /, "");
    expect(cek).toContain("printf");
    const jalankan = (ev: string) =>
      spawnSync("sh", ["-c", `ev=$1; if ${cek}; then echo ok; else echo no; fi`, "sh", ev], {
        encoding: "utf8",
      }).stdout.trim();
    const sah =
      "SENESCHAL_REPO=adamramadhn/seneschal-oss SENESCHAL_PROJECT=PRJ-2 SENESCHAL_AKUN_GITHUB=adamramadhn " +
      "SENESCHAL_CAIRN_MC2=0 SENESCHAL_SESI_PER_HARI=20 SENESCHAL_PWA_USER=hermes-pwa " +
      "SENESCHAL_PWA_CGROUP=/system.slice/hermes-client.service";
    expect(jalankan(sah)).toBe("ok");
    expect(jalankan(`${sah} PATH=/usr/bin`)).toBe("no");
    expect(jalankan(`${sah} seneschal_x=1`)).toBe("no");
    expect(jalankan("")).toBe("no");
    // systemd mengutip entri berkarakter khusus (akun bot `x[bot]`): diterima; penyelundupan berspasi ditolak.
    expect(jalankan(`${sah} "SENESCHAL_AKUN_GITHUB=renovate[bot]"`)).toBe("ok");
    expect(jalankan(`${sah} "SENESCHAL_A=x PATH=/e"`)).toBe("no");
    expect(jalankan(`${sah} "PATH=/x[1]"`)).toBe("no");
  });
});

describe("m5b m2: token Cairn disalin dari cairn.env (Cairn tiruan tanpa jaringan, tanpa token nyata)", () => {
  const py = (() => {
    const awal = skrip.indexOf("<<'PY' || gagal \"token Cairn");
    const mulai = skrip.indexOf("\n", awal) + 1;
    return skrip.slice(mulai, skrip.indexOf("\nPY\n", mulai));
  })();
  const AGENT = "a".repeat(40);
  const SYSTEM = "s".repeat(40);
  const OWNER = "o".repeat(40);
  /**
   * Cairn tiruan TANPA jaringan (lingkungan uji tak selalu mengizinkan TCP loopback): prelude Python mengganti
   * opener urllib; hanya URL `/ledger/projects` dengan token di TERIMA (dipisah koma, atau `*`) → 200, lainnya
   * HTTPError 401. Sisa skrip m2 berjalan apa adanya. Opener langsung (ProxyHandler kosong) tetap dipanggil.
   */
  const PRELUDE = `import os, urllib.error, urllib.request
class _Jawab:
    def __init__(s, k): s.status = k
    def __enter__(s): return s
    def __exit__(s, *a): return False
class _Opener:
    def open(s, q, timeout=0):
        t = q.get_header("Authorization", "")[len("Bearer "):]
        ok = os.environ["TERIMA"] == "*" or t in os.environ["TERIMA"].split(",")
        if q.full_url.endswith("/ledger/projects") and ok:
            return _Jawab(200)
        raise urllib.error.HTTPError(q.full_url, 401, "Unauthorized", {}, None)
${CEK_OPENER}def _bangun(*h):
    _cek_opener(h)
    return _Opener()
urllib.request.build_opener = _bangun
`;
  let k = 0;
  async function jalan(env: string, terima: string) {
    const d = join(tmp.akar, `m2-${k++}`);
    mkdirSync(join(d, "tujuan"), { recursive: true, mode: 0o700 });
    writeFileSync(join(d, "cairn.env"), env);
    const url = "http://127.0.0.1:7420/ledger/projects";
    const anak = spawn("python3", ["-I", "-", join(d, "cairn.env"), join(d, "tujuan"), url], {
      env: { PATH: process.env.PATH, TERIMA: terima, PY_OPENER },
    });
    let out = "";
    anak.stdout.on("data", (c) => (out += c));
    anak.stderr.on("data", (c) => (out += c));
    anak.stdin.end(PRELUDE + py);
    const status = await new Promise<number | null>((r) => anak.on("close", r));
    return { status, out, tujuan: join(d, "tujuan") };
  }
  const sah = [AGENT, SYSTEM, OWNER].join(",");
  it("sah: dua berkas 0600 berisi token persis; keluaran tanpa token", async () => {
    const r = await jalan(
      `CAIRN_DB=/x\nCAIRN_TOKEN_OWNER="${OWNER}"\nCAIRN_TOKEN_AGENT='${AGENT}'\nCAIRN_TOKEN_SYSTEM=${SYSTEM}\n`,
      sah,
    );
    expect(r.status).toBe(0);
    for (const [n, v] of [
      ["cairn-agent-token", AGENT],
      ["cairn-system-token", SYSTEM],
    ] as const) {
      expect(readFileSync(join(r.tujuan, n), "utf8")).toBe(v);
      expect(statSync(join(r.tujuan, n)).mode & 0o777).toBe(0o600);
    }
    for (const v of [AGENT, SYSTEM, OWNER]) expect(r.out).not.toContain(v);
  });
  it.each([
    [
      "token sama",
      `CAIRN_TOKEN_OWNER=${OWNER}\nCAIRN_TOKEN_AGENT=${AGENT}\nCAIRN_TOKEN_SYSTEM=${AGENT}\n`,
      "TOKEN_TIDAK_BERBEDA",
    ],
    [
      "agent pendek",
      `CAIRN_TOKEN_OWNER=${OWNER}\nCAIRN_TOKEN_AGENT=pendek\nCAIRN_TOKEN_SYSTEM=${SYSTEM}\n`,
      "CAIRN_TOKEN_AGENT_TIDAK_SAH",
    ],
    [
      "owner hilang",
      `CAIRN_TOKEN_AGENT=${AGENT}\nCAIRN_TOKEN_SYSTEM=${SYSTEM}\n`,
      "CAIRN_TOKEN_OWNER_TIDAK_SAH",
    ],
  ])("%s → %s, tak ada berkas", async (_n, env, kode) => {
    const r = await jalan(env, sah);
    expect(r.status).toBe(1);
    expect(r.out).toContain(`KODE: ${kode}`);
    expect(existsSync(join(r.tujuan, "cairn-agent-token"))).toBe(false);
    for (const v of [AGENT, SYSTEM, OWNER]) expect(r.out).not.toContain(v);
  });
  it("Cairn menerima token acak → CAIRN_TAK_MENOLAK_TOKEN_ACAK; agent ditolak Cairn → tanpa berkas agent", async () => {
    const env = `CAIRN_TOKEN_OWNER=${OWNER}\nCAIRN_TOKEN_AGENT=${AGENT}\nCAIRN_TOKEN_SYSTEM=${SYSTEM}\n`;
    let r = await jalan(env, "*");
    expect(r.out).toContain("KODE: CAIRN_TAK_MENOLAK_TOKEN_ACAK");
    r = await jalan(env, SYSTEM);
    expect(r.status).toBe(1);
    expect(r.out).toContain("KODE: CAIRN_TOKEN_AGENT_DITOLAK_CAIRN");
    expect(existsSync(join(r.tujuan, "cairn-agent-token"))).toBe(false);
  });
});

describe("m5b: unit daemon dan alarm", () => {
  const unit = readFileSync(join(DEPLOY, "systemd/seneschal.service"), "utf8");
  const alarm = readFileSync(join(DEPLOY, "systemd/seneschal-gagal@.service"), "utf8");
  it("OnFailure → alarm; ConditionPathExists = berkas ExecStart (enable aman sebelum kode m5)", () => {
    expect(unit).toContain("\nOnFailure=seneschal-gagal@%n.service\n");
    const js = unit.match(/^ExecStart=\S+ \S+ (\S+) daemon /m)?.[1];
    expect(js).toBe("/usr/local/lib/seneschal/orkestrator/dist/bin/seneschal.js");
    expect(unit).toContain(`\nConditionPathExists=${js}\n`);
  });
  it("alarm: oneshot tanpa akses (DynamicUser, tanpa jaringan), satu baris journal crit, tanpa OnFailure", () => {
    for (const k of [
      "Type=oneshot",
      "DynamicUser=yes",
      "PrivateNetwork=yes",
      "SyslogIdentifier=seneschal-alarm",
      "SyslogLevel=crit",
      "NoNewPrivileges=yes",
      "CapabilityBoundingSet=",
    ])
      expect(alarm).toContain(`\n${k}\n`);
    expect(alarm).toContain('ExecStart=/usr/bin/printf "SENESCHAL_ALARM unit=%i status=failed\\n"');
    expect(alarm).not.toMatch(/^OnFailure=/m);
  });
  it("MS2 tahap 3 memasang shim S7 + matriks-daemon.sh; tahap 11 WAJIB_SHIM=1", () => {
    const ms2 = readFileSync(join(DEPLOY, "ms2/pasang.sh"), "utf8");
    expect(ms2).toContain(
      "install -m 0755 -o root -g root deploy/lib/seneschal-mcp-shim.cjs /usr/local/lib/seneschal/bin/seneschal-mcp-shim",
    );
    expect(ms2).toContain("deploy/matriks/matriks-daemon.sh /usr/local/lib/seneschal/");
    expect(ms2).toContain("WAJIB_SHIM=1 sh deploy/matriks/matriks-host.sh");
  });
});

describe("m5b-mundur.sh (rollback mandiri, systemctl tiruan)", () => {
  const MUNDUR = join(DEPLOY, "m5b/mundur.sh");
  const UID = String(process.getuid?.() ?? 0);
  let k = 0;
  /** Akar uji: unit/tmpfiles/kode/cadangan + systemctl tiruan yang menyimpan status di berkas. */
  function akar(
    o: {
      aktif?: string;
      berkas?: string;
      macetStop?: boolean;
      macetDisable?: boolean;
      galatShow?: boolean;
    } = {},
  ) {
    const d = join(tmp.akar, `mundur-${k++}`);
    for (const x of ["unit", "tmpf", "kode/dist", "bin", "st", "root"])
      mkdirSync(join(d, x), { recursive: true });
    writeFileSync(join(d, "unit/seneschal.service"), "[Service]\nExecStart=/baru\n");
    writeFileSync(join(d, "unit/seneschal-gagal@.service"), "baru\n");
    mkdirSync(join(d, "unit/seneschal.service.d"));
    writeFileSync(join(d, "tmpf/seneschal-pwa.conf"), "baru\n");
    writeFileSync(join(d, "peer"), "helper-baru\n", { mode: 0o755 });
    writeFileSync(join(d, "st/aktif"), o.aktif ?? "active");
    writeFileSync(join(d, "st/berkas"), o.berkas ?? "enabled");
    const stub = `#!/bin/sh
S=${join(d, "st")}
echo "$*" >>"$S/log"
case "$1" in
show) ${o.galatShow ? "exit 1 ;;" : ""} case "$3" in
  ActiveState) cat "$S/aktif" ;;
  UnitFileState) [ -f ${join(d, "unit/seneschal.service")} ] && cat "$S/berkas" || true ;;
  LoadState) [ -f ${join(d, "unit/seneschal.service")} ] && echo loaded || echo not-found ;;
  esac ;;
stop) ${o.macetStop ? "" : 'echo inactive >"$S/aktif"'} ;;
disable) ${o.macetDisable ? "" : 'echo disabled >"$S/berkas"'} ;;
enable) echo enabled >"$S/berkas" ;;
start) echo active >"$S/aktif" ;;
is-active) [ "$(cat "$S/aktif")" = active ] ;;
esac
exit 0
`;
    writeFileSync(join(d, "bin/systemctl"), stub, { mode: 0o755 });
    return d;
  }
  function jalan(d: string, ...arg: string[]) {
    const r = spawnSync("sh", [MUNDUR, ...arg], {
      encoding: "utf8",
      env: {
        PATH: `${join(d, "bin")}:${process.env.PATH}`,
        PEMILIK_UID: UID,
        AKAR_CADANGAN: join(d, "root"),
        UNIT_DIR: join(d, "unit"),
        TMPFILES_DIR: join(d, "tmpf"),
        KODE_DIR: join(d, "kode"),
        PEER_HELPER: join(d, "peer"),
      },
    });
    const st = (n: string) => readFileSync(join(d, "st", n), "utf8").trim();
    return { status: r.status, out: r.stdout, st };
  }
  function cadangan(
    d: string,
    isi: {
      unit?: boolean;
      status: string;
      lengkap?: boolean;
      kode?: string;
      salinanKode?: boolean;
    },
  ) {
    const b = join(d, "root/seneschal-m5b-20261208T120000Z.bak");
    mkdirSync(b, { mode: 0o700 });
    if (isi.unit) writeFileSync(join(b, "seneschal.service"), "[Service]\nExecStart=/lama\n");
    writeFileSync(join(b, ".status"), isi.status);
    if (isi.lengkap !== false) writeFileSync(join(b, ".lengkap"), "");
    if (isi.kode !== undefined) writeFileSync(join(b, ".kode"), `${isi.kode}\n`);
    if (isi.salinanKode) {
      mkdirSync(join(b, "orkestrator/dist"), { recursive: true });
      writeFileSync(join(b, "orkestrator/dist/lama.js"), "lama");
      writeFileSync(join(b, "orkestrator/SHA"), "lama-sha\n");
    }
    return b;
  }
  it("pulihkan dan copot membuang sisa tukar $KODE.lama (m5 terputus)", () => {
    const st = "UnitFileState=enabled\nActiveState=inactive\n";
    let d = akar();
    mkdirSync(join(d, "kode.lama"));
    let r = jalan(
      d,
      "pulihkan",
      cadangan(d, { unit: true, status: st, kode: "ada", salinanKode: true }),
    );
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(d, "kode.lama"))).toBe(false);
    d = akar();
    mkdirSync(join(d, "kode.lama"));
    r = jalan(d, "pulihkan", cadangan(d, { unit: true, status: st }));
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(d, "kode.lama"))).toBe(false);
    expect(existsSync(join(d, "kode/dist"))).toBe(true); // tanpa .kode: kode terpasang dibiarkan
    d = akar();
    mkdirSync(join(d, "kode.lama"));
    r = jalan(d, "copot");
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(d, "kode.lama"))).toBe(false);
  });
  it("S6: pulihkan memulihkan kode sesuai .kode (ada → salinan lama, tidak-ada → dihapus, tanpa → dibiarkan)", () => {
    const st = "UnitFileState=enabled\nActiveState=inactive\n";
    let d = akar();
    let r = jalan(
      d,
      "pulihkan",
      cadangan(d, { unit: true, status: st, kode: "ada", salinanKode: true }),
    );
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(d, "kode/dist/lama.js"))).toBe(true);
    expect(existsSync(join(d, "kode/dist"))).toBe(true);
    expect(r.out).toContain("kode: ada");
    expect(r.out).toContain("SHA lama-sha"); // S4 review #114: SHA kode yang dipulihkan dicek dan dicetak
    expect(readFileSync(join(d, "kode/SHA"), "utf8")).toBe("lama-sha\n");
    d = akar();
    r = jalan(d, "pulihkan", cadangan(d, { unit: true, status: st, kode: "tidak-ada" }));
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(d, "kode"))).toBe(false);
    d = akar();
    r = jalan(d, "pulihkan", cadangan(d, { unit: true, status: st }));
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(d, "kode/dist"))).toBe(true);
    expect(r.out).toContain("kode: dibiarkan");
    for (const [kode, salinan, pesan] of [
      ["ada", false, ".kode=ada tetapi"],
      ["entah", false, ".kode tak dikenal: 'entah'"],
    ] as const) {
      d = akar();
      r = jalan(d, "pulihkan", cadangan(d, { unit: true, status: st, kode, salinanKode: salinan }));
      expect(r.status).toBe(99);
      expect(r.out).toContain(pesan);
      expect(readFileSync(join(d, "unit/seneschal.service"), "utf8")).toContain("/baru"); // tak disentuh
    }
  });
  it("copot: stop + disable terverifikasi, unit/alarm/PWA/kode dihapus, LoadState not-found", () => {
    const d = akar();
    const r = jalan(d, "copot");
    expect(r.out).toContain("M5b DICOPOT");
    expect(r.status).toBe(0);
    expect(r.st("aktif")).toBe("inactive");
    for (const f of [
      "unit/seneschal.service",
      "unit/seneschal-gagal@.service",
      "unit/seneschal.service.d",
      "tmpf/seneschal-pwa.conf",
      "kode",
      "peer",
    ])
      expect(existsSync(join(d, f)), f).toBe(false);
  });
  it("J1: pulihkan memulihkan helper peer dari cadangan (atomik, mode tetap); tanpa salinan → dihapus", () => {
    const st = "UnitFileState=enabled\nActiveState=inactive\n";
    let d = akar();
    let b = cadangan(d, { unit: true, status: st });
    writeFileSync(join(b, "seneschal-peer"), "helper-lama\n", { mode: 0o755 });
    chmodSync(join(b, "seneschal-peer"), 0o755);
    let r = jalan(d, "pulihkan", b);
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(join(d, "peer"), "utf8")).toBe("helper-lama\n");
    expect(statSync(join(d, "peer")).mode & 0o777).toBe(0o755);
    expect(existsSync(join(d, "peer.pulih"))).toBe(false);
    d = akar();
    b = cadangan(d, { unit: true, status: st });
    r = jalan(d, "pulihkan", b);
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(d, "peer"))).toBe(false);
  });
  it("stop atau disable yang tak berefek → GAGAL (bukan klaim 'tidak enabled')", () => {
    let r = jalan(akar({ macetStop: true }), "copot");
    expect(r.status).toBe(99);
    expect(r.out).toBe("GAGAL: seneschal.service masih 'active' setelah stop\n");
    r = jalan(akar({ macetDisable: true }), "copot");
    expect(r.status).toBe(99);
    expect(r.out).toBe("GAGAL: seneschal.service masih 'enabled' setelah disable\n");
  });
  it("S1: galat systemctl show → GAGAL sebelum berkas apa pun dihapus (bukan nilai kosong yang lolos)", () => {
    const d = akar({ galatShow: true });
    const r = jalan(d, "copot");
    expect(r.status).toBe(99);
    expect(r.out).toBe("GAGAL: systemctl show ActiveState gagal\n");
    for (const f of [
      "unit/seneschal.service",
      "unit/seneschal-gagal@.service",
      "tmpf/seneschal-pwa.conf",
      "kode",
    ])
      expect(existsSync(join(d, f)), f).toBe(true);
  });
  it("pulihkan: unit lama + status enable/aktif lama kembali; kode terpasang tak disentuh; 99-matriks dibuang", () => {
    const d = akar();
    const b = cadangan(d, { unit: true, status: "UnitFileState=enabled\nActiveState=active\n" });
    mkdirSync(join(b, "seneschal.service.d"));
    writeFileSync(join(b, "seneschal.service.d/20-konfig.conf"), "[Service]\n");
    writeFileSync(join(b, "seneschal.service.d/99-matriks.conf"), "[Service]\n");
    const r = jalan(d, "pulihkan", b);
    expect(r.status).toBe(0);
    expect(r.out).toContain("M5b DIPULIHKAN");
    expect(readFileSync(join(d, "unit/seneschal.service"), "utf8")).toContain("/lama");
    expect(existsSync(join(d, "unit/seneschal-gagal@.service"))).toBe(false);
    expect(existsSync(join(d, "kode/dist"))).toBe(true);
    expect(r.st("berkas")).toBe("enabled");
    expect(r.st("aktif")).toBe("active");
    expect(existsSync(join(d, "unit/seneschal.service.d/20-konfig.conf"))).toBe(true);
    expect(existsSync(join(d, "unit/seneschal.service.d/99-matriks.conf"))).toBe(false);
  });
  it("pulihkan cadangan sebelum M5b (tanpa unit lama) = copot; cadangan tak sah ditolak", () => {
    let d = akar();
    let b = cadangan(d, { status: "UnitFileState=\nActiveState=inactive\n" });
    let r = jalan(d, "pulihkan", b);
    expect(r.out).toContain("M5b DICOPOT");
    expect(existsSync(join(d, "unit/seneschal.service"))).toBe(false);
    // W1 review #110: kode lama ikut dihapus (tertinggal + m3 berikut = daemon start saat boot).
    expect(existsSync(join(d, "kode"))).toBe(false);
    d = akar();
    b = cadangan(d, { unit: true, status: "UnitFileState=enabled\n", lengkap: false });
    r = jalan(d, "pulihkan", b);
    expect(r.status).toBe(99);
    expect(r.out).toMatch(/tidak lengkap/);
    expect(readFileSync(join(d, "unit/seneschal.service"), "utf8")).toContain("/baru"); // tak disentuh
    r = jalan(d, "pulihkan", join(d, "lain.bak"));
    expect(r.out).toMatch(/^GAGAL: cadangan harus/);
    // S7: TS hanya format tahap 0 (tanpa '/', '..', glob).
    for (const ts of ["T", "../x", "20261208T120000Z/..", "2026*"]) {
      r = jalan(d, "pulihkan", join(d, "root", `seneschal-m5b-${ts}.bak`));
      expect(r.out, ts).toMatch(/^GAGAL: cadangan harus/);
    }
    // S7: .status di luar nilai dikenal → GAGAL sebelum mutasi.
    d = akar();
    b = cadangan(d, { unit: true, status: "UnitFileState=masked\nActiveState=active\n" });
    r = jalan(d, "pulihkan", b);
    expect(r.out).toBe(".status UnitFileState tak dikenal: 'masked'\n".replace(/^/, "GAGAL: "));
    expect(r.st("aktif")).toBe("active"); // belum di-stop
    expect(readFileSync(join(d, "unit/seneschal.service"), "utf8")).toContain("/baru");
    r = jalan(d, "hapus");
    expect(r.out).toMatch(/^GAGAL: pemakaian/);
  });
});

describe("m5b m6: skrip kuota (tanpa jaringan) dan pembacaan jeda.json", () => {
  const t = tahap("m6");
  const py = t.slice(t.indexOf("\n", t.indexOf("<<'PY' || rc=$?")) + 1, t.indexOf("\nPY\n"));
  const PRELUDE = `import io, json, os, urllib.error, urllib.request
class _O:
    def open(s, q, timeout=0):
        assert q.get_header("Authorization") == "Bearer token-uji"
        assert q.get_header("Anthropic-beta") == "oauth-2025-04-20"
        k = os.environ["KODE"]
        if k != "200":
            raise urllib.error.HTTPError(q.full_url, int(k), "x", {}, None)
        return io.BytesIO(os.environ["JAWAB"].encode())
${CEK_OPENER}def _b(*h):
    _cek_opener(h)
    return _O()
urllib.request.build_opener = _b
`;
  let k = 0;
  function kuota(kode: string, jawab: object = {}) {
    const f = join(tmp.akar, `oauth-${k++}`);
    writeFileSync(f, "token-uji\n");
    const r = spawnSync("python3", ["-I", "-", f, "40"], {
      input: PRELUDE + py,
      encoding: "utf8",
      env: { PATH: process.env.PATH, KODE: kode, JAWAB: JSON.stringify(jawab), PY_OPENER },
    });
    expect(r.stdout + r.stderr).not.toContain("token-uji");
    return r.status;
  }
  it.each([
    [
      "di bawah ambang, credits mati",
      "200",
      { seven_day: { utilization: 12 }, extra_usage: { is_enabled: false } },
      0,
    ],
    ["di bawah ambang, tanpa extra_usage", "200", { seven_day: { utilization: 39.9 } }, 0],
    ["tepat di ambang", "200", { seven_day: { utilization: 40 } }, 1],
    ["seven_day hilang", "200", { five_hour: { utilization: 1 } }, 1],
    [
      "credits menyala",
      "200",
      { seven_day: { utilization: 1 }, extra_usage: { is_enabled: true } },
      4,
    ],
    ["setup-token tanpa scope (401)", "401", {}, 3],
    ["403", "403", {}, 3],
    ["galat server", "500", {}, 5],
  ] as const)("%s → kode %s", (_n, kode, jawab, harus) => {
    expect(kuota(kode, jawab)).toBe(harus);
  });
  it("kode 3 lulus hanya dengan pernyataan KUOTA-DIKONFIRMASI; argumen ke-3 wajib", () => {
    expect(t).toContain("case ${3:-} in KUOTA-DIKONFIRMASI | TANPA) ;;");
    expect(t).toMatch(/3\)\n\s+if \[ "\$\{3:-\}" = KUOTA-DIKONFIRMASI \]; then/);
    expect(t).toMatch(/4\) lapor no "USAGE CREDITS MENYALA/);
    expect(t).toMatch(/\*\) lapor no "kuota mingguan/);
  });
  it("jeda.json: tak ada/terjeda → 0; symlink, direktori, rusak, terjeda:false → 1", () => {
    const jeda = skrip.slice(
      skrip.indexOf("JEDA_PY='") + 9,
      skrip.indexOf("'\n", skrip.indexOf("JEDA_PY='")),
    );
    const d = join(tmp.akar, "jeda");
    mkdirSync(d);
    const cek = (nama: string) => spawnSync("python3", ["-I", "-c", jeda, join(d, nama)]).status;
    expect(cek("tak-ada")).toBe(0);
    writeFileSync(join(d, "ya"), JSON.stringify({ versi: 1, terjeda: true }));
    expect(cek("ya")).toBe(0);
    writeFileSync(join(d, "tidak"), JSON.stringify({ versi: 1, terjeda: false }));
    expect(cek("tidak")).toBe(1);
    writeFileSync(join(d, "rusak"), "{");
    expect(cek("rusak")).toBe(1);
    symlinkSync(join(d, "ya"), join(d, "tautan"));
    expect(cek("tautan")).toBe(1);
    mkdirSync(join(d, "dir"));
    expect(cek("dir")).toBe(1);
  });
});

describe("m5b m5: fungsi.sh (argumen konfigurasi, drop-in, gerbang kode, petunjuk)", () => {
  const FUNGSI = join(DEPLOY, "m5b/fungsi.sh");
  const sh = (skrip: string, ...arg: string[]) => {
    const r = spawnSync(
      "sh",
      ["-c", `gagal() { echo "GAGAL: $*"; exit 99; }\n. "$0"\n${skrip}`, FUNGSI, ...arg],
      { encoding: "utf8" },
    );
    return { status: r.status, out: r.stdout + r.stderr };
  };
  const urai = (...arg: string[]) => sh('urai_konfig_m5 "$@" && echo OK', ...arg);
  const WAJIB = ["REPO=adamramadhn/seneschal-oss", "PROJECT=PRJ-1", "AKUN_GITHUB=seneschal-bot"];
  it("drop-in: hanya SENESCHAL_* yang diberikan, urutan tetap, kepala TS/SHA", () => {
    const r = sh(
      'urai_konfig_m5 "$@" && isi_konfig_m5 T1 abc',
      ...WAJIB,
      "SESI_PER_HARI=0",
      "PWA_CGROUP=/system.slice/hermes-client.service",
      "AMBANG_MINGGUAN_MAKS=90",
      "PROBE_PER_HARI=12",
      "LEPAS_BILA_AMBANG_DINAIKKAN=1",
    );
    expect(r.out).toBe(
      [
        "# Dibuat tahap m5 M5b (TS T1, SHA abc). NON-RAHASIA; rahasia hanya lewat LoadCredential.",
        "[Service]",
        'Environment="SENESCHAL_REPO=adamramadhn/seneschal-oss"',
        'Environment="SENESCHAL_PROJECT=PRJ-1"',
        'Environment="SENESCHAL_AKUN_GITHUB=seneschal-bot"',
        'Environment="SENESCHAL_SESI_PER_HARI=0"',
        'Environment="SENESCHAL_PWA_CGROUP=/system.slice/hermes-client.service"',
        'Environment="SENESCHAL_AMBANG_MINGGUAN_MAKS=90"',
        'Environment="SENESCHAL_PROBE_PER_HARI=12"',
        'Environment="SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN=1"',
        "",
      ].join("\n"),
    );
  });
  it("instalasi yang ada tanpa kunci kuota: drop-in tak memuatnya (bawaan daemon 80 / 24 berlaku)", () => {
    const r = sh('urai_konfig_m5 "$@" && isi_konfig_m5 T1 abc', ...WAJIB);
    expect(r.out).not.toContain("AMBANG_MINGGUAN_MAKS");
    expect(r.out).not.toContain("PROBE_PER_HARI");
  });
  it("struktur argumen: wajib, kunci tak dikenal/ganda/kosong, bukan KUNCI=NILAI → GAGAL", () => {
    expect(urai(...WAJIB).out).toBe("OK\n");
    expect(urai(...WAJIB.slice(1)).out).toMatch(/^GAGAL: REPO/);
    expect(urai(...WAJIB.slice(0, 2)).out).toMatch(/^GAGAL: AKUN_GITHUB/);
    expect(urai(...WAJIB, "TOKEN=x").out).toBe("GAGAL: kunci m5 tak dikenal: TOKEN\n");
    expect(urai(...WAJIB, "PROJECT=PRJ-2").out).toBe("GAGAL: kunci m5 ganda: PROJECT\n");
    expect(urai(...WAJIB, "WORKFLOW_CI=").out).toBe("GAGAL: nilai WORKFLOW_CI kosong\n");
    expect(urai(...WAJIB, "SESI_PER_HARI").out).toMatch(/bukan KUNCI=NILAI/);
    // Nilai yang bisa merusak drop-in (spasi, kutip, %, $, newline) ditolak pola.
    for (const v of ["a b", 'a"b', "a%b", "a$b", "a\nb"])
      expect(urai(...WAJIB, `WORKFLOW_CI=${v}`).status, v).toBe(99);
  });
  /** Paritas pola shell ↔ uraiKonfigPerakitan (TS, definitif): hasil terima/tolak sama untuk tiap nilai. */
  const KASUS: [string, string[]][] = [
    [
      "AKUN_GITHUB",
      [
        "seneschal-bot",
        "a",
        "dependabot[bot]",
        "a-b-c",
        "-a",
        "a-",
        "a_b",
        "x".repeat(39),
        "x".repeat(40),
        "a[bot]x",
        "a\nb",
      ],
    ],
    ["CAIRN_MC2", ["0", "1", "2", "01", "true"]],
    ["SESI_PER_HARI", ["0", "20", "10000", "10001", "007", "99999", "-1", "1e3"]],
    [
      "AMBANG_MINGGUAN_MAKS",
      ["1", "80", "100", "101", "0", "08", "-1", "1e2", "80.5", "1000", "99999", "abc", "8 0"],
    ],
    ["LEPAS_BILA_AMBANG_DINAIKKAN", ["0", "1", "2", "01", "true", "-1", ""]],
    ["PROBE_PER_HARI", ["0", "24", "1000", "1001", "024", "-1", "1e3", "2.5", "99999", "x"]],
    ["WORKFLOW_CI", ["ci.yml", "a", ".ci", "a/b", "c".repeat(100), "c".repeat(101)]],
    ["PWA_USER", ["hermes-pwa", "_x", "Hermes", "1abc", "a".repeat(32), "a".repeat(33)]],
    [
      "PWA_CGROUP",
      [
        "/system.slice/hermes-client.service",
        "/a/./b",
        "/a/../b",
        "/a/..",
        "rel/path",
        "/a b",
        "/a@b_c.d-e",
        "/a\n/b",
      ],
    ],
  ];
  it.each(KASUS)("paritas %s dengan uraiKonfigPerakitan", (k, nilai) => {
    for (const v of nilai) {
      let ts = true;
      try {
        uraiKonfigPerakitan({ SENESCHAL_AKUN_GITHUB: "seneschal-bot", [`SENESCHAL_${k}`]: v });
      } catch {
        ts = false;
      }
      const args =
        k === "AKUN_GITHUB" ? [...WAJIB.slice(0, 2), `${k}=${v}`] : [...WAJIB, `${k}=${v}`];
      expect(urai(...args).status === 0, `${k}=${v}`).toBe(ts);
    }
  });
  it("paritas PROJECT dengan uraiKonfigDaemon; REPO: pola bentuk (repo terdaftar dicek dist di m5)", () => {
    for (const v of ["PRJ-1", "PRJ-123456789", "PRJ-0", "PRJ-01", "prj-1", "PRJ-1234567890"]) {
      let ts = true;
      try {
        uraiKonfigDaemon(["--status-dir", "/x"], {
          SENESCHAL_REPO: "adamramadhn/seneschal-oss",
          SENESCHAL_PROJECT: v,
        });
      } catch {
        ts = false;
      }
      expect(
        urai("REPO=adamramadhn/seneschal-oss", `PROJECT=${v}`, "AKUN_GITHUB=a").status === 0,
        v,
      ).toBe(ts);
    }
    // Repo terdaftar lolos pola shell (lapis definitif = uraiKonfigDaemon dari dist).
    expect(urai("REPO=adamramadhn/hermes-client-oss", "PROJECT=PRJ-2", "AKUN_GITHUB=a").out).toBe(
      "OK\n",
    );
    expect(urai("REPO=tanpa-garis-miring", "PROJECT=PRJ-2", "AKUN_GITHUB=a").status).toBe(99);
  });
  it("gerbang kode: repo ini (perakitan #111 + jembatan #112 + PWA #113 di main) lolos; fixture kurang → daftar", () => {
    const akar = join(DEPLOY, "..");
    expect(sh('gerbang_kode "$1" && echo LOLOS', akar).out).toBe("LOLOS\n");
    const d = join(tmp.akar, "gerbang");
    mkdirSync(join(d, "packages/orchestrator/src/daemon"), { recursive: true });
    const cli = join(d, "packages/orchestrator/src/cli.ts");
    const per = join(d, "packages/orchestrator/src/daemon/perakitan.ts");
    writeFileSync(cli, "jalankanDaemonCli(argv.slice(1), io)\n");
    writeFileSync(per, "");
    let r = sh('gerbang_kode "$1"', d);
    expect(r.status).toBe(1);
    expect(r.out).toBe(
      " perakitan(#111:cli→perakitanProduksi) perakitan(#111:periksaPerakitan) jembatan(#112) pwa(#113)\n",
    );
    writeFileSync(cli, "jalankanDaemonCli(argv.slice(1), io, perakitanProduksi())\n");
    writeFileSync(
      per,
      "export function periksaPerakitan(\nconst JALUR_PWA_BAWAAN = 1; env.SENESCHAL_PWA_USER\n",
    );
    r = sh('gerbang_kode "$1"', d);
    expect(r.out).toBe(" jembatan(#112)\n");
    // Identifier jembatan ada tetapi berkas daemon/jembatan.ts (#112) tidak → tetap kurang.
    writeFileSync(
      per,
      "export function periksaPerakitan(\nJALUR_JEMBATAN_BAWAAN JALUR_PWA_BAWAAN SENESCHAL_PWA_USER\n",
    );
    expect(sh('gerbang_kode "$1"', d).out).toBe(" jembatan(#112)\n");
    writeFileSync(join(d, "packages/orchestrator/src/daemon/jembatan.ts"), "");
    writeFileSync(
      per,
      "export function periksaPerakitan(\nJALUR_JEMBATAN_BAWAAN JALUR_PWA_BAWAAN SENESCHAL_PWA_USER\n",
    );
    expect(sh('gerbang_kode "$1" && echo LOLOS', d).out).toBe("LOLOS\n");
  });
  it("petunjuk galat per kode titik masuk", () => {
    for (const [k, frasa] of [
      ["PERAKITAN_TIDAK_LENGKAP", "MS2 tahap 6/8 dan m3"],
      ["KONFIG_DAEMON_TIDAK_VALID", "argumen m5"],
      ["RAHASIA_DI_ENV", "show-environment"],
      ["KREDENSIAL_TIDAK_VALID", "m2"],
      ["LAIN", "journalctl -u seneschal.service"],
    ] as const)
      expect(sh('petunjuk_galat "$1"', k).out, k).toContain(frasa);
  });
});

describe("m5b m5: ekstrak_dist dan periksa_staging (W1 review #114)", () => {
  const FUNGSI = join(DEPLOY, "m5b/fungsi.sh");
  const sh = (skrip: string, ...arg: string[]) => {
    const r = spawnSync("sh", ["-c", `. "$0"\n${skrip}`, FUNGSI, ...arg], { encoding: "utf8" });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  let k = 0;
  /** Bangun tar uji dengan python tarfile (tipe entri bebas, tanpa perlu root). */
  function tar(entri: [string, string, string?][]) {
    const f = join(tmp.akar, `dist-${k++}.tar`);
    const py = `import io, sys, tarfile, json
e = json.loads(sys.argv[2])
with tarfile.open(sys.argv[1], "w") as t:
    for nama, jenis, isi in e:
        i = tarfile.TarInfo(nama)
        if jenis == "d":
            i.type = tarfile.DIRTYPE; i.mode = 0o777; t.addfile(i)
        elif jenis == "f":
            b = (isi or "").encode(); i.size = len(b); i.mode = 0o4777; t.addfile(i, io.BytesIO(b))
        elif jenis == "l":
            i.type = tarfile.SYMTYPE; i.linkname = isi; t.addfile(i)
        elif jenis == "h":
            i.type = tarfile.LNKTYPE; i.linkname = isi; t.addfile(i)
        elif jenis == "c":
            i.type = tarfile.CHRTYPE; t.addfile(i)
        elif jenis == "p":
            i.type = tarfile.FIFOTYPE; t.addfile(i)
`;
    const r = spawnSync("python3", [
      "-I",
      "-c",
      py,
      f,
      JSON.stringify(entri.map(([a, b, c]) => [a, b, c ?? null])),
    ]);
    expect(r.status, String(r.stderr)).toBe(0);
    return f;
  }
  const SAH: [string, string, string?][] = [
    ["dist", "d"],
    ["dist/bin", "d"],
    ["dist/bin/seneschal.js", "f", "console.log(1)"],
    ["dist/index.d.ts", "f", "export {}"],
    ["dist/index.js.map", "f", "{}"],
  ];
  it("tar sah: hanya dir 0755 + berkas 0644 (mode tar diabaikan), isi persis; tujuan yang sudah ada ditolak", () => {
    const t = tar(SAH);
    const tujuan = join(tmp.akar, `staging-${k++}`);
    expect(sh('ekstrak_dist "$1" "$2" && echo OK', t, tujuan).out).toBe("OK\n");
    expect(readFileSync(join(tujuan, "bin/seneschal.js"), "utf8")).toBe("console.log(1)");
    expect(statSync(join(tujuan, "bin/seneschal.js")).mode & 0o7777).toBe(0o644);
    expect(statSync(join(tujuan, "bin")).mode & 0o7777).toBe(0o755);
    expect(sh('ekstrak_dist "$1" "$2"', t, tujuan).out).toContain("tujuan sudah ada");
    expect(sh('periksa_staging "$1" "$2" && echo OK', tujuan, String(process.getuid?.())).out).toBe(
      "OK\n",
    );
  });
  it.each([
    ["symlink", [...SAH, ["dist/x.js", "l", "/etc/passwd"]], "bukan berkas biasa"],
    ["hardlink", [...SAH, ["dist/y.js", "h", "dist/index.d.ts"]], "bukan berkas biasa"],
    ["device", [...SAH, ["dist/z.js", "c"]], "bukan berkas biasa"],
    ["fifo", [...SAH, ["dist/f.js", "p"]], "bukan berkas biasa"],
    ["..", [...SAH, ["dist/../x.js", "f", "x"]], "jalur tak sah"],
    ["absolut", [...SAH, ["/dist/x.js", "f", "x"]], "jalur tak sah"],
    ["di luar dist", [...SAH, ["lain/x.js", "f", "x"]], "jalur tak sah"],
    ["sufiks", [...SAH, ["dist/x.sh", "f", "x"]], "sufiks tak diizinkan"],
    [
      "tanpa bin/seneschal.js",
      SAH.filter(([n]) => !n.endsWith("seneschal.js")),
      "seneschal.js tidak ada",
    ],
  ] as [string, [string, string, string?][], string][])("tar %s → ditolak", (_n, entri, pesan) => {
    const tujuan = join(tmp.akar, `staging-${k++}`);
    const r = sh('ekstrak_dist "$1" "$2"', tar(entri), tujuan);
    expect(r.status).toBe(1);
    expect(r.out).toContain(pesan);
  });
  it("periksa_staging: symlink, setuid, tulis grup, atau pemilik lain → kode 1 + jalur", () => {
    const uid = String(process.getuid?.());
    const buat = () => {
      const d = join(tmp.akar, `periksa-${k++}`);
      mkdirSync(join(d, "dist"), { recursive: true });
      writeFileSync(join(d, "dist/a.js"), "x");
      return d;
    };
    let d = buat();
    symlinkSync("/etc/passwd", join(d, "dist/l.js"));
    expect(sh('periksa_staging "$1" "$2"', d, uid).out).toMatch(
      /^bukan berkas\/direktori: .*l\.js/,
    );
    d = buat();
    chmodSync(join(d, "dist/a.js"), 0o4644);
    expect(sh('periksa_staging "$1" "$2"', d, uid).out).toMatch(
      /^setuid\/setgid\/tulis g\/o: .*a\.js/,
    );
    d = buat();
    chmodSync(join(d, "dist"), 0o775);
    expect(sh('periksa_staging "$1" "$2"', d, uid).status).toBe(1);
    d = buat();
    const lain = uid === "0" ? "1" : "0";
    expect(sh('periksa_staging "$1" "$2"', d, lain).out).toMatch(/^bukan milik uid/);
  });
});

describe("m5b m5: pengerasan systemd-run (#114 susulan)", () => {
  const m5 = tahap("m5");
  /** Potongan setiap pemanggilan systemd-run sampai penanganan galatnya (`|| gagal`/`|| {`/`|| rc=`). */
  const panggil = [
    ...m5.matchAll(/^\s*systemd-run --quiet [\s\S]*?(?:\|\| gagal|\|\| \{|\|\| rc=)/gm),
  ].map((m) => m[0]);
  it("setiap systemd-run memakai --expand-environment=no; literal perintah unit tanpa ${ dan $$", () => {
    expect(panggil).toHaveLength(3); // pra-cek, build, validasi konfigurasi
    for (const p of panggil) {
      expect(p).toContain("--expand-environment=no");
      const literal = p.match(/'[^']*'/g) ?? [];
      expect(literal.length, p.slice(0, 80)).toBeGreaterThan(0);
      for (const l of literal) {
        expect(l).not.toContain("${");
        expect(l).not.toContain("$$");
      }
    }
  });
  it("build: IPAddressDeny metadata/privat + loopback kecuali stub DNS + RestrictAddressFamilies; validasi tanpa jaringan", () => {
    const build = panggil.find((p) => p.includes("seneschal-bangun-")) ?? "";
    expect(build).toContain(
      '-p "IPAddressDeny=169.254.0.0/16 fe80::/10 224.0.0.0/4 ff00::/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fc00::/7"',
    );
    expect(build).toContain('-p "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6"');
    // Review #118: loopback (layanan lokal lain/Cairn) tertutup kecuali stub DNS; nama `localhost` di -p sendiri.
    expect(build).toContain("-p IPAddressDeny=localhost -p IPAddressAllow=127.0.0.53/32");
    expect(build.match(/IPAddressAllow=/g)?.length).toBe(1);
    expect(build).not.toMatch(/"IPAddressDeny=[^"]*(localhost|any|127\.)/);
    // systemd-run 259 menolak nama prefix di -p (percobaan 3 M5b): hanya CIDR eksplisit.
    expect(build).not.toMatch(/IPAddressDeny=[^"]*(link-local|multicast)/);
    const konfig = panggil.find((p) => p.includes("seneschal-konfig-")) ?? "";
    expect(konfig).toContain("-p PrivateNetwork=yes");
  });
  it("unit sisa dihentikan sebelum build; pra-cek DynamicUser wajib meneruskan kode 3", () => {
    const iStop = m5.indexOf(
      'systemctl stop "seneschal-bangun-$TS.service" "seneschal-konfig-$TS.service" 2>/dev/null || true',
    );
    const iBuild = m5.indexOf('--unit="seneschal-bangun-$TS"');
    expect(iStop).toBeGreaterThan(-1);
    expect(iStop).toBeLessThan(iBuild);
    const pra = panggil[0] ?? "";
    expect(pra).toContain("-p DynamicUser=yes /bin/sh -c 'exit 3'");
    expect(m5).toContain(
      '[ "$rc" = 3 ] || gagal "systemd-run --wait --pipe DynamicUser tak meneruskan kode keluar',
    );
    expect(m5.indexOf("/bin/sh -c 'exit 3'")).toBeLessThan(iBuild);
  });
});

describe("m4 matriks daemon: IP lewat UDP sendto dan izin credential semantik (host 8 Des)", () => {
  const m = readFileSync(MATRIKS, "utf8");
  /** Isi variabel shell berkutip tunggal `NAMA='…'` (multi-baris) dari matriks-daemon.sh. */
  const varPy = (nama: string) => {
    const a = m.indexOf(`${nama}='`) + nama.length + 2;
    return m.slice(a, m.indexOf("'\n", a));
  };
  it("IPAddressDeny diuji dengan UDP sendto (EPERM wajib) + kontrol 127.0.0.53, bukan connect TCP", () => {
    expect(m).not.toMatch(/s\.connect\(\(sys\.argv\[1\], 80\)\)/);
    expect(varPy("KIRIM_UDP")).toContain("s.sendto(");
    expect(m).toContain(
      "for ip in 169.254.169.254 10.0.0.1 172.16.0.1 192.168.1.1 100.64.0.1 fd00::1; do",
    );
    // W1 review #117: EPERM di dalam unit tak lagi diklaim "ditolak eBPF" oleh matriks; hanya dicatat.
    expect(m).toContain('echo "# udp-dalam $ip $rc"');
    expect(m).not.toContain("ditolak eBPF (EPERM)");
    // Driver memakai salinan PERSIS KIRIM_UDP untuk kontrol dari luar cgroup.
    const f = readFileSync(join(DEPLOY, "m5b/fungsi.sh"), "utf8");
    const a = f.indexOf("KIRIM_UDP='") + "KIRIM_UDP='".length;
    expect(f.slice(a, f.indexOf("'\n", a))).toBe(varPy("KIRIM_UDP"));
    expect(m).toContain(
      'cek "kontrol: UDP ke stub DNS 127.0.0.53 diizinkan (bukan EPERM)" python3 -I -c "$KIRIM_UDP" 127.0.0.53',
    );
  });
  it.each([
    ["EPERM (drop eBPF)", "PermissionError()", 3],
    ["tanpa rute (ENETUNREACH)", "OSError(errno.ENETUNREACH, 'x')", 4],
    ["galat lain", "OSError(errno.EIO, 'x')", 1],
    ["terkirim", "None", 0],
  ] as const)("KIRIM_UDP: %s → kode %s", (_n, galat, kode) => {
    const prelude = `import errno, socket
class _S:
    def __init__(s, *a): pass
    def sendto(s, *a):
        e = ${galat}
        if e is not None:
            raise e
socket.socket = _S
`;
    const r = spawnSync("python3", ["-I", "-", "10.0.0.1"], {
      input: prelude + varPy("KIRIM_UDP"),
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(kode);
  });

  const setfacl = spawnSync("sh", ["-c", "command -v setfacl"]).status === 0;
  it.skipIf(!setfacl)(
    "PY_ACL: bentuk systemd v259 (0700 + ACL user:uid:r-x, stat 750) lulus; cek lama & 077 gagal",
    () => {
      const d = join(tmp.akar, "acl-sd");
      mkdirSync(d, { mode: 0o700 });
      writeFileSync(join(d, "github-token"), "x", { mode: 0o400 });
      const uid = String(process.getuid?.());
      const gid = String(process.getgid?.());
      expect(spawnSync("setfacl", ["-m", `u:${uid}:rx`, d]).status).toBe(0);
      expect(spawnSync("setfacl", ["-m", `u:${uid}:r`, join(d, "github-token")]).status).toBe(0);
      expect(statSync(d).mode & 0o777).toBe(0o750); // mask tampil di bit grup → cek lama gagal di host
      expect((statSync(d).mode & 0o077) === 0).toBe(false);
      const r = spawnSync(
        "python3",
        ["-I", "-c", varPy("PY_ACL"), uid, gid, d, join(d, "github-token")],
        {
          encoding: "utf8",
        },
      );
      expect(r.status, r.stdout).toBe(0);
      expect(r.stdout).toContain(`2:${uid}:5`);
    },
  );
  it.skipIf(!setfacl)(
    "PY_ACL: user lain, grup bernama, group_obj berizin, bit other → GAGAL",
    () => {
      const uid = String(process.getuid?.());
      const gid = String(process.getgid?.());
      let k = 0;
      for (const [acl, mode, pesan] of [
        ["u:65534:rx", 0o700, "entri user bernama 65534"],
        ["g:65534:rx", 0o700, "entri grup bernama 65534"],
        [`u:${uid}:rx,g::rx`, 0o700, "entri tag 4 berizin 5"], // ACL extended + group_obj berizin
        [`u:${uid}:rx`, 0o705, "bit other ada"],
      ] as const) {
        const d = join(tmp.akar, `acl-buruk-${k++}`);
        mkdirSync(d);
        chmodSync(d, mode);
        expect(spawnSync("setfacl", ["-m", acl, d]).status).toBe(0);
        const r = spawnSync("python3", ["-I", "-c", varPy("PY_ACL"), uid, gid, d], {
          encoding: "utf8",
        });
        expect(r.status, acl).toBe(1);
        expect(r.stdout).toContain(pesan);
      }
    },
  );
  it("PY_ACL tanpa ACL (fallback chown): bit grup hanya bila grup = gid unit", () => {
    const uid = String(process.getuid?.());
    const gid = String(process.getgid?.());
    const d = join(tmp.akar, "acl-tanpa");
    mkdirSync(d, { mode: 0o750 });
    chmodSync(d, 0o750);
    const jalan = (g: string) =>
      spawnSync("python3", ["-I", "-c", varPy("PY_ACL"), uid, g, d], { encoding: "utf8" });
    expect(jalan(gid).status).toBe(0);
    expect(jalan("99999").stdout).toContain("tanpa ACL, grup");
    // Cek lama (gagal di host karena mask ACL di bit grup) tak ada lagi.
    expect(m).not.toMatch(/stat -c 0%a "\$1"\) & 077/);
  });
  it("jabat tangan m4: .siap di dir unit, balasan selesai di dir MILIK ROOT; start --no-block + uji fungsional", () => {
    expect(m).toContain(': >"/var/lib/seneschal/.matriks-kred-$ID.siap"');
    expect(m).toContain('test -e "/run/seneschal-matriks-kred-$ID/selesai"');
    const t = tahap("m4");
    expect(t).toContain("S=/var/lib/seneschal/.matriks-kred-$id");
    expect(t).toContain('install -d -o root -g root -m 0755 "$R"');
    // S1 review #117: root tak pernah menulis ke /var/lib/seneschal (bisa ditulis seneschal: symlink tanaman).
    expect(t).not.toMatch(/>\s*"\$S\./);
    expect(t).toContain(': >"$R/selesai"');
    expect(t).toContain("systemctl start --no-block seneschal.service");
    expect(t).toContain(
      'kred_fungsional /run/credentials/seneschal.service >"$L-matriks-daemon-kred.log"',
    );
    expect(t.indexOf("kred_fungsional")).toBeLessThan(t.indexOf(': >"$R/selesai"'));
    // S3: "unit selesai" = tanpa job + invocation baru + inactive/failed (bukan inactive sesaat sesudah start).
    expect(t).toContain("j=$(systemctl show -P Job seneschal.service 2>/dev/null)");
    expect(t).toContain('[ -n "$v" ] && [ "$v" != "$inv0" ]');
    expect(t).toContain('while [ ! -e "$S.siap" ] && [ "$i" -lt 1200 ] && ! selesai_unit; do');
    // W1 + S2: keputusan IP di driver; jumlah bukti persis.
    expect(t).toContain('ip_bukti "$L-matriks-daemon.log" "$deny" >"$L-matriks-daemon-ip.log"');
    expect(t).toContain("nk=$(grep -c '^ok - credential' \"$L-matriks-daemon-kred.log\")");
    expect(t).toContain("ni=$(grep -c '^ok - IPAddressDeny [0-9]' \"$L-matriks-daemon-ip.log\")");
    expect(t).toContain('[ "$nk" = 5 ] && [ "$ni" = 5 ]');
    // Catatan: bereskan menghentikan unit sebelum membuang drop-in.
    expect(t).toMatch(
      /bereskan\(\) \{\n[^}]*systemctl stop seneschal\.service 2>\/dev\/null \|\| true\n[^}]*rm -f "\$D\/99-matriks\.conf"/,
    );
  });
  it("PY_ACL: tag ACL tak dikenal → GAGAL (xattr tiruan)", () => {
    const d = join(tmp.akar, "acl-tag");
    mkdirSync(d, { mode: 0o700 });
    chmodSync(d, 0o700);
    // Header versi 2 + entri USER_OBJ(1) rwx + entri tag 64 (tak dikenal).
    const prelude = `import os, struct
_x = struct.pack("<I", 2) + struct.pack("<HHI", 1, 7, 0xFFFFFFFF) + struct.pack("<HHI", 64, 0, 0)
os.getxattr = lambda *a, **k: _x
`;
    const r = spawnSync(
      "python3",
      ["-I", "-", String(process.getuid?.()), String(process.getgid?.()), d],
      {
        input: prelude + varPy("PY_ACL"),
        encoding: "utf8",
      },
    );
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("tag ACL tak dikenal 64");
  });
});

describe("m4 kred_fungsional (setpriv tiruan; uji nyata butuh root)", () => {
  const FUNGSI = join(DEPLOY, "m5b/fungsi.sh");
  let k = 0;
  /** Direktori credential tiruan + PATH dengan setpriv tiruan: MODE mengatur jawaban untuk uid nobody. */
  function siap(mode: "tolak" | "izin" | "lain" | "exec", isi = "matriks-dummy-github-token") {
    const d = join(tmp.akar, `kred-${k++}`);
    const kred = join(d, "kred");
    mkdirSync(kred, { recursive: true });
    for (const n of ["github-token", "cairn-agent-token", "cairn-system-token"])
      writeFileSync(join(kred, n), n === "github-token" ? isi : "x");
    mkdirSync(join(d, "bin"));
    writeFileSync(
      join(d, "bin/setpriv"),
      `#!/bin/sh
case $1 in --reuid=65534)
  case ${mode} in
  tolak)
    while [ "$1" != -- ]; do shift; done
    shift
    case $1 in
    ls) echo "ls: cannot open directory '$2': Permission denied" >&2 ;;
    *) echo "$1: $2: Permission denied" >&2 ;;
    esac
    exit 2 ;;
  exec) echo "setpriv: failed to execute ls: Permission denied" >&2; exit 127 ;;
  lain) echo "No such file or directory" >&2; exit 1 ;;
  esac ;;
esac
while [ "$1" != -- ]; do shift; done
shift
exec "$@"
`,
      { mode: 0o755 },
    );
    writeFileSync(join(d, "bin/id"), "#!/bin/sh\necho 65534\n", { mode: 0o755 });
    return { d, kred };
  }
  const jalan = (d: string, kred: string) =>
    spawnSync("sh", ["-c", '. "$0"\nkred_fungsional "$1"', FUNGSI, kred], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(d, "bin")}:${process.env.PATH}` },
    }).stdout;
  it("nobody ditolak Permission denied + seneschal bisa membaca → semua ok", () => {
    const { d, kred } = siap("tolak");
    const o = jalan(d, kred);
    expect(o).not.toMatch(/^not ok/m);
    expect(o.match(/^ok - /gm)?.length).toBe(5);
  });
  it("nobody bisa membaca → not ok; gagal bukan karena izin → not ok; kontrol salah → not ok; dir hilang → not ok", () => {
    let s = siap("izin");
    expect(jalan(s.d, s.kred)).toMatch(/^not ok - credential: nobody bisa list/m);
    s = siap("lain");
    expect(jalan(s.d, s.kred)).toMatch(
      /^not ok - credential: list nobody gagal bukan karena izin/m,
    );
    // S4 review #117: "Permission denied" tanpa jalur (setpriv gagal exec) bukan bukti izin credential.
    s = siap("exec");
    expect(jalan(s.d, s.kred)).toMatch(
      /^not ok - credential: list nobody gagal bukan karena izin: setpriv/m,
    );
    expect(jalan(s.d, s.kred)).not.toMatch(/^ok - credential: nobody/m);
    s = siap("tolak", "isi-lain");
    expect(jalan(s.d, s.kred)).toMatch(
      /^not ok - credential: kontrol, user unit seneschal TAK bisa membaca/m,
    );
    expect(jalan(s.d, join(s.d, "tidak-ada"))).toMatch(
      /^not ok - credential fungsional: .* tidak ada/m,
    );
  });
});

describe("m4 ip_bukti: keputusan IPAddressDeny di driver (W1 review #117)", () => {
  const FUNGSI = join(DEPLOY, "m5b/fungsi.sh");
  const SEMUA = ["169.254.169.254", "10.0.0.1", "172.16.0.1", "192.168.1.1", "100.64.0.1"];
  // Bentuk `systemctl show -P IPAddressDeny` unit daemon (kata kunci sudah diekspansi systemd).
  const DENY =
    "169.254.0.0/16 fe80::/64 224.0.0.0/4 ff00::/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fc00::/7";
  let k = 0;
  /** dalam: rc per IP dari unit; luar: rc kirim_luar per IP (tiruan, tanpa root/jaringan). */
  function jalan(dalam: Record<string, number>, luar: Record<string, number>, deny = DENY) {
    const log = join(tmp.akar, `ip-${k++}.log`);
    writeFileSync(
      log,
      Object.entries(dalam)
        .map(([ip, rc]) => `# udp-dalam ${ip} ${rc}\n`)
        .join(""),
    );
    const luarSh = Object.entries(luar)
      .map(([ip, rc]) => `"${ip}") return ${rc} ;;`)
      .join(" ");
    const r = spawnSync(
      "sh",
      [
        "-c",
        `. "$0"\nkirim_luar() { case $1 in ${luarSh} *) return 0 ;; esac; }\nip_bukti "$1" "$2"`,
        FUNGSI,
        log,
        deny,
      ],
      { encoding: "utf8" },
    );
    return r.stdout;
  }
  const tiap = (rc: number) => Object.fromEntries(SEMUA.map((ip) => [ip, rc]));
  it("EPERM di unit + terkirim di luar → 5 × ok 'ditolak eBPF'; IPv6 tanpa rute dicatat", () => {
    const o = jalan({ ...tiap(3), "fd00::1": 4 }, tiap(0));
    expect(o.match(/^ok - IPAddressDeny [0-9][^\n]*ditolak eBPF/gm)?.length).toBe(5);
    expect(o).toContain("# IPAddressDeny fd00::1: tanpa rute IPv6");
    expect(o).not.toMatch(/^not ok/m);
  });
  it("penyedia cloud: 169.254.169.254 juga EPERM di luar (netfilter) → bukan 'ditolak eBPF', lulus berdasar konfigurasi", () => {
    const o = jalan({ ...tiap(3), "fd00::1": 4 }, { ...tiap(0), "169.254.169.254": 3 });
    expect(o).toContain(
      "# IPAddressDeny 169.254.169.254: juga EPERM di LUAR unit (netfilter host): tak bisa dibuktikan lewat eBPF, hanya konfigurasi",
    );
    expect(o).not.toMatch(/^ok - IPAddressDeny 169\.254\.169\.254: ditolak eBPF/m);
    expect(o).toMatch(
      /^ok - IPAddressDeny 169\.254\.169\.254: tercakup konfigurasi IPAddressDeny \+ EPERM di unit/m,
    );
    expect(o.match(/^ok - IPAddressDeny [0-9]/gm)?.length).toBe(5);
  });
  it("link-local dihapus dari IPAddressDeny → not ok walau EPERM di dalam dan di luar (netfilter penyedia cloud)", () => {
    const o = jalan(
      { ...tiap(3), "fd00::1": 4 },
      { ...tiap(0), "169.254.169.254": 3 },
      DENY.replace("169.254.0.0/16 fe80::/64 ", ""),
    );
    expect(o).toMatch(
      /^not ok - IPAddressDeny 169\.254\.169\.254: tak tercakup IPAddressDeny unit/m,
    );
    expect(o.match(/^ok - IPAddressDeny [0-9]/gm)?.length).toBe(4);
  });
  it("tidak EPERM di unit, hasil dalam hilang, atau IPv6 ber-rute tak EPERM → not ok", () => {
    let o = jalan({ ...tiap(3), "10.0.0.1": 0, "fd00::1": 4 }, tiap(0));
    expect(o).toMatch(
      /^not ok - IPAddressDeny 10\.0\.0\.1: UDP dari dalam unit tidak EPERM \(rc 0\)/m,
    );
    const { "172.16.0.1": _h, ...tanpa } = tiap(3);
    o = jalan({ ...tanpa, "fd00::1": 4 }, tiap(0));
    expect(o).toMatch(/^not ok - IPAddressDeny 172\.16\.0\.1: hasil dari dalam unit tak ada/m);
    o = jalan({ ...tiap(3), "fd00::1": 0 }, tiap(0));
    expect(o).toMatch(/^not ok - IPAddressDeny fd00::1: UDP dari dalam unit tidak EPERM/m);
    o = jalan({ ...tiap(3), "fd00::1": 3 }, tiap(0));
    expect(o).toMatch(/^ok - IPAddressDeny fd00::1: ditolak eBPF/m);
    expect(o.match(/^ok - IPAddressDeny [0-9]/gm)?.length).toBe(5); // IPv6 tak ikut hitungan IPv4
  });
  it("KP-1: ip_bukti mencetak satu not ok bila tak satu pun IP terbukti ditolak eBPF (semua EPERM di luar, atau semua tanpa rute)", () => {
    const baris = "not ok - IPAddressDeny: tak satu pun IP terbukti ditolak eBPF";
    let o = jalan({ ...tiap(3), "fd00::1": 4 }, tiap(3));
    expect(o.split("\n").filter((l) => l === baris).length).toBe(1);
    expect(o.match(/^not ok/gm)?.length).toBe(1); // satu-satunya not ok
    expect(o).not.toMatch(/ditolak eBPF \(/);
    o = jalan({ ...tiap(3), "fd00::1": 4 }, { ...tiap(4), "fd00::1": 4 });
    expect(o.split("\n").filter((l) => l === baris).length).toBe(1);
    expect(o).not.toMatch(/^ok - IPAddressDeny [0-9][^\n]*ditolak eBPF/m);
  });
  it("KP-2: ip_bukti tak mencetak not ok tambahan bila minimal satu IP terbukti ditolak eBPF", () => {
    const o = jalan({ ...tiap(3), "fd00::1": 4 }, { ...tiap(3), "10.0.0.1": 0 });
    expect(o).not.toContain("tak satu pun IP terbukti ditolak eBPF");
    expect(o.match(/^ok - IPAddressDeny [0-9][^\n]*ditolak eBPF/gm)?.length).toBe(1);
    expect(o).not.toMatch(/^not ok/m);
  });
  it("KP-3: hanya rc 0 di luar unit jadi bukti; rc 1 atau 4 bukan 'ditolak eBPF' → not ok kontrol gagal", () => {
    const o = jalan({ ...tiap(3), "fd00::1": 4 }, { ...tiap(0), "10.0.0.1": 1, "172.16.0.1": 4 });
    expect(o).toMatch(/^not ok - IPAddressDeny 10\.0\.0\.1: kontrol di luar unit gagal \(rc 1\)$/m);
    expect(o).toMatch(
      /^not ok - IPAddressDeny 172\.16\.0\.1: kontrol di luar unit gagal \(rc 4\)$/m,
    );
    expect(o).not.toMatch(/^ok - IPAddressDeny (10\.0\.0\.1|172\.16\.0\.1): ditolak eBPF/m);
    expect(o.match(/^ok - IPAddressDeny [0-9][^\n]*ditolak eBPF/gm)?.length).toBe(3);
  });
});

describe("m6: pemeriksaan bacaan kuota egress (N10)", () => {
  it("direktori /run/seneschal/kuota wajib seneschal-egress:seneschal 2750; 7d.json belum ada = info (bukan gagal); ada = pemilik/grup/mode/bentuk tanpa mencetak nilai", () => {
    const t = tahap("m6");
    expect(t).toContain('"seneschal-egress seneschal 2750"');
    expect(t).toContain('"seneschal-egress seneschal 640"');
    expect(t).toContain('echo "info - kuota: 7d.json belum ada');
    expect(t).toContain('python3 -I -c "$KUOTA_PY" "$kb"');
    expect(t).not.toMatch(/cat "\$kb"|echo .*\$\(cat/);
  });
  it("KUOTA_PY: sah → 0; bentuk/rentang/tipe/symlink/FIFO salah → 1; tak mencetak apa pun", () => {
    const py = skrip.slice(
      skrip.indexOf("KUOTA_PY='") + 10,
      skrip.indexOf("'\n", skrip.indexOf("KUOTA_PY='")),
    );
    const d = dirSementara().akar;
    const jalan = (isi: unknown) => {
      const p = join(d, `k${Math.random().toString(16).slice(2)}.json`);
      writeFileSync(p, typeof isi === "string" ? isi : JSON.stringify(isi));
      const r = spawnSync("python3", ["-I", "-c", py, p], { encoding: "utf8" });
      expect(r.stdout + r.stderr).toBe("");
      return r.status;
    };
    const dibaca = 1_797_000_000_000;
    const sah = {
      versi: 1,
      utilisasi: 0.71,
      resetsAt: dibaca / 1000 + 86400,
      status: "allowed",
      dibaca,
    };
    expect(jalan(sah)).toBe(0);
    expect(jalan({ ...sah, status: null, utilisasi: 1e-5 })).toBe(0);
    for (const x of [
      "{rusak",
      [],
      { ...sah, versi: 2 },
      { ...sah, tambahan: 1 },
      { ...sah, utilisasi: 1.6 },
      { ...sah, utilisasi: "0.5" },
      { ...sah, utilisasi: true },
      { ...sah, resetsAt: dibaca / 1000 + 9 * 86400 },
      { ...sah, resetsAt: dibaca / 1000 - 2 * 86400 },
      { ...sah, resetsAt: dibaca / 1000 + 0.5 },
      { ...sah, status: "ALLOWED" },
      { ...sah, dibaca: 0 },
    ])
      expect(jalan(x), JSON.stringify(x)).toBe(1);
    const p = join(d, "tautan.json");
    writeFileSync(join(d, "asli.json"), JSON.stringify(sah));
    symlinkSync(join(d, "asli.json"), p);
    expect(spawnSync("python3", ["-I", "-c", py, p]).status).toBe(1);
    expect(spawnSync("python3", ["-I", "-c", py, join(d, "tidak-ada.json")]).status).toBe(1);
  });
});
