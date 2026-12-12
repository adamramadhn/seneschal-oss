# Fungsi pemasangan MS2 (di-source pasang.sh dan tes vitest; bukan dijalankan langsung). Setiap jalur galat
# memanggil gagal(), yang mencetak "GAGAL: …" ke stdout (dibaca Hermes) lalu keluar 99.
# Kait tes (pasang.sh menimpanya dengan nilai produksi): PEMILIK_UID, AKAR_JALUR, EGRESS_DIR, TUNGGU_DTK, JEDA_DTK.
PEMILIK_UID=${PEMILIK_UID:-0}
AKAR_JALUR=${AKAR_JALUR:-/}
EGRESS_DIR=${EGRESS_DIR:-/run/seneschal/egress}
TUNGGU_DTK=${TUNGGU_DTK:-20}
JEDA_DTK=${JEDA_DTK:-3}
SLOT_SEMUA="p1 p2 rev plan"

gagal() {
  echo "GAGAL: $*"
  exit 99
}

# Isi berkas = satu token `claude setup-token`; hanya satu newline akhir dibuang. Tak pernah mencetak isi.
cek_oauth() {
  python3 -I -c 'import re, sys
d = open(sys.argv[1], "rb").read()
if d.endswith(b"\n"):
    d = d[:-1]
sys.exit(0 if re.fullmatch(rb"sk-ant-oat01-[A-Za-z0-9_-]{20,400}", d) else 1)' "$1" ||
    gagal "format token OAuth tak dikenal — jangan tampilkan isinya, laporkan ke pemilik"
}

# Token GitHub: satu baris tanpa spasi (format fine-grained github_pat_…); isi tak dicetak.
cek_github() {
  python3 -I -c 'import re, sys
d = open(sys.argv[1], "rb").read()
if d.endswith(b"\n"):
    d = d[:-1]
sys.exit(0 if re.fullmatch(rb"github_pat_[A-Za-z0-9_]{20,400}", d) else 1)' "$1" ||
    gagal "format token GitHub tak dikenal (harus fine-grained github_pat_…) — jangan tampilkan isinya, laporkan ke pemilik"
}

# git untuk checkout MS2: daftar safe.directory dikosongkan (cek kepemilikan berlaku walau ada "*" global),
# tanpa fsmonitor dan hook.
git_aman() {
  git -c safe.directory= -c core.fsmonitor= -c core.hooksPath=/dev/null -C "$CO" "$@"
}

