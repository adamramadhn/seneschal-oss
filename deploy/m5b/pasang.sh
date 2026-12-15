#!/bin/sh
# Pemasangan M5b (daemon Seneschal) per tahap (README "Pemasangan M5b"; dijalankan ROOT oleh Hermes dari
# checkout ter-verifikasi tahap 0 MS2). Pemakaian: sh deploy/m5b/pasang.sh /root/seneschal-ms2-<TS>.env
# <m1..m6> [arg]. Rollback = /usr/local/lib/seneschal/m5b-mundur.sh (dipasang m3; tanpa checkout). Setiap
# galat mencetak "GAGAL: …"; keluar tak terduga juga dilaporkan lewat trap.
set -eu
umask 022
ENVF=${1:-}
T=${2:-}
trap 'rc=$?; [ "$rc" -eq 0 ] || [ "$rc" -eq 99 ] || echo "GAGAL: tahap ${T:-?} berhenti tak terduga (kode $rc); laporkan keluaran di atas"' EXIT
DIR=$(cd "$(dirname "$0")/../.." && pwd)
. "$DIR/deploy/ms2/fungsi.sh"
. "$DIR/deploy/m5b/fungsi.sh"
[ -f "$ENVF" ] || gagal "berkas variabel '$ENVF' tidak ada (jalankan tahap 0)"
# shellcheck source=/dev/null # berkas variabel tahap 0 (TS/SHA/B/CO/IP_HARAP), dibuat root
. "$ENVF"
case $T in m[1-6]) ;; *) gagal "tahap '$T' tidak dikenal (m1..m6)" ;; esac
# Nilai produksi eksplisit: kait tes fungsi.sh tak boleh terwarisi dari env root atau berkas variabel.
PEMILIK_UID=0 AKAR_JALUR=/
[ "${CO:-}" = "$DIR" ] && [ "$CO" = "${B:-}/co" ] ||
  gagal "skrip dijalankan dari $DIR, bukan checkout ${B:-?}/co di berkas variabel"
for d in "$B" "$CO" "$CO/.git"; do cek_dir_root "$d"; done
[ -z "$(find "$CO" \( ! -uid 0 -o -perm /022 \) ! -type l -print -quit 2>/dev/null)" ] ||
  gagal "checkout $CO memuat berkas milik non-root atau bisa ditulis grup/lain"
[ "$(git_aman rev-parse HEAD 2>/dev/null)" = "$SHA" ] || gagal "checkout $CO bukan $SHA"
[ -z "$(git_aman status --porcelain 2>/dev/null)" ] || gagal "checkout $CO berubah (git status tidak bersih)"
[ "$(id -u)" -eq 0 ] || gagal "harus root"
cd "$CO"
L=/root/seneschal-ms2-$TS
U=/etc/systemd/system
SHIM=/usr/local/lib/seneschal/bin/seneschal-mcp-shim
KODE=/usr/local/lib/seneschal/orkestrator
PEER=/usr/local/lib/seneschal/seneschal-peer
CAIRN=http://127.0.0.1:7420
# Opener urllib: tanpa proxy env root dan TANPA mengikuti redirect (header Authorization tak boleh terbawa ke
# asal lain). Dipakai m2 (Cairn) dan m6 (usage).
PY_OPENER='class _TanpaRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None
langsung = urllib.request.build_opener(urllib.request.ProxyHandler({}), _TanpaRedirect())'

# Review #111 S4: helper/wrapper/lib terpasang wajib = checkout (pasca kini mencatat klon.head yang dibaca
# daemon perakitan); beda = MS2 tahap 3 jalur pembaruan belum dijalankan pada SHA ini. Dipakai m1 dan m5.
cek_lib_terpasang() {
  for f in sesi-lib.mjs sesi-wrapper.mjs sesi-helper.mjs egress.mjs resolv-bangun.conf; do
    cmp -s "deploy/lib/$f" "/usr/local/lib/seneschal/$f" || gagal "/usr/local/lib/seneschal/$f beda dari checkout: jalankan MS2 tahap 3 (jalur pembaruan) dulu"
  done
}

# Langsung, tanpa proxy env root (Cairn loopback; hasil tak boleh bergantung pada http_proxy).
kode_http() { curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 10 "$@" 2>/dev/null || echo galat; }

# jeda.json dibaca tanpa mengikuti symlink: tak ada = terjeda (§6.2); berkas biasa {"terjeda": true} = terjeda;
# symlink/bukan berkas biasa/rusak/terjeda:false → bukan "terjeda" untuk gerbang (anomali dilaporkan).
JEDA_PY='import json, os, stat, sys
try:
    fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
except FileNotFoundError:
    sys.exit(0)
except OSError:
    sys.exit(1)
with os.fdopen(fd, "rb") as f:
    if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
        sys.exit(1)
    try:
        o = json.loads(f.read(65536))
    except ValueError:
        sys.exit(1)
sys.exit(0 if isinstance(o, dict) and o.get("terjeda") is True else 1)'

# Bentuk bacaan kuota `7d.json` (tanpa mencetak nilai): berkas biasa tanpa symlink, <= 4 KiB, JSON {versi:1, utilisasi
# 0..1.5, resetsAt bulat dalam [dibaca-1 hari, dibaca+8 hari], status null|enum, dibaca ms}; keluar 0 bila sah.
KUOTA_PY='import json, os, re, stat, sys
try:
    fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
            sys.exit(1)
        o = json.loads(f.read(4097)[:4096])
    ok = isinstance(o, dict) and sorted(o) == ["dibaca", "resetsAt", "status", "utilisasi", "versi"] and o["versi"] == 1
    u, r, d, s = o["utilisasi"], o["resetsAt"], o["dibaca"], o["status"]
    ok = ok and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in (u, r, d))
    ok = ok and 0 <= u <= 1.5 and isinstance(r, int) and isinstance(d, int) and d > 0
    ok = ok and d / 1000 - 86400 <= r <= d / 1000 + 8 * 86400
    ok = ok and (s is None or (isinstance(s, str) and re.fullmatch(r"[a-z][a-z_]{0,31}", s) is not None))
    sys.exit(0 if ok else 1)
except Exception:
    sys.exit(1)'

# Unit daemon harus tidak aktif (matriks/pemasangan mengganti unit di bawahnya).
daemon_berhenti() {
  case $(systemctl show -P ActiveState seneschal.service 2>/dev/null) in
  inactive | failed | "") ;;
  *) gagal "seneschal.service masih aktif; hentikan dulu (systemctl stop seneschal.service) atas izin pemilik" ;;
  esac
}

