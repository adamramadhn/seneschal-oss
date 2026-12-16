#!/bin/sh
# Pemasangan MS2 per tahap (README "Urutan pemasangan MS2"; dijalankan ROOT oleh Hermes dari checkout
# ter-verifikasi). Pemakaian: sh deploy/ms2/pasang.sh /root/seneschal-ms2-<TS>.env <tahap 1..12> [arg]
# Setiap galat mencetak "GAGAL: …"; keluar tak terduga (set -e) juga dilaporkan lewat trap EXIT.
set -eu
umask 022
ENVF=${1:-}
T=${2:-}
trap 'rc=$?; [ "$rc" -eq 0 ] || [ "$rc" -eq 99 ] || echo "GAGAL: tahap ${T:-?} berhenti tak terduga (kode $rc); laporkan keluaran di atas"' EXIT
DIR=$(cd "$(dirname "$0")/../.." && pwd)
. "$DIR/deploy/ms2/fungsi.sh"
[ -f "$ENVF" ] || gagal "berkas variabel '$ENVF' tidak ada (jalankan tahap 0)"
. "$ENVF"
case $T in [1-9] | 1[0-2]) ;; *) gagal "tahap '$T' tidak dikenal (1..12)" ;; esac
# Nilai produksi eksplisit: kait tes fungsi.sh tak boleh terwarisi dari env root atau berkas variabel.
PEMILIK_UID=0 AKAR_JALUR=/ EGRESS_DIR=/run/seneschal/egress TUNGGU_DTK=20 JEDA_DTK=3
[ "${CO:-}" = "$DIR" ] && [ "$CO" = "${B:-}/co" ] ||
  gagal "skrip dijalankan dari $DIR, bukan checkout ${B:-?}/co di berkas variabel"
# Sebelum git apa pun: checkout tak bisa disentuh non-root (W1: direktori yang bisa ditebak/ditanam).
for d in "$B" "$CO" "$CO/.git"; do cek_dir_root "$d"; done
[ -z "$(find "$CO" \( ! -uid 0 -o -perm /022 \) ! -type l -print -quit 2>/dev/null)" ] ||
  gagal "checkout $CO memuat berkas milik non-root atau bisa ditulis grup/lain"
[ "$(git_aman rev-parse HEAD 2>/dev/null)" = "$SHA" ] || gagal "checkout $CO bukan $SHA"
[ -z "$(git_aman status --porcelain 2>/dev/null)" ] || gagal "checkout $CO berubah (git status tidak bersih)"
[ "$(id -u)" -eq 0 ] || gagal "harus root"
cd "$CO"
L=/root/seneschal-ms2-$TS
SUMBER=/usr/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe
TUJUAN=/usr/local/lib/seneschal/claude/bin/claude
VERSI="2.1.325 (Claude Code)"

t1() {
  v=$(systemctl --version 2>/dev/null | awk 'NR == 1 { print $2 }')
  [ "${v:-0}" -ge 257 ] 2>/dev/null || gagal "systemd ${v:-?} < 257"
  /usr/bin/node -e 'process.exit(typeof process.execve === "function" ? 0 : 1)' ||
    gagal "/usr/bin/node tanpa process.execve (butuh Node >= 22.15)"
  if [ ! -x /usr/bin/tini ] || ! command -v xfs_quota >/dev/null; then
    # xfsprogs memicu update-initramfs: /boot harus punya ruang (>= 200 MiB).
    bt=$(df -B1 --output=avail /boot 2>/dev/null | tail -n 1) || bt=0
    [ "${bt:-0}" -ge 209715200 ] 2>/dev/null || gagal "/boot kurang ruang untuk update-initramfs (xfsprogs): $(df -h /boot | tail -n 1)"
    s=$(apt-get -s install --no-install-recommends tini xfsprogs 2>&1) || gagal "apt-get -s gagal: $(printf '%s' "$s" | tail -n 3)"
    printf '%s\n' "$s" | cek_apt_simulasi
    NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tini xfsprogs ||
      gagal "apt-get install tini xfsprogs"
  fi
  [ -x /usr/bin/tini ] || gagal "/usr/bin/tini tidak ada"
  for b in bwrap unshare curl gh git ip ss python3 runuser ipcmk ipcrm xfs_quota sha256sum systemd-analyze findmnt; do
    command -v "$b" >/dev/null || gagal "$b tidak ada"
  done
  # C6 #88: helper pra memakai /usr/bin/git (clone rev/plan, Z15) dengan GIT_CONFIG_GLOBAL (git >= 2.32).
  gv=$(/usr/bin/git --version 2>/dev/null | awk '{ print $3 }') || gv=
  [ -n "$gv" ] && [ "$(printf '%s\n2.32\n' "$gv" | sort -V | head -n 1)" = 2.32 ] ||
    gagal "/usr/bin/git ${gv:-tidak ada} < 2.32 (clone rev/plan oleh pra, Z15)"
  [ "$(sysctl -n fs.protected_hardlinks)" = 1 ] || gagal "fs.protected_hardlinks bukan 1"
  df -h /
}