# Direktori milik PEMILIK_UID, bukan symlink, tanpa tulis grup/lain.
cek_dir_root() {
  [ -d "$1" ] && [ ! -L "$1" ] || gagal "$1 bukan direktori (atau symlink)"
  m=$(stat -c '%u %a' "$1")
  [ "${m% *}" = "$PEMILIK_UID" ] && [ $((0${m#* } & 022)) -eq 0 ] ||
    gagal "$1 harus milik uid $PEMILIK_UID tanpa tulis g/o (sekarang $m)"
}

# Salin token dari direktori orkestrator (milik <uid>, 0700) ke <tujuan> (0600) TANPA mengikuti symlink:
# direktori dan berkas dibuka O_NOFOLLOW lalu diperiksa lewat fstat (berkas biasa, milik <uid>, tanpa izin
# g/o, <= 4 KiB), jadi tak ada celah tukar-symlink di antara cek dan baca. Sumber tidak diubah/dihapus.
salin_rahasia() { # <direktori> <nama> <tujuan> <uid>
  python3 -I -c 'import os, stat, sys
d, n, t, u = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
def ok(st, jenis, mode):
    return jenis(st.st_mode) and st.st_uid == u and stat.S_IMODE(st.st_mode) & 0o077 == 0 and (mode is None or stat.S_IMODE(st.st_mode) == mode)
try:
    fd_d = os.open(d, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    if not ok(os.fstat(fd_d), stat.S_ISDIR, 0o700):
        sys.exit(2)
    fd = os.open(n, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd_d)
    st = os.fstat(fd)
    if not ok(st, stat.S_ISREG, None) or st.st_size > 4096:
        sys.exit(3)
    isi = os.read(fd, 4097)
    fd_t = os.open(t, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    os.fchmod(fd_t, 0o600)
    os.write(fd_t, isi)
    os.close(fd_t)
except OSError:
    sys.exit(4)' "$1" "$2" "$3" "$4" ||
    gagal "sumber token $1/$2 tidak sah (harus direktori 0700 dan berkas biasa tanpa izin g/o, milik uid $4, bukan symlink)"
}

# Berkas/direktori milik PEMILIK_UID dengan mode persis.
cek_mode() {
  [ -e "$1" ] || gagal "$1 tidak ada"
  [ "$(stat -c '%u %a' "$1")" = "$PEMILIK_UID $2" ] || gagal "$1 harus milik uid $PEMILIK_UID mode $2 (sekarang $(stat -c '%u %a' "$1"))"
}

# Setiap komponen jalur dari / sampai berkas: milik PEMILIK_UID, bukan symlink, tanpa tulis g/o, dan
# o+rx (slot sesi harus bisa menelusuri dan mengeksekusi).
cek_jalur_terbuka() {
  p=$1
  while :; do
    [ ! -L "$p" ] || gagal "$p symlink"
    m=$(stat -c '%u %a' "$p" 2>/dev/null) || gagal "$p tidak ada"
    u=${m% *}
    a=$((0${m#* }))
    [ "$u" = "$PEMILIK_UID" ] || gagal "$p bukan milik uid $PEMILIK_UID"
    [ $((a & 022)) -eq 0 ] && [ $((a & 005)) -eq 5 ] || gagal "$p mode ${m#* } (harus 755/555-an: o+rx, tanpa tulis g/o)"
    [ "$p" = "$AKAR_JALUR" ] || [ "$p" = / ] && break
    p=$(dirname "$p")
  done
}

# Keluaran `apt-get -s install` di stdin: tolak penghapusan paket dan upgrade paket yang sudah terpasang.
cek_apt_simulasi() {
  s=$(cat)
  if printf '%s\n' "$s" | grep -q '^Remv '; then gagal "apt akan menghapus paket: $(printf '%s\n' "$s" | grep '^Remv ' | head -n 3 | tr '\n' ' ')"; fi
  if printf '%s\n' "$s" | grep -Eq '^Inst [^ ]+ \['; then gagal "apt akan meng-upgrade paket terpasang: $(printf '%s\n' "$s" | grep -E '^Inst [^ ]+ \[' | head -n 3 | tr '\n' ' ')"; fi
  return 0
}

# Ukuran image spool (<n>G) harus muat dengan menyisakan >= 20% root fs: n GiB <= avail - size/5.
cek_ruang_spool() { # <n> <avail byte> <size byte>
  case $1 in '' | *[!0-9]*) gagal "ukuran spool harus <n>G" ;; esac
  sisa=$(($2 - $3 / 5))
  [ $(($1 * 1073741824)) -le "$sisa" ] ||
    gagal "spool $1G tidak muat: tersedia $(($2 / 1073741824))G, wajib sisa 20% root fs ($(($3 / 5 / 1073741824))G); pilih <n> <= $((sisa / 1073741824))"
}

# Setelah `systemctl restart` pada detik <mulai>: tunggu <= TUNGGU_DTK sampai empat api.sock ada dengan
# mtime >= mulai (socket basi dari start sebelumnya tidak dihitung), lalu setelah jeda > RestartSec (2 dtk)
# pastikan unit masih aktif dengan MainPID yang sama dengan <pid0> (dibaca setelah restart kembali): crash
# sesaat setelah listen berarti PID baru atau unit tak aktif.
tunggu_egress() { # <mulai epoch> <pid0>
  i=0
  while :; do
    ok=1
    for s in $SLOT_SEMUA; do
      f=$EGRESS_DIR/$s/api.sock
      if [ ! -S "$f" ] || [ "$(stat -c %Y "$f")" -lt "$1" ]; then ok=0; fi
    done
    [ "$ok" = 1 ] && break
    i=$((i + 1))
    if [ "$i" -gt $((TUNGGU_DTK * 2)) ]; then
      journalctl -u seneschal-egress.service --since "@$1" --no-pager -o cat 2>/dev/null | tail -n 20
      gagal "egress tidak siap: empat api.sock baru tak muncul dalam ${TUNGGU_DTK} dtk"
    fi
    sleep 0.5
  done
  sleep "$JEDA_DTK"
  pid=$(systemctl show -P MainPID seneschal-egress.service 2>/dev/null) || pid=x
  if ! systemctl is-active --quiet seneschal-egress.service || [ "$pid" != "$2" ] || [ "$pid" = 0 ]; then
    journalctl -u seneschal-egress.service --since "@$1" --no-pager -o cat 2>/dev/null | tail -n 20
    gagal "egress tidak siap: unit tak aktif atau restart sendiri (MainPID $2 -> $pid)"
  fi
}

# Repo privat lain yang TIDAK boleh terjangkau token GitHub daemon: env SENESCHAL_CEK_REPO_LAIN, format
# owner/nama (tak diberi nilai bawaan: repo fiktif selalu 404 dan membuat cek 404 hampa). Gagal-tertutup bila
# kosong atau salah format; pesan tak pernah mencetak nilainya.
cek_repo_lain() {
  v=${SENESCHAL_CEK_REPO_LAIN:-}
  [ -n "$v" ] || gagal "env SENESCHAL_CEK_REPO_LAIN kosong (repo privat lain owner/nama yang tak boleh terjangkau token; lihat README, tahap 5)"
  case $v in */*) ;; *) gagal "SENESCHAL_CEK_REPO_LAIN bukan format owner/nama" ;; esac
  o=${v%%/*}
  m=${v#*/}
  case $o in '' | *[!A-Za-z0-9-]*) gagal "SENESCHAL_CEK_REPO_LAIN bukan format owner/nama (owner: huruf, angka, -)" ;; esac
  case $m in '' | *[!A-Za-z0-9._-]*) gagal "SENESCHAL_CEK_REPO_LAIN bukan format owner/nama (nama: huruf, angka, ., _, -)" ;; esac
  case $o in -* | *- | *--*) gagal "SENESCHAL_CEK_REPO_LAIN bukan format owner/nama (owner: tanpa - di awal/akhir atau --)" ;; esac
  [ "${#o}" -le 39 ] || gagal "SENESCHAL_CEK_REPO_LAIN bukan format owner/nama (owner: maks 39 karakter)"
  [ "${#m}" -le 100 ] || gagal "SENESCHAL_CEK_REPO_LAIN bukan format owner/nama (nama: maks 100 karakter)"
  case $m in . | ..) gagal "SENESCHAL_CEK_REPO_LAIN bukan format owner/nama (nama: bukan . atau ..)" ;; esac
}

# Akses GitHub dengan token berkas $1 (env sementara, config gh sementara); keluaran: kode HTTP atau "galat".
gh_kode() { # <berkas token> <jalur api>
  d=$(mktemp -d)
  e=$(GH_TOKEN=$(cat "$1") GH_CONFIG_DIR=$d GH_PROMPT_DISABLED=1 gh api --silent "$2" 2>&1 >/dev/null) && k=200 || {
    k=$(printf '%s\n' "$e" | sed -n 's/.*(HTTP \([0-9][0-9][0-9]\)).*/\1/p' | head -n 1)
    k=${k:-galat}
  }
  rm -rf "$d"
  echo "$k"
}