# Prasyarat M5b (baca saja): pemasangan MS2 + jalur pembaruan (#88/#97/#100/#102) sudah lulus pada TS ini.
m1() {
  grep -qx 'TAHAP 11 OK' "$L.tahap" 2>/dev/null ||
    gagal "tahap 11 MS2 (matriks, WAJIB_SHIM=1) belum OK pada TS $TS; jalankan jalur pembaruan dulu"
  id -u seneschal >/dev/null 2>&1 || gagal "user seneschal tidak ada (MS2 tahap 2)"
  systemctl is-active --quiet seneschal-egress.service || gagal "seneschal-egress tidak aktif (MS2 tahap 7)"
  findmnt -no FSTYPE,OPTIONS /var/spool/seneschal | grep -Eq '^xfs .*prjquota' || gagal "spool bukan XFS prjquota (MS2 tahap 8)"
  for p in "/var/lib/seneschal seneschal 700" "/var/spool/seneschal/karantina seneschal 700"; do
    set -- $p
    [ -d "$1" ] && [ ! -L "$1" ] && [ "$(stat -c '%U %a' "$1")" = "$2 $3" ] ||
      gagal "$1 harus direktori milik $2 mode $3 (MS2 tahap 6/8)"
  done
  # m4 membuat akar/p1/<id> di bawah induk yang sudah ada (tanpa install -d induk implisit 0755).
  for d in /var/spool/seneschal/akar /var/spool/seneschal/akar/p1; do
    [ -d "$d" ] && [ ! -L "$d" ] && [ "$(stat -c '%u %a' "$d")" = "0 711" ] || gagal "$d harus direktori root 0711 (MS2 tahap 8)"
  done
  cek_mode /etc/seneschal 700
  cek_mode /etc/seneschal/github-token 600
  cek_github /etc/seneschal/github-token
  [ -f "$SHIM" ] && cmp -s deploy/lib/seneschal-mcp-shim.cjs "$SHIM" || gagal "shim $SHIM tak ada/beda dari checkout (MS2 tahap 3)"
  cek_jalur_terbuka "$SHIM"
  cmp -s deploy/polkit/10-seneschal.rules /etc/polkit-1/rules.d/10-seneschal.rules || gagal "polkit R1 beda dari checkout (MS2 tahap 6)"
  cek_lib_terpasang
  [ "$(kode_http "$CAIRN/health")" = 200 ] || gagal "Cairn $CAIRN/health bukan 200"
  for b in gh git curl python3 node systemd-analyze gcc; do command -v "$b" >/dev/null || gagal "$b tidak ada"; done
  echo "prasyarat M5b lulus (MS2 TS $TS, SHA $SHA)"
}