t2() {
  getent group seneschal-agent >/dev/null || groupadd --system seneschal-agent || gagal "groupadd seneschal-agent"
  for u in seneschal seneschal-egress; do
    getent passwd "$u" >/dev/null || useradd --system --user-group --home-dir /nonexistent \
      --no-create-home --shell /usr/sbin/nologin "$u" || gagal "useradd $u"
  done
  for s in $SLOT_SEMUA; do
    getent passwd "seneschal-agent-$s" >/dev/null || useradd --system --user-group --groups seneschal-agent \
      --home-dir /nonexistent --no-create-home --shell /usr/sbin/nologin "seneschal-agent-$s" ||
      gagal "useradd seneschal-agent-$s"
  done
  id seneschal && id seneschal-egress && for s in $SLOT_SEMUA; do id "seneschal-agent-$s"; done
}

t3() {
  install -d -m 0755 /usr/local/lib/seneschal /usr/local/share/seneschal/claude /usr/local/share/doc/seneschal &&
    install -d -m 0555 /usr/local/share/seneschal/netral &&
    install -m 0644 deploy/lib/sesi-lib.mjs deploy/lib/sesi-wrapper.mjs deploy/lib/sesi-helper.mjs \
      deploy/lib/egress.mjs deploy/lib/resolv-bangun.conf deploy/matriks/matriks-sesi.sh deploy/matriks/matriks-fungsi.sh \
      deploy/matriks/matriks-daemon.sh /usr/local/lib/seneschal/ &&
    install -m 0755 deploy/matriks/matriks-claude-palsu.sh /usr/local/lib/seneschal/ &&
    # S7 (#102): shim jembatan mandiri, seluruh jalur milik root tanpa tulis g/o, tanpa ekstensi.
    install -d -m 0755 -o root -g root /usr/local/lib/seneschal/bin &&
    install -m 0755 -o root -g root deploy/lib/seneschal-mcp-shim.cjs /usr/local/lib/seneschal/bin/seneschal-mcp-shim &&
    install -m 0444 deploy/claude/settings.json deploy/claude/CLAUDE.md /usr/local/share/seneschal/claude/ &&
    install -d -m 0555 /usr/local/share/seneschal/claude/agents /usr/local/share/seneschal/claude/commands \
      /usr/local/share/seneschal/claude/skills &&
    install -m 0644 deploy/README.md /usr/local/share/doc/seneschal/README.md || gagal "pemasangan berkas root"
}

t4() {
  h=$(awk '{ print $1 }' deploy/claude/claude-2.1.325.sha256)
  printf '%s' "$h" | grep -Eq '^[0-9a-f]{64}$' || gagal "deploy/claude/claude-2.1.325.sha256 rusak"
  [ -f "$SUMBER" ] || gagal "$SUMBER tidak ada"
  [ "$(sha256sum <"$SUMBER" | awk '{ print $1 }')" = "$h" ] || gagal "sha256 sumber beda dari yang dipaku (npm global berubah?)"
  install -d -m 0755 -o root -g root /usr/local/lib/seneschal/claude /usr/local/lib/seneschal/claude/bin &&
    chmod 0755 /usr/local/lib/seneschal/claude /usr/local/lib/seneschal/claude/bin &&
    install -m 0755 -o root -g root "$SUMBER" "$TUJUAN" || gagal "install biner"
  [ "$(sha256sum <"$TUJUAN" | awk '{ print $1 }')" = "$h" ] || gagal "sha256 tujuan beda"
  cek_jalur_terbuka "$TUJUAN"
  # Baru dijalankan setelah sha256 tujuan terverifikasi.
  [ "$("$TUJUAN" --version 2>/dev/null)" = "$VERSI" ] || gagal "versi $TUJUAN bukan $VERSI"
  echo "claude $VERSI sha256 $h"
}

