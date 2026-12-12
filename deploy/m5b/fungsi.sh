# shellcheck shell=sh
# Fungsi tahap m5 M5b (di-source deploy/m5b/pasang.sh dan tes vitest; bukan dijalankan langsung). Galat lewat
# gagal() (didefinisikan pemanggil: deploy/ms2/fungsi.sh → "GAGAL: …", keluar 99).

# Argumen pemilik m5: KUNCI=NILAI, non-rahasia, ditulis ke drop-in 20-konfig.conf. Aturan = uraiKonfigDaemon
# (src/daemon/masuk.ts) + uraiKonfigPerakitan (src/daemon/perakitan.ts); validasi definitif tetap dijalankan
# dengan kode dist/ yang akan dipasang (m5), ini lapis awal + penjaga isi drop-in (tanpa spasi/kutip/%/newline).
# Wajib: REPO, PROJECT, AKUN_GITHUB. Opsional: CAIRN_MC2 (0/1), SESI_PER_HARI (0..10000), WORKFLOW_CI, PWA_USER,
# PWA_CGROUP, AMBANG_MINGGUAN_MAKS (plafon kuota mingguan runtime, 1..100, bawaan daemon 80), PROBE_PER_HARI
# (anggaran probe kuota per hari, 0..1000, bawaan daemon 24), LEPAS_BILA_AMBANG_DINAIKKAN (0/1, bawaan daemon 0). Hasil: variabel K_<KUNCI> (kosong = tak diset, bawaan titik masuk berlaku).
urai_konfig_m5() {
  K_REPO='' K_PROJECT='' K_AKUN_GITHUB='' K_CAIRN_MC2='' K_SESI_PER_HARI='' K_WORKFLOW_CI='' K_PWA_USER='' K_PWA_CGROUP=''
  K_AMBANG_MINGGUAN_MAKS='' K_PROBE_PER_HARI='' K_LEPAS_BILA_AMBANG_DINAIKKAN=''
  for a in "$@"; do
    k=${a%%=*}
    v=${a#*=}
    [ "$k" != "$a" ] || gagal "argumen m5 '$a' bukan KUNCI=NILAI"
    case $k in
    REPO | PROJECT | AKUN_GITHUB | CAIRN_MC2 | SESI_PER_HARI | WORKFLOW_CI | PWA_USER | PWA_CGROUP | \
      AMBANG_MINGGUAN_MAKS | PROBE_PER_HARI | LEPAS_BILA_AMBANG_DINAIKKAN) ;;
    *) gagal "kunci m5 tak dikenal: $k" ;;
    esac
    eval "lama=\${K_$k}"
    [ -z "$lama" ] || gagal "kunci m5 ganda: $k"
    [ -n "$v" ] || gagal "nilai $k kosong"
    eval "K_$k=\$v"
  done
  # grep -x memeriksa PER BARIS: nilai bernewline ("a\nb") akan lolos dan menyisipkan baris ke drop-in →
  # newline ditolak lebih dulu (pola TS ^…$ tanpa flag m juga menolaknya).
  nl='