# Token Cairn agent + system: disalin root dari /etc/cairn/cairn.env (sumber token Cairn produksi, root) ke
# /etc/seneschal/cairn-{agent,system}-token root 0600 (LoadCredential unit daemon). Tak pernah dicetak.
# Dicek: ≥ 32 karakter tanpa spasi, berbeda satu sama lain dan dari token owner, GET /ledger/projects = 200,
# dan token acak = 401 (endpoint benar-benar memeriksa token). Idempoten: tulis ulang atomik.
m2() {
  sumber=/etc/cairn/cairn.env
  [ -f "$sumber" ] && [ ! -L "$sumber" ] || gagal "$sumber tidak ada atau symlink"
  m=$(stat -c '%u %a' "$sumber")
  [ "${m% *}" = 0 ] && [ $((0${m#* } & 022)) -eq 0 ] || gagal "$sumber harus milik root tanpa tulis g/o (sekarang $m)"
  install -d -m 0700 -o root -g root /etc/seneschal || gagal "install -d /etc/seneschal"
  cek_mode /etc/seneschal 700
  PY_OPENER=$PY_OPENER python3 -I - "$sumber" /etc/seneschal "$CAIRN/ledger/projects" <<'PY' || gagal "token Cairn (kode di atas; isi tak dicetak)"
import os, secrets, sys, urllib.request, urllib.error
sumber, tujuan, url = sys.argv[1], sys.argv[2], sys.argv[3]
nilai = {}
for b in open(sumber, encoding="utf-8"):
    b = b.rstrip("\n")
    for k in ("CAIRN_TOKEN_AGENT", "CAIRN_TOKEN_SYSTEM", "CAIRN_TOKEN_OWNER"):
        if b.startswith(k + "="):
            nilai[k] = b[len(k) + 1:].replace('"', "").replace("'", "")
def keluar(kode):
    print("KODE:", kode)
    sys.exit(1)
for k in ("CAIRN_TOKEN_AGENT", "CAIRN_TOKEN_SYSTEM", "CAIRN_TOKEN_OWNER"):
    v = nilai.get(k, "")
    if len(v) < 32 or any(c.isspace() for c in v) or not v.isprintable():
        keluar(f"{k}_TIDAK_SAH")
if len({nilai["CAIRN_TOKEN_AGENT"], nilai["CAIRN_TOKEN_SYSTEM"], nilai["CAIRN_TOKEN_OWNER"]}) != 3:
    keluar("TOKEN_TIDAK_BERBEDA")
exec(os.environ["PY_OPENER"])  # `langsung`: tanpa proxy env, tanpa redirect (blok PY_OPENER di skrip)
def status(token):
    q = urllib.request.Request(url, headers={"authorization": "Bearer " + token, "x-cairn-actor": "system:pasang-m5b"})
    try:
        with langsung.open(q, timeout=10) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except OSError:
        return 0
if status(secrets.token_hex(32)) != 401:
    keluar("CAIRN_TAK_MENOLAK_TOKEN_ACAK")
fd_d = os.open(tujuan, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
for nama, k in (("cairn-agent-token", "CAIRN_TOKEN_AGENT"), ("cairn-system-token", "CAIRN_TOKEN_SYSTEM")):
    if status(nilai[k]) != 200:
        keluar(f"{k}_DITOLAK_CAIRN")
    sementara = f".{nama}.{secrets.token_hex(8)}"
    fd = os.open(sementara, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd_d)
    os.fchmod(fd, 0o600)
    os.write(fd, nilai[k].encode())
    os.fsync(fd)
    os.close(fd)
    os.rename(sementara, nama, src_dir_fd=fd_d, dst_dir_fd=fd_d)
os.fsync(fd_d)
print("token Cairn agent + system terpasang (isi tak dicetak)")
PY
  cek_mode /etc/seneschal/cairn-agent-token 600
  cek_mode /etc/seneschal/cairn-system-token 600
}

# Unit daemon + alarm + tmpfiles: tmpfiles → daemon-reload → enable TANPA start. Keadaan sebelum m3 dicadangkan
# ke /root/seneschal-m5b-<TS>.bak (berkas + status enable/aktif, penanda .lengkap; dilengkapi bila percobaan
# sebelumnya terputus sebelum penanda, tak pernah ditimpa sesudahnya) untuk `m5b-mundur.sh pulihkan`, yang
# dipasang lebih dulu (rollback tak bergantung checkout). PWA hanya bila grup hermes-pwa ada.
# Helper pemeriksa peer J1 (deploy/lib/seneschal-peer.c) dikompilasi gcc + diuji socketpair di direktori root
# sementara SEBELUM mutasi apa pun (gcc tak ada/galat → GAGAL tanpa perubahan), lalu dipasang atomik root:root
# 0755 sesudah m5b-mundur.sh (rollback menghapus/memulihkannya). Daemon men-spawn helper per koneksi: berlaku
# SEGERA, tanpa restart daemon (host yang daemonnya sudah jalan cukup mengulang m3).
m3() {
  PB=$(mktemp -d /var/tmp/seneschal-m3-peer.XXXXXXXX) || gagal "mktemp di /var/tmp"
  trap 'rc=$?; rm -rf "$PB"; [ "$rc" -eq 0 ] || [ "$rc" -eq 99 ] || echo "GAGAL: tahap m3 berhenti tak terduga (kode $rc)"' EXIT
  v=$(bangun_peer deploy/lib/seneschal-peer.c "$PB/seneschal-peer") || gagal "helper peer: $v"
  v=$(python3 -I -c "$UJI_PEER_PY" "$PB/seneschal-peer" 2>&1) || gagal "helper peer hasil kompilasi gagal uji socketpair: $v"
  echo "helper peer (kompilasi, uji socketpair root): $v"
  bak=/root/seneschal-m5b-$TS.bak
  if [ ! -e "$bak/.lengkap" ]; then
    install -d -m 0700 "$bak" || gagal "install -d $bak"
    if [ ! -e "$bak/.status" ]; then
      printf 'UnitFileState=%s\nActiveState=%s\n' "$(systemctl show -P UnitFileState seneschal.service 2>/dev/null)" \
        "$(systemctl show -P ActiveState seneschal.service 2>/dev/null)" >"$bak/.status.baru" &&
        mv "$bak/.status.baru" "$bak/.status" || gagal "cadangan status"
    fi
    for f in "$U/seneschal.service" "$U/seneschal-gagal@.service" /etc/tmpfiles.d/seneschal-pwa.conf "$U/seneschal.service.d" "$PEER"; do
      n=$(basename "$f")
      if [ -e "$f" ] && [ ! -e "$bak/$n" ]; then
        # Drop-in sementara matriks m4 (99-matriks.conf) tak pernah masuk cadangan.
        rm -rf "$bak/.$n.baru" && cp -a "$f" "$bak/.$n.baru" && rm -f "$bak/.$n.baru/99-matriks.conf" &&
          mv "$bak/.$n.baru" "$bak/$n" || gagal "cadangan $f"
      fi
    done
    : >"$bak/.lengkap" || gagal "penanda cadangan"
  fi
  install -m 0755 -o root -g root deploy/m5b/mundur.sh /usr/local/lib/seneschal/m5b-mundur.sh ||
    gagal "pasang m5b-mundur.sh"
  # Atomik: salinan root 0755 di direktori tujuan lalu rename (koneksi yang sedang diperiksa memakai berkas lama).
  install -m 0755 -o root -g root "$PB/seneschal-peer" "$PEER.baru" && mv -f "$PEER.baru" "$PEER" ||
    { rm -f "$PEER.baru"; gagal "pasang helper peer $PEER"; }
  [ -f "$PEER" ] && [ ! -L "$PEER" ] && [ "$(stat -c '%u %g %a' "$PEER")" = "0 0 755" ] ||
    gagal "$PEER bukan berkas biasa root:root 0755 sesudah dipasang"
  install -m 0644 deploy/systemd/seneschal.service deploy/systemd/seneschal-gagal@.service "$U/" &&
    rm -f "$U/seneschal.service.d/99-matriks.conf" &&
    install -m 0644 deploy/tmpfiles.d/seneschal.conf /etc/tmpfiles.d/ &&
    systemd-tmpfiles --create /etc/tmpfiles.d/seneschal.conf || gagal "pemasangan unit/tmpfiles"
  if getent group hermes-pwa >/dev/null; then
    install -m 0644 deploy/tmpfiles.d/seneschal-pwa.conf /etc/tmpfiles.d/ &&
      systemd-tmpfiles --create /etc/tmpfiles.d/seneschal-pwa.conf || gagal "tmpfiles PWA"
    echo "PWA: /run/seneschal/pwa dibuat (daemon yang sudah jalan wajib di-restart agar bind berlaku)"
  else
    echo "PWA: grup hermes-pwa belum ada — seneschal-pwa.conf DITUNDA (MG/T5); ulangi m3 setelahnya"
  fi
  systemctl daemon-reload || gagal "daemon-reload"
  rc=0
  o=$(systemd-analyze verify --recursive-errors=no seneschal.service seneschal-gagal@seneschal.service.service 2>&1) || rc=$?
  if [ "$rc" != 0 ] || [ -n "$o" ]; then
    printf '%s\n' "$o"
    gagal "systemd-analyze verify unit daemon (kode $rc): LAPORKAN, JANGAN perbaiki"
  fi
  systemd-analyze security seneschal.service 2>&1 | tail -n 1 | tee "$L.security-daemon"
  systemctl enable seneschal.service || gagal "enable seneschal.service"
  [ "$(systemctl show -P UnitFileState seneschal.service)" = enabled ] || gagal "seneschal.service tidak enabled"
  case $(systemctl show -P ActiveState seneschal.service) in
  active | activating | reloading) echo "seneschal.service AKTIF: unit baru berlaku setelah restart (tahap m5)" ;;
  *) echo "seneschal.service enabled, TIDAK di-start (menunggu m5)" ;;
  esac
}

# Matriks unit daemon nyata (temuan review #101): drop-in sementara mengganti ExecStart dengan
# matriks-daemon.sh dan LoadCredential dengan credential dummy di /etc/seneschal (bukan token asli).
m4() {
  daemon_berhenti
  aktif=$(systemctl list-units --plain --no-legend 'seneschal-sesi-*@*' 'seneschal-kotak-*@*') ||
    gagal "systemctl list-units"
  [ -z "$aktif" ] || gagal "masih ada unit sesi/kotak termuat: $aktif"
  [ -f /usr/local/lib/seneschal/matriks-daemon.sh ] || gagal "matriks-daemon.sh belum dipasang (MS2 tahap 3)"
  id=$(cat /proc/sys/kernel/random/uuid)
  id2=$(cat /proc/sys/kernel/random/uuid)
  A=/var/spool/seneschal/akar/p1/$id
  D=$U/seneschal.service.d
  bereskan() {
    # Unit matriks bisa masih jalan (galat di tengah m4): hentikan dulu sebelum drop-in dibuang.
    systemctl stop seneschal.service 2>/dev/null || true
    rm -rf "/run/seneschal-matriks-kred-$id"
    rm -f "$D/99-matriks.conf"
    rmdir "$D" 2>/dev/null || true
    systemctl daemon-reload || true
    systemctl reset-failed seneschal.service "seneschal-sesi-p1@$id2.service" "seneschal-kotak-p1@$id2.service" 2>/dev/null || true
    for n in github-token cairn-agent-token cairn-system-token; do rm -f "/etc/seneschal/matriks-$n"; done
    rm -rf "$A" "/var/spool/seneschal/sesi/$id2" /var/spool/seneschal/akar/p1/"$id2"
    rm -f "/var/log/seneschal/sesi/$id2".*
  }
  trap 'rc=$?; bereskan; [ "$rc" -eq 0 ] || [ "$rc" -eq 99 ] || echo "GAGAL: tahap m4 berhenti tak terduga (kode $rc)"' EXIT
  for n in github-token cairn-agent-token cairn-system-token; do
    (umask 077 && printf 'matriks-dummy-%s' "$n" >"/etc/seneschal/matriks-$n") || gagal "credential dummy $n"
  done
  mkdir -m 0750 "$A" && chown root:seneschal "$A" &&
    mkdir -m 0750 "$A/keluar" && chown seneschal-agent-p1:seneschal "$A/keluar" &&
    printf 'matriks-keluar-%s' "$id" >"$A/keluar/hasil" &&
    chown seneschal-agent-p1:seneschal "$A/keluar/hasil" && chmod 0640 "$A/keluar/hasil" || gagal "pohon akar uji"
  install -d -m 0755 "$D" &&
    printf '%s\n' '[Unit]' 'ConditionPathExists=' '[Service]' 'Type=oneshot' 'Restart=no' 'ExecStart=' \
      "ExecStart=/bin/sh /usr/local/lib/seneschal/matriks-daemon.sh $id $id2" 'LoadCredential=' \
      'LoadCredential=github-token:/etc/seneschal/matriks-github-token' \
      'LoadCredential=cairn-agent-token:/etc/seneschal/matriks-cairn-agent-token' \
      'LoadCredential=cairn-system-token:/etc/seneschal/matriks-cairn-system-token' \
      'TimeoutStartSec=300' >"$D/99-matriks.conf" &&
    systemctl daemon-reload || gagal "drop-in matriks"
  mulai=$(date +%s)
  # Unit dijalankan tanpa menunggu: selagi credential termuat, matriks-daemon.sh menulis penanda .siap (di
  # /var/lib/seneschal, milik unit) dan menunggu; driver root membuktikan secara FUNGSIONAL bahwa uid lain
  # (nobody) tak bisa list/baca credential sementara user unit bisa (kred_fungsional), lalu membalas
  # `selesai` di direktori MILIK ROOT /run/seneschal-matriks-kred-<id> (S1 review #117: root tak pernah
  # menulis ke direktori yang bisa ditulis seneschal), lalu menunggu unit selesai.
  S=/var/lib/seneschal/.matriks-kred-$id
  R=/run/seneschal-matriks-kred-$id
  rm -f "$S.siap" && rm -rf "$R" && install -d -o root -g root -m 0755 "$R" || gagal "direktori balasan $R"
  inv0=$(systemctl show -P InvocationID seneschal.service 2>/dev/null) || inv0=
  # S3 review #117: sesudah start --no-block unit bisa masih inactive dengan job antre; "selesai" hanya bila
  # tak ada job, invocation baru sudah ada, dan ActiveState inactive/failed.
  selesai_unit() {
    j=$(systemctl show -P Job seneschal.service 2>/dev/null) || j=x
    v=$(systemctl show -P InvocationID seneschal.service 2>/dev/null) || v=
    case $(systemctl show -P ActiveState seneschal.service 2>/dev/null) in
    inactive | failed) [ -z "$j" ] || [ "$j" = 0 ] && [ -n "$v" ] && [ "$v" != "$inv0" ] ;;
    *) false ;;
    esac
  }
  systemctl start --no-block seneschal.service || gagal "start matriks daemon"
  i=0
  while [ ! -e "$S.siap" ] && [ "$i" -lt 1200 ] && ! selesai_unit; do
    sleep 0.1
    i=$((i + 1))
  done
  if [ -e "$S.siap" ]; then
    kred_fungsional /run/credentials/seneschal.service >"$L-matriks-daemon-kred.log" 2>&1
  else
    echo "not ok - credential fungsional: penanda .siap tak muncul (matriks berhenti lebih awal?)" >"$L-matriks-daemon-kred.log"
  fi
  : >"$R/selesai" || gagal "balasan $R/selesai"
  i=0
  until selesai_unit; do
    [ "$i" -lt 3000 ] || { systemctl stop seneschal.service 2>/dev/null || true; break; }
    sleep 0.1
    i=$((i + 1))
  done
  rm -f "$S.siap"
  rm -rf "$R"
  journalctl --sync 2>/dev/null || true
  journalctl -u seneschal.service --since "@$mulai" --no-pager -o cat 2>/dev/null |
    grep -E '^(ok|not ok) - |^# (acl|credential|udp-dalam) |^selesai gagal=' >"$L-matriks-daemon.log" || true
  # W1 review #117: keputusan IPAddressDeny di driver (konfigurasi unit + EPERM di dalam + kontrol luar cgroup).
  deny=$(systemctl show -P IPAddressDeny seneschal.service) || deny=
  ip_bukti "$L-matriks-daemon.log" "$deny" >"$L-matriks-daemon-ip.log" 2>&1
  cat "$L-matriks-daemon.log" "$L-matriks-daemon-kred.log" "$L-matriks-daemon-ip.log"
  # S2 review #117: jumlah bukti persis (log kosong/terpotong tak lulus): 5 baris credential fungsional
  # (list + 3 berkas + kontrol) dan 5 IPv4 IPAddressDeny.
  nk=$(grep -c '^ok - credential' "$L-matriks-daemon-kred.log") || nk=0
  ni=$(grep -c '^ok - IPAddressDeny [0-9]' "$L-matriks-daemon-ip.log") || ni=0
  ! grep -q '^not ok' "$L-matriks-daemon.log" "$L-matriks-daemon-kred.log" "$L-matriks-daemon-ip.log" &&
    [ "$nk" = 5 ] && [ "$ni" = 5 ] &&
    [ "$(grep '^selesai gagal=' "$L-matriks-daemon.log" | tail -n 1)" = "selesai gagal=0" ] ||
    gagal "matriks daemon (credential ok $nk/5, IPAddressDeny ok $ni/5; log $L-matriks-daemon{,-kred,-ip}.log)"
  [ "$(systemctl show -P UnitFileState seneschal.service)" = enabled ] || gagal "seneschal.service tak lagi enabled"
}

# Kode orkestrator + konfigurasi + start TERJEDA. Argumen pemilik KUNCI=NILAI (non-rahasia; urai_konfig_m5):
# REPO, PROJECT, AKUN_GITHUB wajib; CAIRN_MC2, SESI_PER_HARI, WORKFLOW_CI, PWA_USER, PWA_CGROUP, AMBANG_MINGGUAN_MAKS,
# PROBE_PER_HARI, LEPAS_BILA_AMBANG_DINAIKKAN opsional (0/1, bawaan 0: 1 = ambang dinaikkan di atas bacaan segar
# melepas jeda ambang seketika dan mengizinkan probe sebelum resetsAt; kunci env SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN).
# Jarak minimum antar peluncuran probe 10 menit (JEDA_PROBE_MIN_MS) dan umur bacaan untuk memulai sesi 5 menit: konstanta daemon, tanpa env.
# Urutan: m1 + m4 OK dan lib terpasang = checkout → gerbang kode (perakitan #111 + jembatan #112 + PWA #113;
# kurang → MENUNGGU, tak ada yang diubah) → build dist/ di unit transien DynamicUser (uid sekali pakai; tar
# lewat stdin/stdout, --ignore-scripts) → ekstrak tervalidasi ke staging root + verifikasi ulang (find) + SHA →
# validasi DEFINITIF konfigurasi (uraiKonfigDaemon + uraiKonfigPerakitan dari dist itu, uid sekali pakai tanpa
# jaringan) → cadangkan kode lama ke /root/seneschal-m5b-<TS>.bak (S6) → stop daemon → jeda.json terjeda →
# tukar (exchange bila ada) → drop-in 20-konfig.conf → start → `daemon_mulai` → masih terjeda (selain itu stop).
m5() {
  for t in m1 m4; do grep -qx "TAHAP $t OK" "$L.tahap" 2>/dev/null || gagal "$t belum OK pada TS $TS"; done
  cek_lib_terpasang
  urai_konfig_m5 "$@"
  if ! kurang=$(gerbang_kode "$CO"); then
    gagal "MENUNGGU: SHA $SHA belum punya:$kurang; kode TIDAK dipasang"
  fi
  bak=/root/seneschal-m5b-$TS.bak
  [ -f "$bak/.lengkap" ] || gagal "cadangan m3 $bak tak lengkap (jalankan m3 pada TS ini)"
  [ ! -e "$KODE.lama" ] || gagal "sisa $KODE.lama dari percobaan terputus: laporkan (pulihkan: m5b-mundur.sh pulihkan $bak)"
  for b in systemd-run python3 journalctl; do command -v "$b" >/dev/null || gagal "$b tidak ada"; done
  # Pra-cek: systemd-run DynamicUser berjalan dan meneruskan kode keluar (build/validasi bergantung padanya).
  rc=0
  systemd-run --quiet --wait --pipe --collect --expand-environment=no -p DynamicUser=yes /bin/sh -c 'exit 3' \
    </dev/null >/dev/null 2>&1 || rc=$?
  [ "$rc" = 3 ] || gagal "systemd-run --wait --pipe DynamicUser tak meneruskan kode keluar (dapat $rc, harus 3): build sekali pakai tak bisa dijalankan, laporkan"
  node -e 'const p = require(process.argv[1]); process.exit(p.type === "module" && !p.dependencies ? 0 : 1)' \
    "$CO/packages/orchestrator/package.json" || gagal "package.json orkestrator wajib type=module tanpa dependencies runtime"
  BB=$(mktemp -d /var/tmp/seneschal-m5b-bangun.XXXXXXXX) || gagal "mktemp di /var/tmp"
  # .lama TIDAK dibuang trap (S3 review #114): satu-satunya salinan kode lama bila tukar terputus.
  trap 'rc=$?; rm -rf "$BB" "$KODE.baru"; [ "$rc" -eq 0 ] || [ "$rc" -eq 99 ] || echo "GAGAL: tahap m5 berhenti tak terduga (kode $rc)"' EXIT
  # 1) Build dengan uid SEKALI PAKAI (W1 review #114: `nobody` dipakai bersama proses lain, mis. exporter):
  #    unit transien DynamicUser, PrivateTmp, ProtectSystem=strict; sumber masuk lewat stdin (tar arsip
  #    checkout), dist keluar lewat stdout (tar) ke berkas root — tak ada direktori bersama yang bisa ditukar
  #    uid lain; cgroup unit (sisa proses) dibunuh saat selesai. Log build = stderr.
  #    --expand-environment=no: systemd ≥ 254 mengekspansi $X/${X}/$$ di baris perintah unit (skrip memakai
  #    "$d" milik sh). Jaringan build: registry npm publik saja — link-local (metadata 169.254.169.254),
  #    multicast, privat, CGNAT, ULA ditutup; loopback (stub DNS 127.0.0.53) tetap.
  #    Arsip di DALAM unit lewat python3 tarfile, BUKAN GNU tar: DynamicUser menyiratkan RestrictSUIDSGID, yang
  #    (seccomp systemd) membalas openat2 dengan ENOSYS; tar 1.35 Ubuntu memakai openat2 tanpa mundur ke openat
  #    saat mengekstrak arsip bertingkat → "Cannot open: Function not implemented" (percobaan 4 M5b). Python/node/git hanya memakai openat.
  #    Loopback juga ditutup kecuali stub DNS 127.0.0.53 (review #118: layanan loopback lain di host/Cairn tak
  #    terjangkau build); `localhost` di -p tersendiri (nama hanya dikenali bila nilainya satu kata), Allow
  #    menang atas Deny. CIDR eksplisit: parser klien systemd-run 259 hanya mengenali nama `link-local`/`multicast` bila nilai -p IPAddressDeny satu kata;
  #    dicampur prefix lain → "Failed to parse IP address prefix" (berkas unit menerima campuran).
  git_aman archive --format=tar HEAD package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json \
    packages/orchestrator >"$BB/src.tar" || gagal "git archive"
  # Unit sisa percobaan terputus (nama tetap per TS) dibersihkan dulu.
  systemctl stop "seneschal-bangun-$TS.service" "seneschal-konfig-$TS.service" 2>/dev/null || true
  systemd-run --quiet --wait --pipe --collect --expand-environment=no --service-type=exec --unit="seneschal-bangun-$TS" \
    -p DynamicUser=yes -p PrivateTmp=yes -p ProtectSystem=strict -p ProtectHome=yes -p NoNewPrivileges=yes \
    -p PrivateDevices=yes -p RuntimeMaxSec=1500 -p MemoryMax=4G -p TasksMax=512 \
    -p "IPAddressDeny=169.254.0.0/16 fe80::/10 224.0.0.0/4 ff00::/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fc00::/7" \
    -p IPAddressDeny=localhost -p IPAddressAllow=127.0.0.53/32 \
    -p "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6" \
    -E PATH=/usr/bin:/bin -E CI=1 -E COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    /bin/sh -c 'set -eu; d=/tmp/s; mkdir -m 0700 "$d"
      python3 -I -c "import sys,tarfile; tarfile.open(fileobj=sys.stdin.buffer,mode=sys.argv[2]).extractall(sys.argv[1],filter=sys.argv[3])" "$d" "r|" data
      cd "$d"
      export HOME="$d" COREPACK_HOME="$d/.corepack"
      corepack pnpm install --frozen-lockfile --ignore-scripts --filter "@seneschal/orchestrator..." >&2
      corepack pnpm --filter @seneschal/orchestrator build >&2
      cd packages/orchestrator
      python3 -I -c "import sys,tarfile; t=tarfile.open(fileobj=sys.stdout.buffer,mode=sys.argv[1]); t.add(sys.argv[2]); t.close()" "w|" dist' \
    <"$BB/src.tar" >"$BB/dist.tar" 2>"$L-m5-bangun.log" || {
    tail -n 30 "$L-m5-bangun.log"
    gagal "build dist/ (unit sekali pakai seneschal-bangun-$TS; log $L-m5-bangun.log)"
  }
  # 2) Staging milik root: ekstraksi tervalidasi per entri, lalu verifikasi ulang (W1).
  rm -rf "$KODE.baru" && install -d -m 0755 "$KODE.baru" || gagal "staging $KODE.baru"
  ekstrak_dist "$BB/dist.tar" "$KODE.baru/dist" || gagal "hasil build ditolak (ekstrak_dist)"
  install -m 0644 packages/orchestrator/package.json "$KODE.baru/package.json" &&
    printf '%s\n' "$SHA" >"$KODE.baru/SHA" && chmod 0644 "$KODE.baru/SHA" || gagal "staging $KODE.baru"
  v=$(periksa_staging "$KODE.baru" 0) || gagal "staging $KODE.baru tak sah: $v"
  # 3) Validasi definitif: fungsi urai titik masuk dari kode yang AKAN dipasang, env persis drop-in, uid sekali
  #    pakai tanpa jaringan.
  set --
  for k in REPO PROJECT AKUN_GITHUB CAIRN_MC2 SESI_PER_HARI WORKFLOW_CI PWA_USER PWA_CGROUP AMBANG_MINGGUAN_MAKS PROBE_PER_HARI LEPAS_BILA_AMBANG_DINAIKKAN; do
    eval "v=\${K_$k}"
    [ -z "$v" ] || set -- "$@" -E "SENESCHAL_$k=$v"
  done
  systemd-run --quiet --wait --pipe --collect --expand-environment=no --service-type=exec --unit="seneschal-konfig-$TS" \
    -p DynamicUser=yes -p PrivateNetwork=yes -p PrivateTmp=yes -p ProtectSystem=strict -p ProtectHome=yes \
    -p NoNewPrivileges=yes -p RuntimeMaxSec=60 -E PATH=/usr/bin:/bin "$@" \
    /usr/bin/node --input-type=module -e '
    const d = process.argv[1];
    try {
      (await import(d + "/daemon/masuk.js")).uraiKonfigDaemon(["--status-dir", "/var/lib/seneschal"], process.env);
      (await import(d + "/daemon/perakitan.js")).uraiKonfigPerakitan(process.env);
    } catch (e) {
      console.log("KODE:", e?.kode ?? "GALAT", String(e?.message ?? "").slice(0, 200));
      process.exit(1);
    }' "$KODE.baru/dist" </dev/null || gagal "konfigurasi m5 ditolak titik masuk: $(petunjuk_galat KONFIG_DAEMON_TIDAK_VALID)"
  # 4) Cadangan kode lama SEKALI per TS (S6, review #110): .kode = ada | tidak-ada → dipakai `pulihkan`.
  if [ ! -e "$bak/.kode" ]; then
    if [ -d "$KODE" ]; then
      # S2 review #114: sisa percobaan terputus dibuang dulu; mv -T tak pernah bersarang ke direktori yang ada.
      rm -rf "$bak/.orkestrator.baru" "$bak/orkestrator" && cp -a "$KODE" "$bak/.orkestrator.baru" &&
        mv -T "$bak/.orkestrator.baru" "$bak/orkestrator" && echo ada >"$bak/.kode.baru" || gagal "cadangan kode lama"
    else
      echo tidak-ada >"$bak/.kode.baru" || gagal "cadangan status kode"
    fi
    mv "$bak/.kode.baru" "$bak/.kode" || gagal "cadangan status kode"
  fi
  # 5) Stop daemon (bila jalan), tukar atomik (rename dalam satu direktori), drop-in.
  systemctl stop seneschal.service 2>/dev/null || true
  a=$(systemctl show -P ActiveState seneschal.service) || gagal "systemctl show ActiveState gagal"
  case $a in inactive | failed) ;; *) gagal "seneschal.service masih '$a' setelah stop" ;; esac
  # S1 review #114: jeda dicek SESUDAH daemon lama berhenti (selagi jalan, pemilik bisa `lanjut` dari HP).
  python3 -I -c "$JEDA_PY" /var/lib/seneschal/jeda.json ||
    gagal "jeda.json tidak terjeda: jeda dulu ('seneschal jeda' sebagai seneschal); daemon wajib start TERJEDA (kode belum ditukar)"
  # S3: tukar dengan renameat2(RENAME_EXCHANGE) bila mv mendukungnya (tanpa jendela kosong); selain itu dua
  # rename, dan .lama dibiarkan bila terputus (trap tak membuangnya).
  if [ -e "$KODE" ] && mv --help 2>/dev/null | grep -q -- '--exchange'; then
    mv --exchange -T "$KODE.baru" "$KODE" && rm -rf "$KODE.baru" || gagal "tukar kode $KODE (exchange)"
  else
    { [ ! -e "$KODE" ] || mv -T "$KODE" "$KODE.lama"; } && mv -T "$KODE.baru" "$KODE" && rm -rf "$KODE.lama" ||
      gagal "tukar kode $KODE"
  fi
  [ "$(cat "$KODE/SHA")" = "$SHA" ] || gagal "$KODE/SHA bukan $SHA sesudah tukar"
  install -d -m 0755 "$U/seneschal.service.d" &&
    isi_konfig_m5 "$TS" "$SHA" >"$U/seneschal.service.d/.20-konfig.conf.baru" &&
    chmod 0644 "$U/seneschal.service.d/.20-konfig.conf.baru" &&
    mv "$U/seneschal.service.d/.20-konfig.conf.baru" "$U/seneschal.service.d/20-konfig.conf" &&
    systemctl daemon-reload || gagal "drop-in 20-konfig.conf"
  dp=$(systemctl show -P DropInPaths seneschal.service) || gagal "DropInPaths tak terbaca"
  [ "$dp" = "$U/seneschal.service.d/20-konfig.conf" ] || gagal "drop-in seneschal.service bukan persis 20-konfig.conf: $dp"
  # Pilot M7: instalasi baru tanpa harian.json → penghitung "rusak" (gagal-tertutup) sampai pemilik reset. Hanya
  # bila BELUM ADA (berkas rusak/disegel/symlink tak pernah disentuh): inisialisasi lewat CLI kode baru sebagai
  # seneschal (kunci + tulis atomik yang sama dengan `reset-harian` pemilik). Daemon tetap start terjeda.
  if [ ! -e /var/lib/seneschal/harian.json ] && [ ! -L /var/lib/seneschal/harian.json ]; then
    # Review #125: env root tak diwariskan (env -i; NODE_OPTIONS dsb.), cwd netral.
    (cd / && runuser -u seneschal -- env -i PATH=/usr/bin:/bin /usr/bin/node "$KODE/dist/bin/seneschal.js" \
      reset-harian --status-dir /var/lib/seneschal >/dev/null) ||
      gagal "inisialisasi harian.json (reset-harian sebagai seneschal); daemon berhenti, kode baru terpasang: ulangi m5 atau rollback: m5b-mundur.sh pulihkan $bak"
    echo "harian.json diinisialisasi (instalasi baru)"
  fi
  # 6) Start TERJEDA lalu tunggu daemon_mulai pada invocation ini (≤ 180 dtk: rekonsiliasi start di-await).
  systemctl reset-failed seneschal.service 2>/dev/null || true
  systemctl start seneschal.service || true
  inv=$(systemctl show -P InvocationID seneschal.service) || inv=
  [ -n "$inv" ] || { systemctl stop seneschal.service || true; gagal "seneschal.service tak berjalan (InvocationID kosong)"; }
  i=0
  while :; do
    log=$(journalctl "_SYSTEMD_INVOCATION_ID=$inv" --no-pager -o cat 2>/dev/null) || log=
    if printf '%s\n' "$log" | grep -q '"kejadian":"daemon_mulai"'; then break; fi
    kode=$(printf '%s\n' "$log" | sed -n 's/.*"kejadian":"daemon_gagal".*"kode_galat":"\([A-Z_]*\)".*/\1/p' | head -n 1)
    a=$(systemctl show -P ActiveState seneschal.service) || a=galat
    if [ -n "$kode" ] || [ "$a" = failed ] || [ "$a" = inactive ] || [ "$i" -ge 360 ]; then
      systemctl stop seneschal.service 2>/dev/null || true
      printf '%s\n' "$log" | tail -n 20
      gagal "daemon tak mencapai daemon_mulai (${kode:-ActiveState $a}): $(petunjuk_galat "${kode:-?}"); rollback: m5b-mundur.sh pulihkan $bak"
    fi
    i=$((i + 1))
    sleep 0.5
  done
  if ! python3 -I -c "$JEDA_PY" /var/lib/seneschal/jeda.json; then
    systemctl stop seneschal.service 2>/dev/null || true
    gagal "daemon start tetapi jeda.json tidak terjeda: daemon DIHENTIKAN; jeda lalu ulangi m5"
  fi
  echo "daemon AKTIF dan TERJEDA (invocation $inv); kode $KODE dari SHA $SHA"
}