# Semua cek token GitHub (baca saja) memakai berkas $1: dua repo -oss × Contents/PR/Actions/status, dan
# repo privat lain (env SENESCHAL_CEK_REPO_LAIN, owner/nama; divalidasi cek_repo_lain di fungsi.sh) harus
# 404 (token tak lebih luas dari K5).
# CATATAN: kedua repo -oss PUBLIK, jadi token sah apa pun mendapat 200 di sana. 200 hanya membuktikan token
# VALID dan GitHub terjangkau, BUKAN bahwa token berhak menulis (Contents/PR/Actions per repo -oss): izin
# tulis dan cakupan repo ditegaskan pemilik di pengaturan token. Pembatasan cakupan dibuktikan oleh cek 404.
cek_izin_github() {
  cek_repo_lain
  for r in seneschal-oss hermes-client-oss; do
    # Tanpa check-runs: Checks:read tak tersedia untuk fine-grained PAT (403); gerbang CI memakai Actions API.
    for j in "" /commits/HEAD "/pulls?per_page=1" "/actions/runs?head_sha=$SHA&per_page=1" /commits/HEAD/status; do
      k=$(gh_kode "$1" "repos/adamramadhn/$r$j")
      [ "$k" = 200 ] || gagal "token GitHub: repos/adamramadhn/$r$j → $k (harus 200)"
    done
  done
  k=$(gh_kode "$1" "repos/$SENESCHAL_CEK_REPO_LAIN")
  [ "$k" = 404 ] || gagal "token GitHub menjangkau repo di luar seneschal-oss/hermes-client-oss (repo privat lain: $k, harus 404)"
}

