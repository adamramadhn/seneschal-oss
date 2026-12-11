#!/bin/sh
# Matriks unit daemon M5b dari DALAM seneschal.service sebenarnya (tahap m4: drop-in sementara mengganti
# ExecStart dan LoadCredential dengan credential dummy di /etc/seneschal). Argumen: <id> <id2>.
# Keluaran "ok - …"/"not ok - …" ke stdout (journal unit); baris terakhir "selesai gagal=<n>".
set -u
ID=$1
ID2=$2
case "$ID $ID2" in *[!0-9a-f\ -]*) exit 2 ;; esac
# Hanya di dalam unit daemon (user seneschal, credential termuat): skrip menulis ke direktori status/spool.
if [ "$(id -un)" != seneschal ] || [ -z "${CREDENTIALS_DIRECTORY:-}" ]; then
  echo "matriks-daemon: hanya di dalam seneschal.service" >&2
  exit 2
fi
# shellcheck source=matriks-fungsi.sh source-path=SCRIPTDIR
. "$(dirname "$0")/matriks-fungsi.sh"
POLKIT='Access denied|Interactive authentication required|not authorized'
for b in python3 gh git curl systemctl findmnt; do
  cek "perintah ada: $b" command -v "$b"
done

# Identitas dan hardening.
cek "user seneschal, bukan root" test "$(id -u)" -ne 0
cek "NoNewPrivs" grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
cek "CapEff kosong" grep -Eq '^CapEff:[[:space:]]+0+$' /proc/self/status
cek "CapBnd kosong" grep -Eq '^CapBnd:[[:space:]]+0+$' /proc/self/status
cek "seccomp aktif" grep -Eq '^Seccomp:[[:space:]]+2$' /proc/self/status
cek "env tanpa variabel penagihan ANTHROPIC_/CLAUDE_CODE_" sh -c '! env | grep -Eq "^(ANTHROPIC_|CLAUDE_CODE_)"'
# ENV_TERLARANG titik masuk (#107): daemon keluar RAHASIA_DI_ENV bila ada.
cek "env tanpa GH_TOKEN/GITHUB_TOKEN/GH_ENTERPRISE_TOKEN/CAIRN_TOKEN" sh -c '! env | grep -Eq "^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|CAIRN_TOKEN)="'

# Credential (S13): termuat dari /etc/seneschal walau direktori itu InaccessiblePaths di unit.
for n in github-token cairn-agent-token cairn-system-token; do
  cek "credential $n termuat (dummy)" test "$(cat "$CREDENTIALS_DIRECTORY/$n" 2>/dev/null)" = "matriks-dummy-$n"
done
# Izin credential secara SEMANTIK (systemd v259 src/core/exec-credential.c): direktori root:root 0700 dan
# berkas root:root 0400, lalu ACL `user:<uid unit>:r-x` (direktori) / `r--` (berkas); mask ACL tampil di bit
# grup `stat`, jadi `mode & 077` salah (gagal di host 8 Des). Fallback tanpa ACL: chown uid:gid unit. Aturan
# yang diperiksa (diurai dari xattr system.posix_acl_access, tanpa getfacl): bit "other" kosong; pemilik root
# atau uid unit; entri ACL user bernama HANYA uid unit; tanpa grup bernama; group_obj tanpa izin; tanpa ACL,
# bit grup hanya boleh bila grup = gid unit. Bukti fungsional (uid lain ditolak) dikerjakan driver root (m4).
PY_ACL='import errno, os, struct, sys
uid, gid = int(sys.argv[1]), int(sys.argv[2])
USER, GROUP_OBJ, GROUP, OTHER = 2, 4, 8, 32
TAG_SAH = {1, USER, GROUP_OBJ, GROUP, 16, OTHER}  # USER_OBJ, USER, GROUP_OBJ, GROUP, MASK, OTHER
for p in sys.argv[3:]:
    st = os.stat(p, follow_symlinks=False)
    def gagal(m):
        print("acl:", p, m)
        sys.exit(1)
    if st.st_mode & 0o007:
        gagal("bit other ada")
    if st.st_uid not in (0, uid):
        gagal(f"pemilik uid {st.st_uid}")
    try:
        x = os.getxattr(p, "system.posix_acl_access", follow_symlinks=False)
    except OSError as e:
        if e.errno not in (errno.ENODATA, errno.ENOTSUP, errno.EOPNOTSUPP):
            raise
        x = None
    if x is None:
        if (st.st_mode >> 3) & 7 and st.st_gid != gid:
            gagal(f"tanpa ACL, grup {st.st_gid} punya izin")
        print(f"# acl {p}: (tanpa ACL) {st.st_uid}:{st.st_gid} {oct(st.st_mode & 0o777)}")
        continue
    if len(x) < 4 or (len(x) - 4) % 8 or struct.unpack_from("<I", x, 0)[0] != 2:
        gagal("ACL berbentuk tak dikenal")
    entri = [struct.unpack_from("<HHI", x, o) for o in range(4, len(x), 8)]
    for tag, perm, ident in entri:
        if tag not in TAG_SAH:
            gagal(f"tag ACL tak dikenal {tag}")
        if tag == USER and ident != uid:
            gagal(f"entri user bernama {ident}")
        if tag == GROUP:
            gagal(f"entri grup bernama {ident}")
        if tag in (GROUP_OBJ, OTHER) and perm:
            gagal(f"entri tag {tag} berizin {perm}")
    rinci = [f"{t}:{i}:{q}" if t in (USER, GROUP) else f"{t}:-:{q}" for t, q, i in entri]
    print(f"# acl {p}: " + ",".join(rinci))'