'
  cocok() {
    case $2 in *"$nl"*) return 1 ;; esac
    printf '%s' "$2" | grep -Eqx "$1"
  }
  cocok '[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}' "$K_REPO" || gagal "REPO '$K_REPO' bukan <pemilik>/<repo>"
  cocok 'PRJ-[1-9][0-9]{0,8}' "$K_PROJECT" || gagal "PROJECT '$K_PROJECT' bukan PRJ-n"
  cocok '[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?(\[bot\])?' "$K_AKUN_GITHUB" ||
    gagal "AKUN_GITHUB '$K_AKUN_GITHUB' bukan login GitHub"
  [ -z "$K_CAIRN_MC2" ] || cocok '[01]' "$K_CAIRN_MC2" || gagal "CAIRN_MC2 hanya 0/1"
  if [ -n "$K_SESI_PER_HARI" ]; then
    cocok '0|[1-9][0-9]{0,4}' "$K_SESI_PER_HARI" && [ "$K_SESI_PER_HARI" -le 10000 ] ||
      gagal "SESI_PER_HARI di luar 0..10000"
  fi
  if [ -n "$K_AMBANG_MINGGUAN_MAKS" ]; then
    cocok '[1-9][0-9]{0,2}' "$K_AMBANG_MINGGUAN_MAKS" && [ "$K_AMBANG_MINGGUAN_MAKS" -le 100 ] ||
      gagal "AMBANG_MINGGUAN_MAKS di luar 1..100"
  fi
  if [ -n "$K_PROBE_PER_HARI" ]; then
    cocok '0|[1-9][0-9]{0,3}' "$K_PROBE_PER_HARI" && [ "$K_PROBE_PER_HARI" -le 1000 ] ||
      gagal "PROBE_PER_HARI di luar 0..1000"
  fi
  [ -z "$K_LEPAS_BILA_AMBANG_DINAIKKAN" ] || cocok '[01]' "$K_LEPAS_BILA_AMBANG_DINAIKKAN" ||
    gagal "LEPAS_BILA_AMBANG_DINAIKKAN hanya 0/1"
  [ -z "$K_WORKFLOW_CI" ] || cocok '[A-Za-z0-9][A-Za-z0-9._-]{0,99}' "$K_WORKFLOW_CI" || gagal "WORKFLOW_CI tidak valid"
  [ -z "$K_PWA_USER" ] || cocok '[a-z_][a-z0-9_-]{0,31}' "$K_PWA_USER" || gagal "PWA_USER tidak valid"
  if [ -n "$K_PWA_CGROUP" ]; then
    cocok '/[A-Za-z0-9@._/-]{1,512}' "$K_PWA_CGROUP" || gagal "PWA_CGROUP tidak valid"
    case /$K_PWA_CGROUP/ in */./* | */../*) gagal "PWA_CGROUP memuat segmen . atau .." ;; esac
  fi
  return 0
}

# Isi drop-in seneschal.service.d/20-konfig.conf dari K_* (sesudah urai_konfig_m5). Hanya SENESCHAL_*; nilai
# sudah dibatasi karakter aman (tanpa spasi, kutip, %, $, newline), jadi aman di Environment="…".
isi_konfig_m5() { # <TS> <SHA>
  printf '%s\n' "# Dibuat tahap m5 M5b (TS $1, SHA $2). NON-RAHASIA; rahasia hanya lewat LoadCredential." '[Service]'
  for k in REPO PROJECT AKUN_GITHUB CAIRN_MC2 SESI_PER_HARI WORKFLOW_CI PWA_USER PWA_CGROUP AMBANG_MINGGUAN_MAKS PROBE_PER_HARI LEPAS_BILA_AMBANG_DINAIKKAN; do
    eval "v=\${K_$k}"
    [ -z "$v" ] || printf 'Environment="SENESCHAL_%s=%s"\n' "$k" "$v"
  done
}

# Gerbang kode m5 (berbasis identifier, tahan perubahan kecil): checkout <akar> wajib punya perakitan produksi
# (#111), jembatan per slot (#112), dan server PWA (#113). Mencetak butir yang kurang; kode 1 bila ada.
gerbang_kode() { # <akar repo>
  s=$1/packages/orchestrator/src
  kurang=
  grep -q 'perakitanProduksi(' "$s/cli.ts" 2>/dev/null || kurang="$kurang perakitan(#111:cli→perakitanProduksi)"
  grep -q 'export function periksaPerakitan' "$s/daemon/perakitan.ts" 2>/dev/null ||
    kurang="$kurang perakitan(#111:periksaPerakitan)"
  [ -f "$s/daemon/jembatan.ts" ] && grep -q 'JALUR_JEMBATAN_BAWAAN' "$s/daemon/perakitan.ts" 2>/dev/null ||
    kurang="$kurang jembatan(#112)"
  grep -q 'JALUR_PWA_BAWAAN' "$s/daemon/perakitan.ts" 2>/dev/null && grep -q 'SENESCHAL_PWA_USER' "$s/daemon/perakitan.ts" ||
    kurang="$kurang pwa(#113)"
  [ -z "$kurang" ] && return 0
  echo "$kurang"
  return 1
}

# Petunjuk untuk kode galat titik masuk daemon (baris journal "daemon_gagal" kode_galat).
petunjuk_galat() { # <kode>
  case $1 in
  PERAKITAN_TIDAK_LENGKAP) echo "spool/unit sesi+kotak/direktori jembatan/user slot atau user PWA belum lengkap: ulangi MS2 tahap 6/8 dan m3 (detail jalur di journal)" ;;
  KONFIG_DAEMON_TIDAK_VALID) echo "argumen m5 (REPO/PROJECT/AKUN_GITHUB/opsional) ditolak titik masuk: perbaiki lalu ulangi m5" ;;
  RAHASIA_DI_ENV) echo "env manajer systemd memuat variabel terlarang (GH_TOKEN/ANTHROPIC_*/…): bersihkan systemctl show-environment" ;;
  KREDENSIAL_TIDAK_VALID) echo "credential /etc/seneschal/{github-token,cairn-*-token} berbentuk salah: ulangi MS2 tahap 5 / m2" ;;
  DAEMON_SUDAH_BERJALAN) echo "instans daemon lain memegang daemon.lock: periksa proses seneschal" ;;
  *) echo "lihat journalctl -u seneschal.service; laporkan" ;;
  esac
}