# [<salinan OAuth> <salinan GitHub>] di /root, root 0600, atau [--dari <direktori> <user>] (orkestrator:
# berkas oauth/github milik <user>, hanya DIBACA ke salinan /root). Diperiksa dulu, dipasang hanya bila lulus,
# lalu salinan /root di-shred; sumber di --dari tak pernah diubah atau dihapus.
t5() {
  # Gagal-tertutup SEBELUM salinan/pemasangan apa pun (juga varian ulang tanpa argumen).
  cek_repo_lain
  O=/etc/seneschal-sesi/claude-oauth
  G=/etc/seneschal/github-token
  if [ "${1:-}" = --dari ]; then
    [ $# -eq 3 ] || gagal "pemakaian: tahap 5 --dari <direktori> <user>"
    u=$(id -u "$3" 2>/dev/null) || gagal "user $3 tidak ada"
    [ "$u" != 0 ] || gagal "sumber --dari tidak boleh milik root"
    salin_rahasia "$2" oauth /root/seneschal-ms2-oauth.tmp "$u"
    salin_rahasia "$2" github /root/seneschal-ms2-github.tmp "$u"
    set -- /root/seneschal-ms2-oauth.tmp /root/seneschal-ms2-github.tmp
  fi
  if [ $# -ge 2 ]; then
    for f in "$1" "$2"; do
      case $f in /root/*) ;; *) gagal "salinan token harus di /root ($f)" ;; esac
      [ -f "$f" ] && [ ! -L "$f" ] || gagal "$f bukan berkas biasa"
      cek_mode "$f" 600
    done
    cek_oauth "$1"
    cek_github "$2"
    cek_izin_github "$2"
    install -d -m 0700 -o root -g root /etc/seneschal-sesi /etc/seneschal &&
      install -m 0600 -o root -g root "$1" "$O" &&
      install -m 0600 -o root -g root "$2" "$G" || gagal "pemasangan token"
    shred -u "$1" "$2" || gagal "shred salinan token"
  fi
  cek_mode /etc/seneschal-sesi 700
  cek_mode "$O" 600
  cek_oauth "$O"
  cek_mode /etc/seneschal 700
  cek_mode "$G" 600
  cek_github "$G"
  [ $# -ge 2 ] || cek_izin_github "$G"
  echo "Workflows/Administration: tak bisa dicek tanpa operasi tulis — pernyataan pemilik saat membuat token."
}

t6() {
  install -m 0644 deploy/systemd/seneschal.slice deploy/systemd/seneschal-sesi-*@.service \
    deploy/systemd/seneschal-kotak-*@.service deploy/systemd/seneschal-egress.service /etc/systemd/system/ &&
    install -d -m 0755 /etc/systemd/system/seneschal-sesi-.service.d /etc/systemd/system/seneschal-kotak-.service.d &&
    install -m 0644 deploy/systemd/seneschal-sesi-.service.d/10-luar.conf /etc/systemd/system/seneschal-sesi-.service.d/ &&
    install -m 0644 deploy/systemd/seneschal-kotak-.service.d/10-sandbox.conf /etc/systemd/system/seneschal-kotak-.service.d/ &&
    # Sisa MS2 sebelumnya: drop-in sandbox lama di unit luar, dan drop-in INSTANCE (matriks lama memasang
    # ExecStart= di seneschal-sesi-<slot>@<id>.service.d → kini akan jalan sebagai root tanpa sandbox).
    rm -f /etc/systemd/system/seneschal-sesi-.service.d/10-sandbox.conf &&
    rm -rf /etc/systemd/system/seneschal-sesi-*@*.service.d /etc/systemd/system/seneschal-kotak-*@*.service.d &&
    install -m 0644 deploy/tmpfiles.d/seneschal.conf /etc/tmpfiles.d/ &&
    systemd-tmpfiles --create /etc/tmpfiles.d/seneschal.conf &&
    install -m 0644 deploy/polkit/10-seneschal.rules /etc/polkit-1/rules.d/ &&
    systemctl daemon-reload || gagal "pemasangan unit/tmpfiles/polkit"
}

t7() {
  a=$(curl -4 -fsS --max-time 10 https://ifconfig.me 2>/dev/null) || a=
  b=$(curl -4 -fsS --max-time 10 https://api.ipify.org 2>/dev/null) || b=
  [ -n "$a" ] && [ "$a" = "$b" ] && [ "$a" = "$IP_HARAP" ] ||
    gagal "IP publik terdeteksi '$a'/'$b' bukan '$IP_HARAP'; laporkan ke pemilik"
  ! ip -o addr show scope global | grep -q temporary || gagal "ada alamat IPv6 temporary; laporkan ke pemilik"
  global=$(ip -o addr show scope global | awk '{ print $4 }' | cut -d/ -f1 | tr '\n' ' ')
  install -d -m 0755 /etc/systemd/system/seneschal-egress.service.d &&
    printf '[Service]\nIPAddressDeny=%s %s\n' "$a" "$global" >/etc/systemd/system/seneschal-egress.service.d/20-ip-host.conf &&
    systemctl daemon-reload && systemctl enable seneschal-egress.service || gagal "drop-in/enable egress"
  mulai=$(date +%s)
  systemctl restart seneschal-egress.service || gagal "restart egress"
  # Baseline SETELAH restart kembali (Type=exec: proses sudah exec); NRestarts direset pada start manual.
  pid0=$(systemctl show -P MainPID seneschal-egress.service) || gagal "MainPID tak terbaca"
  tunggu_egress "$mulai" "$pid0"
  systemctl show -P IPAddressDeny seneschal-egress.service
  ls -l "$EGRESS_DIR"/*/api.sock
}

t8() { # <n>G
  n=${1%G}
  [ "$n" != "${1:-}" ] || gagal "pemakaian: tahap 8 <n>G"
  # Sisa image sementara dari percobaan yang terputus keras (milik root, bukan symlink) dibuang dulu.
  b=/var/lib/seneschal-spool/spool.img.baru
  if [ -e "$b" ] || [ -L "$b" ]; then
    [ ! -L "$b" ] && [ "$(stat -c %u "$b")" = 0 ] || gagal "$b bukan berkas root; laporkan"
    rm -f "$b"
  fi
  if [ ! -e /var/lib/seneschal-spool/spool.img ]; then
    set -- $(df -B1 --output=avail,size / | tail -n 1)
    cek_ruang_spool "$n" "$1" "$2"
  fi
  sh deploy/spool/siapkan-spool.sh "${n}G" 8g || gagal "siapkan-spool (lihat pesan di atas)"
  findmnt -no FSTYPE,OPTIONS /var/spool/seneschal | grep -Eq '^xfs .*prjquota' || gagal "spool bukan XFS prjquota"
}

t9() {
  u=$(cat /proc/sys/kernel/random/uuid)
  rc=0
  o=$(systemd-analyze verify --recursive-errors=no "seneschal-sesi-p1@$u.service" "seneschal-kotak-p1@$u.service" \
    seneschal.slice seneschal-egress.service var-spool-seneschal.mount 2>&1) || rc=$?
  if [ "$rc" != 0 ] || [ -n "$o" ]; then
    printf '%s\n' "$o"
    gagal "systemd-analyze verify (kode $rc) berkeluaran (unit Seneschal; unit dependensi host diabaikan --recursive-errors=no): LAPORKAN, JANGAN perbaiki"
  fi
  # Drop-in yang berlaku persis milik Seneschal; tak ada drop-in instance sisa (mis. ExecStart= matriks lama).
  for p in "seneschal-sesi-p1@$u.service 10-luar.conf" "seneschal-kotak-p1@$u.service 10-sandbox.conf"; do
    d=$(systemctl show -P DropInPaths "${p% *}") || gagal "DropInPaths ${p% *} tak terbaca"
    [ "$(basename "$d")" = "${p#* }" ] && [ "$(printf '%s\n' $d | wc -l)" = 1 ] || gagal "drop-in ${p% *} tak terduga: $d"
  done
  sisa=$(ls -d /etc/systemd/system/seneschal-sesi-*@*.service.d /etc/systemd/system/seneschal-kotak-*@*.service.d 2>/dev/null || true)
  [ -z "$sisa" ] || gagal "drop-in instance sisa (hapus lewat tahap 6): $sisa"
  # Skor security untuk unit KOTAK (sandbox); unit luar sengaja root tanpa namespace.
  sec=$(systemd-analyze security "seneschal-kotak-p1@$u.service" 2>&1) || {
    printf '%s\n' "$sec" | tail -n 5
    gagal "systemd-analyze security gagal"
  }
  printf '%s\n' "$sec" | tail -n 1 | tee "$L.security"
}

t10() {
  # unshare --net sebagai root: netns baru dengan lo MATI → naikkan lo dulu (bwrap menaikkannya sendiri).
  TMPDIR=/var/tmp unshare --net sh -c 'ip link set lo up && exec "$@"' sh \
    /usr/bin/node deploy/matriks/uji-claude-tiruan.mjs "$TUJUAN" >"$L-uji-claude.log" 2>&1 || true
  cat "$L-uji-claude.log"
  ! grep -q '^not ok' "$L-uji-claude.log" && [ "$(tail -n 1 "$L-uji-claude.log")" = "selesai gagal=0" ] ||
    gagal "uji-claude-tiruan (mode tunnel atau §4.3 berubah pada biner ini)"
}

t11() {
  for s in p1 rev; do
    n=0
    [ "$s" != p1 ] || n=1
    # WAJIB_SHIM=1: shim S7 dipasang tahap 3 sejak #102; tak ada → matriks gagal (bukan dilewati).
    IP_PUBLIK=$IP_HARAP API_NYATA=$n WAJIB_SHIM=1 sh deploy/matriks/matriks-host.sh "$s" >"$L-matriks-$s.log" 2>&1 || true
    cat "$L-matriks-$s.log"
    ! grep -q '^not ok' "$L-matriks-$s.log" && [ "$(tail -n 1 "$L-matriks-$s.log")" = "selesai gagal=0" ] ||
      gagal "matriks $s. Bila yang gagal hanya IPAddressDeny karena IP host baru (mis. bridge docker): ulangi tahap 7 lalu tahap 11"
  done
}

t12() {
  echo "== MS2 $TS SHA $SHA"
  cat "$L.tahap"
  echo "claude: $("$TUJUAN" --version) $(sha256sum <"$TUJUAN" | awk '{ print $1 }')"
  echo "security: $(cat "$L.security")"
  for f in uji-claude matriks-p1 matriks-rev; do
    echo "$f: $(grep -c '^ok' "$L-$f.log") ok, $(tail -n 1 "$L-$f.log")"
  done
  systemctl is-active --quiet seneschal-egress.service ||
    gagal "seneschal-egress tidak aktif; checkout $B BELUM dihapus"
  cd /
  rm -rf "$B"
  echo "checkout $B dihapus"
}

shift 2
"t$T" "$@"