cek "credential: izin semantik (ACL hanya uid unit, tanpa grup/other)" python3 -I -c "$PY_ACL" "$(id -u)" "$(id -g)" \
  "$CREDENTIALS_DIRECTORY" "$CREDENTIALS_DIRECTORY/github-token" "$CREDENTIALS_DIRECTORY/cairn-agent-token" \
  "$CREDENTIALS_DIRECTORY/cairn-system-token"
python3 -I -c "$PY_ACL" "$(id -u)" "$(id -g)" "$CREDENTIALS_DIRECTORY" "$CREDENTIALS_DIRECTORY/github-token" 2>&1 |
  grep '^# acl' || true
# Jabat tangan dengan driver root (m4): selagi credential termuat, root membuktikan uid lain (nobody) TAK bisa
# membaca/list direktori dan berkas, dan user unit bisa. Hasilnya ditulis driver ke log matriksnya sendiri.
: >"/var/lib/seneschal/.matriks-kred-$ID.siap"
# Balasan driver di direktori MILIK ROOT (/run/seneschal-matriks-kred-<id>, root 0755, hanya terbaca unit): root
# tak pernah menulis ke direktori yang bisa ditulis seneschal (S1 review #117: symlink tanaman).
i=0
while [ ! -e "/run/seneschal-matriks-kred-$ID/selesai" ] && [ "$i" -lt 600 ]; do
  sleep 0.1
  i=$((i + 1))