# Ekstrak tar hasil build (stdout unit build sekali pakai) ke <tujuan> yang BELUM ada, sebagai root. Hanya entri
# direktori dan berkas biasa di bawah dist/ (tanpa '..', jalur absolut, symlink, hardlink, device, FIFO),
# berkas hanya .js/.js.map/.d.ts/.d.ts.map, ≤ 20000 entri dan ≤ 256 MiB; dist/bin/seneschal.js wajib ada.
# Mode dari tar diabaikan: direktori 0755, berkas 0644, pemilik = pemanggil (root). Galat → pesan + kode 1.
ekstrak_dist() { # <tar> <tujuan>
  python3 -I - "$1" "$2" <<'PY'
import os, sys, tarfile
src, tujuan = sys.argv[1], sys.argv[2]
SUFIKS = (".js", ".js.map", ".d.ts", ".d.ts.map")
def tolak(p):
    print("ekstrak_dist:", p)
    sys.exit(1)
if os.path.lexists(tujuan):
    tolak("tujuan sudah ada")
total = 0
with tarfile.open(src, mode="r:") as t:
    anggota = t.getmembers()
    if len(anggota) > 20000:
        tolak("terlalu banyak entri")
    for m in anggota:
        n = m.name[2:] if m.name.startswith("./") else m.name
        n = n.rstrip("/")
        bagian = n.split("/")
        if n.startswith("/") or ".." in bagian or "" in bagian or bagian[0] != "dist":
            tolak(f"jalur tak sah: {m.name!r}")
        if not (m.isdir() or m.isreg()):
            tolak(f"bukan berkas biasa/direktori: {m.name!r}")
        if m.isreg() and not n.endswith(SUFIKS):
            tolak(f"sufiks tak diizinkan: {m.name!r}")
        total += m.size
        if total > 256 * 1024 * 1024:
            tolak("terlalu besar")
    os.mkdir(tujuan, 0o755)
    for m in anggota:
        n = (m.name[2:] if m.name.startswith("./") else m.name).rstrip("/")
        rel = n[len("dist"):].lstrip("/")
        p = os.path.join(tujuan, rel) if rel else tujuan
        if m.isdir():
            os.makedirs(p, mode=0o755, exist_ok=True)
            continue
        os.makedirs(os.path.dirname(p), mode=0o755, exist_ok=True)
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
        with os.fdopen(fd, "wb") as f, t.extractfile(m) as s:
            while True:
                b = s.read(1 << 20)
                if not b:
                    break
                f.write(b)
        os.chmod(p, 0o644)
    for akar, dirs, _ in os.walk(tujuan):
        for d in dirs:
            os.chmod(os.path.join(akar, d), 0o755)
    os.chmod(tujuan, 0o755)
if not os.path.isfile(os.path.join(tujuan, "bin", "seneschal.js")):
    tolak("dist/bin/seneschal.js tidak ada")
PY
}