# Gerbang sebelum `lanjut` pertama (baca saja). Argumen pernyataan pemilik: <MS2-DISETUJUI> <CREDITS-OFF>
# <KUOTA-DIKONFIRMASI|TANPA> [<ambang mingguan %, 0..100, bawaan 40>]. Ambang = CADANGAN pemilik (bukan aturan
# pause orkestrator 80%); tak pernah diwarisi dari env root. Semua butir dicek lalu dilaporkan; gagal bila satu
# saja tak lulus.
# Kuota: GET /api/oauth/usage dengan token setup-token (root, sekali, tak dicetak; BUKAN dipakai daemon).
# setup-token mungkin tak ber-scope untuk endpoint itu (401/403) → gagal-tertutup kecuali pemilik sudah
# memeriksa kuota di HP dan memberi KUOTA-DIKONFIRMASI. extra_usage.is_enabled = true → gagal (credits nyala).
m6() {
  [ "${1:-}" = MS2-DISETUJUI ] || gagal "pernyataan pemilik 'MS2-DISETUJUI' (persetujuan laporan MS2) tidak ada"
  [ "${2:-}" = CREDITS-OFF ] || gagal "pernyataan pemilik 'CREDITS-OFF' (usage credits akun mati) tidak ada"
  case ${3:-} in KUOTA-DIKONFIRMASI | TANPA) ;; *) gagal "argumen ke-3 harus KUOTA-DIKONFIRMASI atau TANPA" ;; esac
  ambang=${4:-40}
  case $ambang in '' | *[!0-9]* | 0[0-9]*) gagal "ambang mingguan '$ambang' bukan bilangan bulat 0..100" ;; esac
  [ "$ambang" -le 100 ] || gagal "ambang mingguan $ambang > 100"
  echo "ambang cadangan kuota mingguan: $ambang%"
  buruk=0
  lapor() { if [ "$1" = ok ]; then echo "ok - $2"; else echo "not ok - $2"; buruk=1; fi; }
  if id hermes-pwa >/dev/null 2>&1; then lapor ok "T5: user hermes-pwa ada"; else lapor no "T5: user hermes-pwa belum ada"; fi
  pu=$(systemctl show -P User hermes-client.service 2>/dev/null) || pu=
  if systemctl is-active --quiet hermes-client.service && [ -n "$pu" ] && [ "$pu" != root ]; then
    lapor ok "MG/T5: hermes-client.service aktif sebagai $pu (bukan root)"
  else
    lapor no "MG/T5: hermes-client.service tak aktif atau berjalan sebagai root ('${pu:-?}')"
  fi
  if [ -d /run/seneschal/pwa ] && [ "$(stat -c '%U %G %a' /run/seneschal/pwa)" = "seneschal hermes-pwa 2750" ]; then
    lapor ok "A2: /run/seneschal/pwa seneschal:hermes-pwa 2750"
  else lapor no "A2: /run/seneschal/pwa belum ada/izin salah (m3 setelah hermes-pwa ada)"; fi
  # Bacaan kuota egress (ambang mingguan runtime): direktori wajib ada dengan pemilik/mode persis; berkas 7d.json
  # BOLEH belum ada (egress belum menerima jawaban hulu: info, bukan gagal), tetapi bila ada harus sah. Tanpa nilai.
  kd=/run/seneschal/kuota
  if [ -d "$kd" ] && [ ! -L "$kd" ] && [ "$(stat -c '%U %G %a' "$kd")" = "seneschal-egress seneschal 2750" ]; then
    lapor ok "kuota: $kd seneschal-egress:seneschal 2750"
  else lapor no "kuota: $kd belum ada/izin salah (tmpfiles MS2 tahap 6; egress di-restart sesudahnya, tahap 7)"; fi
  kb=$kd/7d.json
  if [ ! -e "$kb" ] && [ ! -L "$kb" ]; then
    echo "info - kuota: 7d.json belum ada (menunggu jawaban hulu pertama atau probe; sesi baru ditahan sampai ada)"
  elif [ -f "$kb" ] && [ ! -L "$kb" ] && [ "$(stat -c '%U %G %a' "$kb")" = "seneschal-egress seneschal 640" ] &&
    python3 -I -c "$KUOTA_PY" "$kb"; then
    lapor ok "kuota: 7d.json seneschal-egress:seneschal 640, bentuk sah (nilai tak dicetak)"
  else lapor no "kuota: 7d.json bukan berkas biasa seneschal-egress:seneschal 640 atau bentuk tak sah"; fi
  if systemctl is-active --quiet seneschal.service; then lapor ok "daemon aktif"; else lapor no "MENUNGGU m5: daemon belum aktif"; fi
  # S4 review #114: kode terpasang = SHA TS ini (m6 dijalankan dari checkout SHA yang sama dengan m5).
  if [ -f "$KODE/SHA" ] && [ "$(cat "$KODE/SHA")" = "$SHA" ]; then lapor ok "kode $KODE = SHA $SHA"
  else lapor no "kode $KODE bukan SHA $SHA ($(cat "$KODE/SHA" 2>/dev/null || echo tanpa SHA))"; fi
  # Konfigurasi unit: drop-in yang berlaku PERSIS 20-konfig.conf, tanpa EnvironmentFile, Environment hanya
  # SENESCHAL_* (rahasia tak pernah lewat env; ENV_TERLARANG/awalan ANTHROPIC_/CLAUDE_CODE_ → RAHASIA_DI_ENV).
  dp=$(systemctl show -P DropInPaths seneschal.service 2>/dev/null) || dp=galat
  if [ "$dp" = "$U/seneschal.service.d/20-konfig.conf" ]; then lapor ok "drop-in persis 20-konfig.conf"
  else lapor no "drop-in seneschal.service bukan persis 20-konfig.conf: '$dp'"; fi
  ef=$(systemctl show -P EnvironmentFiles seneschal.service 2>/dev/null) || ef=galat
  if [ -z "$ef" ]; then lapor ok "tanpa EnvironmentFile"; else lapor no "EnvironmentFile ada: '$ef'"; fi
  ev=$(systemctl show -P Environment seneschal.service 2>/dev/null) || ev="galat=1"
  # Nilai drop-in dibatasi karakter tanpa spasi (urai_konfig_m5), jadi satu penugasan per kata. systemd
  # membungkus entri berkarakter khusus dengan kutip ganda (mis. AKUN_GITHUB `x[bot]`, review #120): kutip
  # pembungkus satu kata dikupas dulu; entri berspasi tetap terpecah → kata berkutip separuh → ditolak.
  if [ -n "$ev" ] && ! printf '%s\n' "$ev" | tr ' ' '\n' | sed 's/^"\(.*\)"$/\1/' | grep -qv '^SENESCHAL_[A-Z0-9_]*='; then lapor ok "Environment hanya SENESCHAL_*"
  else lapor no "Environment unit kosong atau memuat kunci selain SENESCHAL_*"; fi
  # Jejak titik masuk (#107) pada invocation yang sedang jalan, dan berkas status §6.2.
  inv=$(systemctl show -P InvocationID seneschal.service 2>/dev/null) || inv=
  if [ -n "$inv" ] && journalctl "_SYSTEMD_INVOCATION_ID=$inv" --no-pager -o cat 2>/dev/null | grep -q '"kejadian":"daemon_mulai"'; then
    lapor ok "journal: daemon_mulai pada invocation ini"
  else lapor no "journal: daemon_mulai tak ada pada invocation ini"; fi
  for f in daemon.lock daemon.sqlite; do
    if [ -f "/var/lib/seneschal/$f" ] && [ ! -L "/var/lib/seneschal/$f" ] &&
      [ "$(stat -c '%U %a' "/var/lib/seneschal/$f")" = "seneschal 600" ]; then
      lapor ok "status: /var/lib/seneschal/$f seneschal 0600"
    else lapor no "status: /var/lib/seneschal/$f tak ada/izin salah"; fi
  done
  # Jembatan per slot (#112, J4): direktori 2750 seneschal:seneschal-agent-<slot>, user slot uid unik (passwd).
  uids=
  for sl in p1 p2 rev plan; do
    if [ -d "/run/seneschal/jembatan/$sl" ] && [ ! -L "/run/seneschal/jembatan/$sl" ] &&
      [ "$(stat -c '%U %G %a' "/run/seneschal/jembatan/$sl")" = "seneschal seneschal-agent-$sl 2750" ]; then
      lapor ok "direktori jembatan $sl 2750 seneschal:seneschal-agent-$sl"
    else lapor no "direktori jembatan $sl tak ada/izin salah (tmpfiles MS2 tahap 6)"; fi
    if [ -S "/run/seneschal/jembatan/$sl/sock" ]; then lapor ok "socket jembatan $sl"; else lapor no "socket jembatan $sl tak ada"; fi
    u=$(getent passwd "seneschal-agent-$sl" | cut -d: -f3) || u=
    case " $uids " in *" ${u:-x} "*) u= ;; esac
    if [ -n "$u" ] && [ "$u" != 0 ]; then
      lapor ok "user seneschal-agent-$sl uid $u (unik, bukan root)"
      uids="$uids $u"
    else lapor no "user seneschal-agent-$sl tak ada, root, atau uid ganda"; fi
  done
  # PWA (#113): user SENESCHAL_PWA_USER (bawaan hermes-pwa) wajib ada, bukan root/daemon/slot.
  pwa=$(printf '%s\n' "$ev" | tr ' ' '\n' | sed -n 's/^SENESCHAL_PWA_USER=//p' | head -n 1)
  pwa=${pwa:-hermes-pwa}
  pu=$(getent passwd "$pwa" | cut -d: -f3) || pu=
  if [ -n "$pu" ] && [ "$pu" != 0 ] && [ "$pu" != "$(id -u seneschal)" ] && case " $uids " in *" $pu "*) false ;; *) true ;; esac; then
    lapor ok "user PWA $pwa uid $pu (bukan root/daemon/slot)"
  else lapor no "user PWA $pwa tak ada atau uid bentrok (root/daemon/slot)"; fi
  if [ -S /run/seneschal/pwa/pwa.sock ]; then lapor ok "socket PWA /run/seneschal/pwa/pwa.sock"; else lapor no "socket PWA tak ada (A2/MG)"; fi
  # J1: helper pemeriksa peer (m3). Tanpanya SETIAP koneksi PWA/jembatan PEER_DITOLAK (gagal-tertutup).
  if [ -f "$PEER" ] && [ ! -L "$PEER" ] && [ "$(stat -c '%u %g %a' "$PEER")" = "0 0 755" ]; then
    lapor ok "J1: helper peer $PEER berkas biasa root:root 0755"
  else lapor no "J1: helper peer $PEER tak ada/bukan berkas biasa root:root 0755 (ulangi m3)"; fi
  if o=$(setpriv --reuid=seneschal --regid=seneschal --init-groups -- python3 -I -c "$UJI_PEER_PY" "$PEER" 2>&1); then
    lapor ok "J1: helper peer diuji socketpair sebagai seneschal ($o)"
  else lapor no "J1: helper peer gagal uji socketpair sebagai seneschal: $o"; fi
  # A3 ujung-ke-ujung: op `status` ke pwa.sock dari uid PWA DI cgroup unit PWA = jalur produksi persis (daemon
  # men-spawn helper di sandbox unitnya, membaca /proc/<pid>/cgroup uid lain, mencocokkan uid + cgroup).
  # Pengecualian disengaja (pola matriks-host): proses root singkat menulis dirinya ke cgroup.procs unit PWA lalu
  # exec setpriv → probe (≤ 10 dtk). Kontrol negatif: uid sama di LUAR cgroup unit → PEER_DITOLAK (A3).
  cgpwa=$(printf '%s\n' "$ev" | tr ' ' '\n' | sed 's/^"\(.*\)"$/\1/' | sed -n 's/^SENESCHAL_PWA_CGROUP=//p' | head -n 1)
  cgu=$(systemctl show -P ControlGroup hermes-client.service 2>/dev/null) || cgu=
  case $cgu in /*.service) case /$cgu/ in */../* | */./*) cgu= ;; esac ;; *) cgu= ;; esac
  gpwa=$(id -g "$pwa" 2>/dev/null) || gpwa=
  if [ -z "$cgu" ] || [ ! -f "/sys/fs/cgroup$cgu/cgroup.procs" ] || [ -z "$gpwa" ]; then
    lapor no "A3: cgroup hermes-client.service ('${cgu:-kosong}') atau grup $pwa tak terbaca: uji PWA ujung-ke-ujung tak bisa dijalankan"
  elif [ -n "$cgpwa" ] && [ "$cgpwa" != "$cgu" ]; then
    lapor no "A3: SENESCHAL_PWA_CGROUP '$cgpwa' beda dari cgroup hermes-client.service '$cgu' (semua koneksi PWA PEER_DITOLAK; ulangi m5)"
  else
    rc=0
    # Review #121: batas waktu LUAR (timeout per operasi probe bukan batas total) dan kode 7 tersendiri bila
    # shell root tak bisa menulis cgroup.procs (mis. /sys/fs/cgroup read-only di unit pemanggil).
    o=$(sh -c 'echo $$ >"/sys/fs/cgroup$1/cgroup.procs" || exit 7
      exec timeout -k 2 20 setpriv --reuid="$2" --regid="$3" --init-groups -- python3 -I -c "$4" /run/seneschal/pwa/pwa.sock' \
      sh "$cgu" "$pwa" "$gpwa" "$PWA_PROBE" 2>&1) || rc=$?
    if [ "$rc" = 0 ]; then
      lapor ok "A3: op status ke pwa.sock sebagai $pwa di cgroup $cgu diterima (helper peer bekerja di unit daemon)"
    elif [ "$rc" = 7 ]; then
      lapor no "A3: tidak bisa masuk cgroup $cgu (cgroup.procs tak tertulis dari shell ini): uji PWA ujung-ke-ujung tak bisa dijalankan: $o"
    else lapor no "A3: op status ke pwa.sock sebagai $pwa di cgroup $cgu DITOLAK/gagal (kode $rc): $o"; fi
    if [ -n "$cgpwa" ]; then
      rc=0
      o=$(timeout -k 2 20 setpriv --reuid="$pwa" --regid="$gpwa" --init-groups -- python3 -I -c "$PWA_PROBE" /run/seneschal/pwa/pwa.sock 2>&1) || rc=$?
      if [ "$rc" = 2 ]; then lapor ok "A3: kontrol, $pwa di LUAR cgroup unit PWA ditolak (PEER_DITOLAK)"
      else lapor no "A3: kontrol, $pwa di LUAR cgroup unit PWA TIDAK ditolak PEER_DITOLAK (kode $rc): $o"; fi
    else
      echo "# A3: SENESCHAL_PWA_CGROUP tak diset: peer PWA hanya diikat uid (kontrol cgroup dilewati)"
    fi
  fi
  if python3 -I -c "$JEDA_PY" /var/lib/seneschal/jeda.json; then lapor ok "daemon TERJEDA (jeda.json tak ada/terjeda)"; else lapor no "jeda.json tidak terjeda atau bukan berkas biasa"; fi
  rc=0
  PY_OPENER=$PY_OPENER python3 -I - /etc/seneschal-sesi/claude-oauth "$ambang" <<'PY' || rc=$?
import json, os, sys, urllib.error, urllib.request
exec(os.environ["PY_OPENER"])  # `langsung`: tanpa proxy env, tanpa redirect
# Kode: 0 di bawah ambang + credits tak menyala, 1 ≥ ambang/bentuk tak dikenal, 3 token ditolak (401/403:
# kedaluwarsa ATAU tanpa scope endpoint ini — keduanya gagal-tertutup), redirect = 5,
# 4 extra_usage menyala, 5 galat lain. Yang dicetak hanya angka/flag, tak pernah token.
token = open(sys.argv[1], encoding="utf-8").read().strip()
ambang = float(sys.argv[2])
q = urllib.request.Request("https://api.anthropic.com/api/oauth/usage",
    headers={"authorization": "Bearer " + token, "anthropic-beta": "oauth-2025-04-20"})
try:
    with langsung.open(q, timeout=15) as r:
        o = json.load(r)
except urllib.error.HTTPError as e:
    print("usage: HTTP", e.code)
    sys.exit(3 if e.code in (401, 403) else 5)
except Exception as e:
    print("usage: tak terbaca", type(e).__name__)
    sys.exit(5)
if not isinstance(o, dict):
    sys.exit(1)
lima = (o.get("five_hour") or {}).get("utilization")
tujuh = (o.get("seven_day") or {}).get("utilization")
eu = (o.get("extra_usage") or {}).get("is_enabled") if isinstance(o.get("extra_usage"), dict) else None
print(f"usage: five_hour={lima} seven_day={tujuh} (persen) extra_usage.is_enabled={eu}")
if eu is True:
    sys.exit(4)
sys.exit(0 if isinstance(tujuh, (int, float)) and not isinstance(tujuh, bool) and tujuh < ambang else 1)
PY
  case $rc in
  0) lapor ok "kuota mingguan < $ambang% dan usage credits tak menyala (endpoint usage)" ;;
  3)
    if [ "${3:-}" = KUOTA-DIKONFIRMASI ]; then
      lapor ok "kuota: endpoint usage menolak setup-token (tanpa scope) → dikonfirmasi pemilik di HP"
    else
      lapor no "kuota: endpoint usage menolak setup-token (tanpa scope); pemilik cek kuota di HP lalu beri KUOTA-DIKONFIRMASI"
    fi
    ;;
  4) lapor no "USAGE CREDITS MENYALA (extra_usage.is_enabled) — matikan di akun Claude, jangan lanjut" ;;
  *) lapor no "kuota mingguan ≥ $ambang% atau usage tak terbaca (gagal-tertutup)" ;;
  esac
  [ "$buruk" = 0 ] || gagal "gerbang lanjut pertama belum lulus (butir 'not ok' di atas)"
  echo "GERBANG LULUS: pemilik boleh 'lanjut' dari HP (PWA)"
}

shift 2
"$T" "$@"