done
cek "credential: uji fungsional driver root selesai" test -e "/run/seneschal-matriks-kred-$ID/selesai"
rm -f "/var/lib/seneschal/.matriks-kred-$ID.siap"
# Bentuk yang diterima bacaKredensial (#107): direktori di bawah /run/credentials/, berkas milik root atau uid
# daemon tanpa akses "lain". Bentuk nyata dicatat ke log (review #107: "catat bentuk nyata di VPS").
cek "CREDENTIALS_DIRECTORY di bawah /run/credentials/" sh -c 'case $1 in /run/credentials/?*) ;; *) exit 1 ;; esac' sh "$CREDENTIALS_DIRECTORY"
for n in github-token cairn-agent-token cairn-system-token; do
  echo "# credential $n: $(stat -c '%U:%G %a' "$CREDENTIALS_DIRECTORY/$n" 2>/dev/null)"
  cek "credential $n milik root/seneschal tanpa akses lain" sh -c 'm=$(stat -c "%U %a" "$1") &&
    case ${m% *} in root | seneschal) ;; *) exit 1 ;; esac && test $((0${m#* } & 07)) -eq 0' sh "$CREDENTIALS_DIRECTORY/$n"
done
for p in /etc/seneschal /etc/seneschal-sesi /etc/cairn /var/lib/seneschal-spool; do
  cek "tak terbaca: $p" tak_terbaca "$p"
done
cek "ProtectHome: /root tak terbaca" tak_terbaca /root

# Berkas: tulis hanya status, spool sesi, karantina; akar tak bisa ditulis tetapi keluar/ terbaca (review #101).
for d in /var/lib/seneschal /var/spool/seneschal/sesi /var/spool/seneschal/karantina; do
  cek "tulis $d" sh -c 'f="$1/.matriks-$2" && : >"$f" && rm -f "$f"' sh "$d" "$ID"
  cek "mount rw: $d" sh -c 'case $(findmnt -no OPTIONS -T "$1") in rw,* | rw) ;; *) exit 1 ;; esac' sh "$d"
done
cek "baca akar/p1/<id>/keluar (bundle hasil)" test "$(cat "/var/spool/seneschal/akar/p1/$ID/keluar/hasil" 2>/dev/null)" = "matriks-keluar-$ID"
# Read-only dibuktikan di tingkat MOUNT (ProtectSystem=strict), bukan hanya izin berkas: opsi mount yang
# memuat path wajib diawali "ro".
for p in "/var/spool/seneschal/akar/p1/$ID/keluar" /usr/local/lib/seneschal /etc /var/log/seneschal; do
  cek "mount read-only: $p" sh -c 'case $(findmnt -no OPTIONS -T "$1") in ro,* | ro) ;; *) exit 1 ;; esac' sh "$p"
done
tolak "akar tak bisa ditulis (izin dan mount)" "$RO" touch "/var/spool/seneschal/akar/p1/$ID/keluar/tulis"
cek "log sesi terbaca lewat grup" test -r /var/log/seneschal/sesi
cek "U2: /proc/pressure terbaca (tanpa ProcSubset=pid)" test -r /proc/pressure/memory
cek "L5: /proc proses lain terlihat (tanpa ProtectProc=invisible)" sh -c 'test "$(ls /proc | grep -c "^[0-9][0-9]*$")" -gt 20 && test -r /proc/1/cgroup'
cek "jeda: jeda.json tak ada atau terjeda (§6.2; tanpa mengikuti symlink)" python3 -I -c 'import json, os, stat, sys
try:
    fd = os.open("/var/lib/seneschal/jeda.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
except FileNotFoundError:
    sys.exit(0)
with os.fdopen(fd, "rb") as f:
    if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
        sys.exit(1)
    o = json.loads(f.read(65536))
sys.exit(0 if isinstance(o, dict) and o.get("terjeda") is True else 1)'

# Jaringan: AF_UNIX/INET/INET6 saja; Cairn loopback; GitHub (DNS+TCP+TLS) tanpa AF_NETLINK; metadata/privat ditolak.
tolak "AF_NETLINK ditolak (RestrictAddressFamilies)" "EAFNOSUPPORT|Address family not supported|errno 97" \
  python3 -I -c 'import socket; socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0)'
cek "Cairn /health 200 (loopback)" sh -c 'test "$(curl -s --noproxy "*" -o /dev/null -w "%{http_code}" --max-time 10 http://127.0.0.1:7420/health)" = 200'
cek "Cairn dengan token dummy → 401" sh -c 'test "$(curl -s --noproxy "*" -o /dev/null -w "%{http_code}" --max-time 10 \
  -H "authorization: Bearer $(cat "$CREDENTIALS_DIRECTORY/cairn-agent-token")" http://127.0.0.1:7420/ledger/projects)" = 401'
tolak "gh api dengan token dummy sampai GitHub (401, bukan galat jaringan)" "HTTP 401|Bad credentials" \
  sh -c 'd=$(mktemp -d) && GH_TOKEN=$(cat "$CREDENTIALS_DIRECTORY/github-token") GH_CONFIG_DIR=$d GH_PROMPT_DISABLED=1 \
    gh api /zen; r=$?; rm -rf "$d"; exit $r'
cek "git ls-remote HTTPS publik (tanpa kredensial)" env GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 \
  GIT_CONFIG_GLOBAL=/dev/null git ls-remote https://github.com/git/git HEAD
# IPAddressDeny (eBPF cgroup egress): paket yang di-drop membuat sendto() UDP gagal EPERM SEGERA, sedangkan
# connect() TCP hanya kehilangan SYN lalu timeout (dan 10.0.0.1/192.168.1.1 timeout juga TANPA filter) — jadi
# uji memakai UDP sendto (pola matriks-host/-sesi). Kontrol positif: tujuan yang diizinkan (stub DNS 127.0.0.53)
# TIDAK EPERM, agar cek tak lulus palsu bila semua egress ditolak. KIRIM_UDP = salinan persis di
# deploy/m5b/fungsi.sh (driver memakainya untuk kontrol dari luar cgroup unit).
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
# EPERM di DALAM unit perlu tetapi tak cukup (W1 review #117): netfilter OUTPUT DROP/REJECT juga memberi
# EPERM (penyedia cloud: rantai firewall menolak 169.254.0.0/16 untuk semua uid). Hasil per IP dicatat sebagai
# data (`# udp-dalam <ip> <rc>`); driver root (m4, ip_bukti) memutuskan dengan cakupan konfigurasi
# IPAddressDeny unit + kontrol dari LUAR cgroup unit sebagai seneschal.
for ip in 169.254.169.254 10.0.0.1 172.16.0.1 192.168.1.1 100.64.0.1 fd00::1; do
  rc=0
  python3 -I -c "$KIRIM_UDP" "$ip" || rc=$?
  echo "# udp-dalam $ip $rc"
done
cek "kontrol: UDP ke stub DNS 127.0.0.53 diizinkan (bukan EPERM)" python3 -I -c "$KIRIM_UDP" 127.0.0.53

# Polkit R1 di bawah NoNewPrivileges: start/stop unit sesi diizinkan (pra gagal karena pohon <id2> tak ada:
# "Job … failed", bukan penolakan polkit); unit lain ditolak polkit.
U=seneschal-sesi-p1@$ID2.service
tolak "polkit: start $U diizinkan (pra gagal tanpa pohon, bukan Access denied)" "Job for seneschal-sesi-p1@" \
  systemctl --no-ask-password start "$U"
cek "polkit: stop $U diizinkan" systemctl --no-ask-password stop "$U"
tolak "polkit: restart seneschal-egress ditolak" "$POLKIT" systemctl --no-ask-password restart seneschal-egress.service
tolak "polkit: start seneschal-kotak-p1@<id2> ditolak" "$POLKIT" \
  systemctl --no-ask-password start "seneschal-kotak-p1@$ID2.service"

echo "selesai gagal=$gagal"
exit "$gagal"