# Verifikasi ulang staging kode SEBELUM dipasang (W1 review #114): hanya berkas biasa dan direktori, tanpa
# setuid/setgid/tulis grup/lain, semua milik <uid> (root). Mencetak jalur pertama yang melanggar; kode 1.
periksa_staging() { # <dir> <uid>
  x=$(find "$1" ! -type f ! -type d -print -quit) && [ -z "$x" ] || { echo "bukan berkas/direktori: ${x:-find gagal}"; return 1; }
  x=$(find "$1" -perm /6022 -print -quit) && [ -z "$x" ] || { echo "setuid/setgid/tulis g/o: ${x:-find gagal}"; return 1; }
  x=$(find "$1" ! -uid "$2" -print -quit) && [ -z "$x" ] || { echo "bukan milik uid $2: ${x:-find gagal}"; return 1; }
  return 0
}

# Bukti fungsional izin credential (dipanggil m4 selagi unit matriks memuat credential dummy): uid lain
# (nobody, tanpa grup tambahan) WAJIB ditolak "Permission denied" saat list direktori dan baca tiap berkas;
# kontrol positif: user unit (seneschal, grupnya) bisa membaca. Direktori harus ada (bukan lulus palsu).
kred_fungsional() { # <dir credential unit>
  k=$1
  [ -d "$k" ] || { echo "not ok - credential fungsional: $k tidak ada"; return; }
  echo "# credential dir: $(stat -c '%U:%G %a' "$k")"
  ! command -v getfacl >/dev/null || getfacl -cp "$k" 2>/dev/null | sed 's/^/# acl-dir: /'
  nb="setpriv --reuid=$(id -u nobody) --regid=$(id -g nobody) --clear-groups --"
  # S4 review #117: penolakan harus MENYEBUT jalur yang diuji ("setpriv: failed to execute ls: Permission
  # denied" bukan bukti izin credential).
  o=$($nb ls "$k" 2>&1) && echo "not ok - credential: nobody bisa list $k" || case $o in
    *"$k"*"Permission denied"*) echo "ok - credential: nobody tak bisa list $k (Permission denied)" ;;
    *) echo "not ok - credential: list nobody gagal bukan karena izin: $o" ;;
    esac
  for n in github-token cairn-agent-token cairn-system-token; do
    o=$($nb cat "$k/$n" 2>&1) && echo "not ok - credential: nobody bisa membaca $n" || case $o in
      *"$k/$n"*"Permission denied"*) echo "ok - credential: nobody tak bisa membaca $n (Permission denied)" ;;
      *) echo "not ok - credential: baca nobody $n gagal bukan karena izin: $o" ;;
      esac
  done
  if [ "$(setpriv --reuid=seneschal --regid=seneschal --init-groups -- cat "$k/github-token" 2>/dev/null)" = matriks-dummy-github-token ]; then
    echo "ok - credential: kontrol, user unit seneschal bisa membaca"
  else
    echo "not ok - credential: kontrol, user unit seneschal TAK bisa membaca"
  fi
}

# Pengirim UDP untuk bukti IPAddressDeny (SALINAN PERSIS KIRIM_UDP di deploy/matriks/matriks-daemon.sh; tes
# memeriksa kesamaannya). Kode keluar: 3 EPERM, 4 tanpa rute, 1 galat lain, 0 terkirim.
KIRIM_UDP='import errno, socket, sys
ip = sys.argv[1]
s = socket.socket(socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_DGRAM)
try:
    s.sendto(b"x", (ip, 53 if ip == "127.0.0.53" else 9))
except PermissionError:
    sys.exit(3)
except OSError as e:
    sys.exit(4 if e.errno in (errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EADDRNOTAVAIL) else 1)
sys.exit(0)'

# Kontrol dari LUAR cgroup unit daemon: driver root mengirim sebagai seneschal (uid sama, tanpa eBPF unit).
kirim_luar() { # <ip>
  setpriv --reuid=seneschal --regid=seneschal --init-groups -- python3 -I -c "$KIRIM_UDP" "$1"
}

