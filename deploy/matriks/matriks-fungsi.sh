# Fungsi bersama matriks-host.sh dan matriks-sesi.sh (di-source, bukan dijalankan). Milik root,
# /usr/local/lib/seneschal/. Aturan: perintah yang tidak ada (127) atau tak bisa dieksekusi (126) selalu
# GAGAL; "ditolak" hanya lulus bila keluarannya cocok pola penolakan yang diharapkan.
gagal=0
RO='Read-only file system|Permission denied|busy'
buruk() {
  echo "not ok - $1"
  gagal=1
}
# Perintah sebenarnya di balik pembungkus (sen …, runuser -u <user> -- …), untuk command -v.
inti() {
  case $1 in
  sen)
    shift
    inti "$@"
    ;;
  runuser)
    if [ $# -ge 5 ] && [ "$2" = -u ] && [ "$4" = -- ]; then
      shift 4
      inti "$@"
    else
      printf '%s' "$1"
    fi
    ;;
  *) printf '%s' "$1" ;;
  esac
}
cek() {
  n=$1
  shift
  c=$(inti "$@")
  command -v "$c" >/dev/null 2>&1 || {
    buruk "$n (perintah $c tidak ada)"
    return
  }
  if "$@" >/dev/null 2>&1; then echo "ok - $n"; else buruk "$n"; fi
}
tolak() {
  n=$1
  pola=$2
  shift 2
  c=$(inti "$@")
  command -v "$c" >/dev/null 2>&1 || {
    buruk "$n (perintah $c tidak ada)"
    return
  }
  out=$("$@" 2>&1)
  rc=$?
  if [ "$rc" -eq 0 ] || [ "$rc" -eq 126 ] || [ "$rc" -eq 127 ]; then
    buruk "$n (rc=$rc)"
  elif printf '%s\n' "$out" | grep -Eq "$pola"; then
    echo "ok - $n"
  else
    buruk "$n (rc=$rc, pesan tak cocok: $(printf '%s' "$out" | head -c 200 | tr '\n' ' '))"
  fi
}
# Lulus bila tak satu pun jalur ada.
tidak_ada() {
  n=$1
  shift
  for p in "$@"; do
    if [ -e "$p" ] || [ -L "$p" ]; then
      buruk "$n ($p ada)"
      return
    fi
  done
  echo "ok - $n"
}
kosong() { test -z "$(ls -A "$1" 2>/dev/null)"; }
# InaccessiblePaths: direktori → isi tak terdaftar; BERKAS → ditimpa simpul inaccessible PID 1 (mode 0000,
# 0 byte) dan tak bisa dibaca (`ls -A berkas` selalu mencetak namanya, jadi `kosong` tak berlaku, MS2 p4);
# tak ada di host (awalan "-") → lulus.
tak_terbaca() {
  if [ -d "$1" ]; then
    # Simpul inaccessible/dir bermode d---------: wajib mode 0 juga, karena `ls -A` gagal pula untuk direktori
    # yang bisa ditelusuri tapi tak bisa di-list (mis. 0751/0311) → tanpa ini cek lulus walau isinya terbaca.
    [ "$(stat -c %a "$1")" = 0 ] && kosong "$1"
  elif [ -e "$1" ] || [ -L "$1" ]; then
    [ "$(stat -c '%a %s' "$1")" = "0 0" ] && ! cat "$1" >/dev/null 2>&1
  fi
}
# cgroup.procs dibaca dengan builtin `read` (bukan `cat`: pid cat ikut terdaftar lalu sudah hilang saat
# dicek, MS2 p4); setiap pid harus hidup di namespace PID sesi (proses host/sesi lain tak punya /proc/<pid>).
# Variabel berawalan _cg_: fungsi ini jalan di shell yang sama dengan `cek`, yang memakai $n sebagai nama cek.
cgroup_hanya_hidup() {
  _cg_n=0
  while read -r _cg_i; do
    _cg_n=$((_cg_n + 1))
    { [ "$_cg_i" != 0 ] && [ -d "/proc/$_cg_i" ]; } || return 1
  done <"$1"
  [ "$_cg_n" -gt 0 ]
}