# Keputusan IPAddressDeny unit daemon per IP (W1 review #117, pola matriks-host): (a) daftar IPAddressDeny unit
# (`systemctl show`) MENCAKUP ip (python ipaddress: systemd merampingkan/mengekspansi kata kunci), (b) dari
# DALAM unit `sendto` UDP EPERM (`# udp-dalam <ip> <rc>` di log matriks), (c) kontrol dari LUAR cgroup sebagai
# seneschal. (a)+(b) wajib. (c) bukan EPERM → "ditolak eBPF" terbukti. (c) juga EPERM (netfilter host, mis.
# rantai firewall penyedia cloud untuk 169.254.0.0/16) → eBPF TAK bisa dibuktikan terpisah; lulus berdasar (a)+(b):
# daemon memang tak menjangkau ip sekarang, dan filter unit yang terkonfigurasi tetap menutupnya bila aturan
# host berubah — dicatat eksplisit, tak pernah dilaporkan "ditolak eBPF". IPv4 wajib; ULA fd00::1 hanya bila
# ada rute IPv6 (rc 4 di dalam = tanpa rute → dicatat, tak diuji).
ip_bukti() { # <log matriks> <IPAddressDeny unit>
  ebpf=0
  for ip in 169.254.169.254 10.0.0.1 172.16.0.1 192.168.1.1 100.64.0.1 fd00::1; do
    dalam=$(awk -v ip="$ip" '$1 == "#" && $2 == "udp-dalam" && $3 == ip { r = $4 } END { print r }' "$1")
    if python3 -I -c 'import ipaddress, sys
n = [ipaddress.ip_network(x, strict=False) for x in sys.argv[1].split()]
sys.exit(0 if any(ipaddress.ip_address(sys.argv[2]) in m for m in n) else 1)' "$2" "$ip" 2>/dev/null; then
      cfg=ya
    else
      cfg=tidak
    fi
    case $ip:$dalam in
    *:) echo "not ok - IPAddressDeny $ip: hasil dari dalam unit tak ada"; continue ;;
    *:*:4) echo "# IPAddressDeny $ip: tanpa rute IPv6 (ENETUNREACH sebelum filter), tak diuji"; continue ;;
    esac
    [ "$cfg" = ya ] || { echo "not ok - IPAddressDeny $ip: tak tercakup IPAddressDeny unit ($2)"; continue; }
    [ "$dalam" = 3 ] || { echo "not ok - IPAddressDeny $ip: UDP dari dalam unit tidak EPERM (rc $dalam)"; continue; }
    luar=0
    kirim_luar "$ip" >/dev/null 2>&1 || luar=$?
    # Hanya rc 0 (terkirim) di luar unit yang membuktikan eBPF; rc selain 0/3 (mis. 1 galat, 4 tanpa rute) bukan bukti.
    case $luar in
    0)
      ebpf=$((ebpf + 1))
      echo "ok - IPAddressDeny $ip: ditolak eBPF (EPERM di unit, rc $luar di luar cgroup unit)"
      ;;
    3)
      echo "# IPAddressDeny $ip: juga EPERM di LUAR unit (netfilter host): tak bisa dibuktikan lewat eBPF, hanya konfigurasi"
      echo "ok - IPAddressDeny $ip: tercakup konfigurasi IPAddressDeny + EPERM di unit (eBPF tak terbukti terpisah)"
      ;;
    *) echo "not ok - IPAddressDeny $ip: kontrol di luar unit gagal (rc $luar)" ;;
    esac
  done
  # Gagal-tertutup: tanpa satu pun IP terbukti ditolak eBPF, filter eBPF unit tak terbukti sama sekali.
  [ "$ebpf" -gt 0 ] || echo "not ok - IPAddressDeny: tak satu pun IP terbukti ditolak eBPF"
}

# Helper pemeriksa peer J1 (deploy/lib/seneschal-peer.c; README "Pemeriksa peer produksi"). Flag pengerasan
# build produksi m3; TANPA -D kait tes (SENESCHAL_PEER_UJI_CGROUP hanya dipakai tes vitest). Tanpa -Werror
# (review #121): peringatan baru dari gcc/glibc yang diperbarui tak boleh memblok pemasangan ulang; vitest
# tetap mengompilasi dengan -Werror.
PEER_CFLAGS='-O2 -Wall -Wextra -D_FORTIFY_SOURCE=2 -fstack-protector-strong -fPIE -pie -Wl,-z,relro,-z,now'

# Kompilasi helper ke <keluaran> (belum ada). gcc tak ada/galat kompilasi → pesan + kode 1.
bangun_peer() { # <sumber.c> <keluaran>
  command -v gcc >/dev/null 2>&1 || { echo "gcc tidak ada (apt-get install gcc)"; return 1; }
  # shellcheck disable=SC2086 # PEER_CFLAGS sengaja dipecah per kata
  gcc $PEER_CFLAGS -o "$2" "$1" 2>&1 || { echo "kompilasi $1 gagal"; return 1; }
  [ -f "$2" ] && [ ! -L "$2" ] || { echo "hasil kompilasi $2 tak ada"; return 1; }
}

# Uji fungsional helper lewat socketpair nyata (dijalankan sebagai pemanggil): fd 3 = ujung socketpair →
# keluar 0, persis satu baris JSON {uid,pid,cgroup} = getuid()/getpid()/isi /proc/self/cgroup pemanggil
# (peer socketpair = pembuatnya); fd 3 = /dev/null (bukan socket) dan tanpa fd 3 → keluar 1 tanpa keluaran.
# Mencetak ringkasan (ok …) atau sebab gagal; kode 1 bila gagal. Batas waktu 5 dtk per jalan.
UJI_PEER_PY='import json, os, select, socket, sys, time
helper = sys.argv[1]
def jalan(dup):
    r, w = os.pipe()
    aksi = [(os.POSIX_SPAWN_DUP2, w, 1), (os.POSIX_SPAWN_OPEN, 0, "/dev/null", os.O_RDONLY, 0)]
    if dup is not None:
        aksi.append((os.POSIX_SPAWN_DUP2, dup, 3))
    pid = os.posix_spawn(helper, [helper], {}, file_actions=aksi)
    os.close(w)
    keluar, batas = b"", time.monotonic() + 5
    while len(keluar) <= 65536:
        sisa = batas - time.monotonic()
        if sisa <= 0 or not select.select([r], [], [], sisa)[0]:
            os.kill(pid, 9)
            os.waitpid(pid, 0)
            print("batas waktu helper")
            sys.exit(1)
        b = os.read(r, 65536)
        if not b:
            break
        keluar += b
    os.close(r)
    _, st = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(st), keluar
a, b = socket.socketpair()
kode, keluar = jalan(b.fileno())
if kode != 0 or not keluar.endswith(b"\n") or keluar.count(b"\n") != 1:
    print("socketpair: kode", kode, "keluaran", len(keluar), "byte")
    sys.exit(1)
try:
    o = json.loads(keluar)
except ValueError:
    print("socketpair: keluaran bukan JSON")
    sys.exit(1)
harap = {"uid": os.getuid(), "pid": os.getpid(), "cgroup": open("/proc/self/cgroup", encoding="utf-8").read()}
if o != harap:
    print("socketpair: keluaran beda dari harapan", sorted(o) if isinstance(o, dict) else type(o).__name__)
    sys.exit(1)
fd = os.open("/dev/null", os.O_RDONLY)
for nama, dup in (("fd 3 bukan socket", fd), ("tanpa fd 3", None)):
    kode, keluar = jalan(dup)
    if kode != 1 or keluar:
        print(nama + ": kode", kode, "keluaran", len(keluar), "byte (harus 1 tanpa keluaran)")
        sys.exit(1)
print("ok uid", harap["uid"], "pid", harap["pid"], "cgroup", harap["cgroup"].strip())'

# Probe API PWA (m6): sambung ke socket PWA, kirim op `status`, baca satu baris. Kode: 0 ok:true untuk id
# probe, 2 PEER_DITOLAK, 1 lainnya (galat/jawaban lain). Mencetak ringkasan tanpa isi status.
PWA_PROBE='import json, socket, sys
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.settimeout(10)
b = b""
try:
    s.connect(sys.argv[1])
    s.sendall(b"{\"v\":1,\"id\":\"m6-peer\",\"op\":\"status\"}\n")
    while b"\n" not in b and len(b) < 262144:
        k = s.recv(65536)
        if not k:
            break
        b += k
except OSError as e:
    print("galat sambung/baca:", type(e).__name__)
    sys.exit(1)
try:
    o = json.loads(b.split(b"\n")[0])
except ValueError:
    print("jawaban bukan JSON (", len(b), "byte)")
    sys.exit(1)
if isinstance(o, dict) and o.get("ok") is True and o.get("id") == "m6-peer":
    print("status ok")
    sys.exit(0)
g = o.get("galat") if isinstance(o, dict) else None
print("galat", g if isinstance(g, str) else "?")
sys.exit(2 if g == "PEER_DITOLAK" else 1)'
