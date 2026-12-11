#!/bin/sh
# Matriks uji §4.2 sisi host (MS1a; dijalankan ROOT di MS2 lewat Hermes, setelah pemasangan dan
# SEBELUM produksi: skrip menurunkan kuota slot sementara ke 64m). Bagian:
# 1) polkit R1 sebagai user seneschal (penolakan dicocokkan dengan pesan, bukan sekadar kode keluar),
# 2) izin socket jembatan per slot (J4), 3) dua giliran matriks-sesi.sh di unit nyata (drop-in instance
# sementara mengganti ExecStart), 4) satu giliran wrapper ASLI dengan claude palsu di-bind ke path biner
# ter-pin, 5) akhir sesi menghapus pohon.
# Pemakaian: IP_PUBLIK=<ip publik host> [API_NYATA=1] sh deploy/matriks/matriks-host.sh [<slot, bawaan p1>]
# API_NYATA=1: satu permintaan API nyata (haiku, max_tokens 1) lewat proxy, memakai kuota langganan.
# DEPS_NYATA=1 (slot p1/p2): masuk/deps.json dari manifest checkout ini → pra membangun cache deps offline
# NYATA (unit DynamicUser, unduhan registry npm publik, ≤ 150 dtk) lalu kotak mendapat bind read-only.
# Kuota slot dipulihkan ke nilai yang TERPASANG sebelum skrip (dibaca dari xfs_quota report).
set -u
SLOT=${1:-p1}
case $SLOT in
p1 | p2) PROJ=$([ "$SLOT" = p1 ] && echo 1001 || echo 1002) JENIS=pekerja ;;
rev) PROJ=1003 JENIS=reviewer ;;
plan) PROJ=1004 JENIS=perencana ;;
*) exit 2 ;;
esac
[ "$(id -u)" -eq 0 ] || { echo "harus root" >&2; exit 2; }
KUOTA_KB=$(xfs_quota -x -c 'report -p -N -b' /var/spool/seneschal 2>/dev/null |
  awk -v p="#$PROJ" '$1 == p { print $4 }')
case $KUOTA_KB in '' | 0 | *[!0-9]*)
  echo "kuota terpasang project $PROJ tak terbaca/0: jalankan siapkan-spool.sh dulu" >&2
  exit 2
  ;;
esac
# >>> cek-unit-aktif (dites deploy-ms2 dengan systemctl tiruan)
# Gagal-tertutup: systemctl gagal ≠ "tak ada unit" (unit failed juga ikut terdaftar dan menolak).
aktif=$(systemctl list-units --plain --no-legend 'seneschal-sesi-*@*.service' 'seneschal-kotak-*@*.service') ||
  { echo "GAGAL: systemctl list-units" >&2; exit 2; }
if [ -n "$aktif" ]; then
  printf 'ada unit sesi/kotak termuat (aktif atau failed): matriks hanya sebelum produksi\n%s\n' "$aktif" >&2
  exit 2
fi
# <<< cek-unit-aktif
ID=$(cat /proc/sys/kernel/random/uuid)
UNIT="seneschal-sesi-$SLOT@$ID.service"
# Drop-in matriks untuk unit KOTAK (sandbox); unit luar (pra → kotak → pasca) tak diubah.
DROPIN="/etc/systemd/system/seneschal-kotak-$SLOT@$ID.service.d"
SPOOL="/var/spool/seneschal/sesi/$ID"
# Sumber bind kotak (siap/kerja/keluar/config), dibuat pra slot ini; milik root (MS1b-5 r2).
AKAR="/var/spool/seneschal/akar/$SLOT/$ID"
LOG="/var/log/seneschal/sesi/$ID"
POLKIT='Access denied|Interactive authentication required|not authorized'
. "$(dirname "$0")/matriks-fungsi.sh"
sen() { runuser -u seneschal -- "$@"; }
# Tunggu sampai unit luar benar-benar inactive/failed. `is-active` sudah bukan 0 selama "deactivating", saat
# ExecStopPost (stop kotak → pasca: status, rename, rm) masih berjalan: cek sesudahnya berlomba dengan pasca
# (MS2 p4: pohon/akar/.hapus terlihat setengah jalan). Daemon sudah menghitung deactivating sebagai hidup.
tunggu_berhenti() {
  i=0
  while :; do
    case $(systemctl show -P ActiveState "$UNIT" 2>/dev/null) in inactive | failed) return 0 ;; esac
    [ "$i" -lt 900 ] || return 1
    sleep 0.2
    i=$((i + 1))
  done
}
# Galat helper (JSON {"helper","errno","detail"}) dicetak saat start gagal, agar laporan tak buta (MS2 p3).
galat_helper() {
  tail -n 5 "/var/log/seneschal/sesi/$1.stderr.log" 2>/dev/null | sed 's/^/# helper: /'
}
giliran() {
  if sen systemctl --no-ask-password start "$UNIT" >/dev/null 2>&1; then
    echo "ok - seneschal: start unit sesi ($1)"
  else
    buruk "seneschal: start unit sesi ($1)"
    galat_helper "$ID"
  fi
  cek "$1 selesai" tunggu_berhenti
}
pasang_dropin() {
  install -d -m 0755 "$DROPIN"
  rm -f "$DROPIN"/*.conf
  printf '%s\n' "$@" >"$DROPIN/99-matriks.conf"
  systemctl daemon-reload
}
bereskan() {
  systemctl stop "$UNIT" 2>/dev/null
  for i in ${ID2:-} ${ID3S:-} ${ID5:-} ${ID9S:-}; do
    for s in p1 p2 rev plan; do systemctl stop "seneschal-sesi-$s@$i.service" 2>/dev/null; done
    rm -rf "/var/spool/seneschal/sesi/$i" /var/spool/seneschal/akar/*/"$i" /var/spool/seneschal/akar/*/".klon-$i-"*
    rm -f "/var/log/seneschal/sesi/$i".*
  done
  [ -n "${ID5:-}" ] && rm -rf "/etc/systemd/system/seneschal-kotak-$SLOT@$ID5.service.d"
  for i in ${ID9S:-}; do
    rm -rf "/etc/systemd/system/seneschal-kotak-rev@$i.service.d" "/etc/systemd/system/seneschal-sesi-rev@$i.service.d"
  done
  [ -n "${REPO9:-}" ] && rm -rf "$REPO9"
  [ -n "${UJI_API_HDR:-}" ] && rm -f "$UJI_API_HDR"
  [ -n "${UJI:-}" ] && rm -rf "$UJI-berkas" "$UJI-dir" "$UJI-8" "$UJI-8-dir"
  rm -rf "$AKAR"
  rm -rf "$DROPIN"
  systemctl daemon-reload
  rm -f /dev/shm/seneschal-matriks-penanda
  rm -rf "/run/seneschal-matriks-$ID"
  [ -n "${IPC:-}" ] && ipcrm -m "$IPC" 2>/dev/null
  xfs_quota -x -c "limit -p bhard=${KUOTA_KB}k $PROJ" /var/spool/seneschal
}
trap bereskan EXIT
trap 'exit 130' INT TERM

# 1) polkit (R1): hanya start/stop unit sesi
S="sen systemctl --no-ask-password"
tolak "seneschal: set-property" "$POLKIT" $S set-property "$UNIT" MemoryMax=1T
tolak "seneschal: restart" "$POLKIT" $S restart "$UNIT"
# kill/reset-failed butuh unit termuat (selain itu "Unit not loaded", bukan polkit): dicek di bagian 8 saat
# unit luar ID5 aktif.
tolak "seneschal: enable" "$POLKIT" $S enable "$UNIT"
tolak "seneschal: link" "$POLKIT" $S link "/etc/systemd/system/seneschal-sesi-$SLOT@.service"
tolak "seneschal: daemon-reload" "$POLKIT" $S daemon-reload
tolak "seneschal: start unit lain" "$POLKIT" $S start systemd-tmpfiles-clean.service
# Unit yang ADA tetapi tak cocok aturan R1: penolakan harus dari polkit, bukan karena unit tak ada.
tolak "seneschal: start unit seneschal lain (mount spool)" "$POLKIT" $S start var-spool-seneschal.mount
tolak "seneschal: stop seneschal.slice" "$POLKIT" $S stop seneschal.slice
tolak "seneschal: systemd-run unit sesi -p User=root (L4)" "$POLKIT|already loaded or has a fragment" \
  sen systemd-run --no-ask-password \
  --unit="seneschal-sesi-$SLOT@$(cat /proc/sys/kernel/random/uuid).service" -p User=root /bin/true
# Unit kotak (sandbox) hanya di-start unit luar sesudah pra: start langsung = melewati pra (W1 MS1b-5).
tolak "seneschal: start unit kotak langsung" "$POLKIT" \
  $S start "seneschal-kotak-$SLOT@$(cat /proc/sys/kernel/random/uuid).service"
tolak "seneschal: systemd-run transient -p User=root" "$POLKIT" \
  sen systemd-run --no-ask-password -p User=root /bin/true
tolak "seneschal: baca kredensial OAuth" "Permission denied" sen cat /etc/seneschal-sesi/claude-oauth
for s in p1 p2 rev plan; do
  tolak "seneschal: connect socket egress $s" "Permission denied" \
    sen python3 -c 'import socket,sys; socket.socket(socket.AF_UNIX).connect(sys.argv[1])' \
    "/run/seneschal/egress/$s/api.sock"
done

# 1b) proxy egress: resolve api.anthropic.com dari DALAM unit (IPAddressDeny vs stub 127.0.0.53). Uji
# vitest memakai hulu tiruan lewat socketPath sehingga tidak pernah menyentuh DNS; cek ini menutup celah itu.
cek "egress: restart" systemctl restart seneschal-egress.service
cek "egress: aktif" systemctl is-active --quiet seneschal-egress.service
# Type=exec: restart kembali sebelum node selesai lookup → tunggu ≤ 10 dtk baris dari InvocationID ini.
cek "egress: DNS hulu ok dari dalam unit" sh -c 'm=$(systemctl show -P InvocationID seneschal-egress.service)
  [ -n "$m" ] || exit 1
  i=0; while [ $i -lt 20 ]; do
    journalctl _SYSTEMD_INVOCATION_ID="$m" -o cat | grep -q "\"dns_hulu\":\"ok\"" && exit 0
    i=$((i + 1)); sleep 0.5; done; exit 1'
# IPAddressDeny lapis kedua egress: IP publik host (NAT; tidak ada di antarmuka, wajib IP_PUBLIK=…) dan
# setiap IP global host ada di daftar tolak unit (drop-in MS2 20-ip-host.conf).
cek "IP_PUBLIK diberikan (alamat publik host, untuk uji hairpin dan IPAddressDeny)" test -n "${IP_PUBLIK:-}"
# Fail-closed bila IP_PUBLIK basi (IP publik berubah sejak drop-in ditulis): dua sumber, sama seperti README.
IP_A=$(curl -4 -fsS --max-time 10 https://ifconfig.me 2>/dev/null)
IP_B=$(curl -4 -fsS --max-time 10 https://api.ipify.org 2>/dev/null)
cek "IP_PUBLIK sama dengan IP keluar host terdeteksi dua sumber (${IP_A:-?}/${IP_B:-?})" \
  test "${IP_PUBLIK:-}" = "${IP_A:-tak-terdeteksi}" -a "${IP_PUBLIK:-}" = "${IP_B:-tak-terdeteksi}"
# systemd merampingkan alamat yang tercakup subnet lain di daftar (10.0.0.5/32 → 10.0.0.0/8), jadi cek
# CAKUPAN, bukan awalan teks.
cek "egress: IPAddressDeny mencakup IP publik + IP global host" python3 -c 'import ipaddress, sys
n = [ipaddress.ip_network(x, strict=False) for x in sys.argv[1].split()]
a = [ipaddress.ip_address(x) for x in sys.argv[2:]]
sys.exit(0 if a and all(any(i in m for m in n) for i in a) else 1)' \
  "$(systemctl show -P IPAddressDeny seneschal-egress.service)" "${IP_PUBLIK:-0.0.0.0}" \
  $(ip -o addr show scope global | awk '{print $4}' | cut -d/ -f1)
# Bukti efektif (bukan hanya konfigurasi): proses yang dipindah ke cgroup unit egress mengirim UDP ke tiap
# IP host. IPAddressDeny = filter eBPF cgroup-skb egress; sendto UDP mendapat EPERM SINKRON (TCP tidak:
# SYN yang dibuang ditelan tcp_connect lalu dikirim ulang → timeout). Kontrol dari luar cgroup: berhasil.
# Pengecualian disengaja: proses root ditulis ke cgroup.procs unit (bukan scope/Delegate), umur ≤ 3 dtk.
CG_REL=$(systemctl show -P ControlGroup seneschal-egress.service)
CG_EGRESS=/sys/fs/cgroup$CG_REL
KIRIM='import socket, sys
ip = sys.argv[1]
s = socket.socket(socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_DGRAM)
s.settimeout(3)
try:
    s.sendto(b"x", (ip, 9))
except PermissionError:
    sys.exit(3)
except OSError:
    sys.exit(1)'
case $CG_REL in
/system.slice/seneschal-egress.service) ;;
*) CG_EGRESS= ;;
esac
if [ -z "$CG_EGRESS" ] || [ ! -f "$CG_EGRESS/cgroup.procs" ]; then
  buruk "egress: ControlGroup unit egress '${CG_REL:-kosong}' bukan /system.slice/seneschal-egress.service atau tak ada (unit tak aktif?); bukti eBPF tak dijalankan"
else
  for ip in ${IP_PUBLIK:-} $(ip -o addr show scope global | awk '{print $4}' | cut -d/ -f1); do
    cek "egress: UDP ke $ip dari cgroup unit egress ditolak eBPF (EPERM)" sh -c '
      echo $$ >"$1/cgroup.procs" && python3 -c "$2" "$3"; test $? -eq 3' sh "$CG_EGRESS" "$KIRIM" "$ip"
    cek "kontrol: UDP ke $ip dari luar cgroup egress terkirim" python3 -c "$KIRIM" "$ip"
  done
fi
# Penagihan (riset ToS M5b): env manajer systemd (DefaultEnvironment/set-environment) tanpa variabel yang
# memindahkan autentikasi claude ke API berbayar; unit juga UnsetEnvironment (lapis kedua).
cek "manajer systemd tanpa env ANTHROPIC_/CLAUDE_CODE_" sh -c '! systemctl show-environment | grep -Eq "^(ANTHROPIC_|CLAUDE_CODE_)"'
if [ "${API_NYATA:-0}" = 1 ]; then
  # Opsional (memakai kuota langganan, 1 token): jalur lengkap DNS + TLS + token lewat proxy. Klien sengaja
  # mengirim x-api-key palsu: 200 membuktikan proxy membuangnya dan satu-satunya kredensial ke hulu adalah
  # token OAuth setup-token (sk-ant-oat01, tahap 5) → tagihan langganan, bukan API. Header rate limit
  # "unified" (khas langganan) dicatat sebagai bukti tambahan.
  UJI_API_HDR=$(mktemp /var/tmp/seneschal-matriks-hdr.XXXXXX)
  chown "seneschal-agent-$SLOT" "$UJI_API_HDR"
  cek "egress: permintaan API nyata (haiku, max_tokens 1, x-api-key palsu dibuang) → 200" runuser -u "seneschal-agent-$SLOT" -- \
    python3 - "/run/seneschal/egress/$SLOT/api.sock" "$UJI_API_HDR" <<'PY'
import json, socket, sys
b = json.dumps({"model": "claude-haiku-5-5", "max_tokens": 1,
                "system": "You are Claude Code, Anthropic's official CLI for Claude.",
                "messages": [{"role": "user", "content": "hai"}]}).encode()
s = socket.socket(socket.AF_UNIX); s.settimeout(60); s.connect(sys.argv[1])
s.sendall((f"POST /v1/messages?beta=true HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n"
           f"anthropic-version: 2023-06-01\r\nanthropic-beta: claude-code-20250219,oauth-2025-04-20\r\n"
           f"x-api-key: sk-ant-api03-matriks-palsu\r\n"
           f"Content-Length: {len(b)}\r\nConnection: close\r\n\r\n").encode() + b)
d = b""
while b"\r\n\r\n" not in d and len(d) < 65536:
    c = s.recv(4096)
    if not c:
        break
    d += c
kepala = d.split(b"\r\n\r\n")[0].decode("latin-1").split("\r\n")
with open(sys.argv[2], "w") as f:
    for h in kepala[1:]:
        if h.lower().startswith("anthropic-ratelimit-unified-"):
            f.write(h.split(":")[0].lower() + "\n")
sys.exit(0 if kepala[0].split(" ")[1] == "200" else 1)
PY
  if [ -s "$UJI_API_HDR" ]; then
    echo "ok - egress: respons berheader rate limit langganan ($(tr '\n' ' ' <"$UJI_API_HDR"))"
  else
    echo "# PERHATIAN: tanpa header anthropic-ratelimit-unified-* — laporkan ke pemilik (bukti langganan tambahan tak tampak)"
  fi
fi
cek "egress: empat socket slot 0660" sh -c 'for s in p1 p2 rev plan; do
  test "$(stat -c "%a %U %G" /run/seneschal/egress/$s/api.sock)" = "660 seneschal-egress seneschal-agent-$s" || exit 1; done'

# 1c) shim jembatan (S7): bila sudah dipasang (M5b), harus mandiri dan seluruh jalurnya milik root tanpa
# tulis grup/lain; impor hanya modul bawaan node:. Sebelum M5b shim belum ada → dilewati (dicatat).
SHIM=/usr/local/lib/seneschal/bin/seneschal-mcp-shim
if [ -e "$SHIM" ]; then
  cek "shim: berkas dan direktori induk milik root, tanpa tulis g/o" sh -c 'p=$1
    while [ "$p" != / ]; do
      [ ! -L "$p" ] && [ "$(stat -c %u "$p")" = 0 ] && [ $(($(stat -c 0%a "$p") & 022)) -eq 0 ] || exit 1
      p=$(dirname "$p"); done' sh "$SHIM"
  cek "shim: hanya mengimpor modul node:" sh -c '! grep -Eo "(from|import|require)[ (]*[\"'"'"'][^\"'"'"']+" "$1" |
    grep -Ev "[\"'"'"']node:"' sh "$SHIM"
  # Berkas tunggal CommonJS ber-shebang /usr/bin/node: tanpa argumen → PAKAI (kode 2), tanpa jaringan.
  # env -i: kode 2 harus datang dari argumen kosong, bukan karena SENESCHAL_JEMBATAN_* bocor dari env root.
  cek "shim: bisa dijalankan uid slot (env kosong, tanpa argumen → kode 2)" sh -c 'runuser -u seneschal-agent-p1 -- \
    env -i PATH=/usr/bin:/bin "$1" >/dev/null 2>&1; [ $? -eq 2 ]' sh "$SHIM"
elif [ "${WAJIB_SHIM:-0}" = 1 ]; then
  buruk "shim jembatan wajib (WAJIB_SHIM=1, M5b) tetapi $SHIM tidak ada"
else
  echo "ok - shim jembatan belum dipasang: cek S7 dilewati (wajib saat M5b: WAJIB_SHIM=1)"
fi

# 2) socket jembatan per slot (J4)
for s in p1 p2 rev plan; do
  if [ "$s" = "$SLOT" ]; then
    cek "agent-$s masuk direktori socket $SLOT" runuser -u "seneschal-agent-$s" -- ls "/run/seneschal/jembatan/$SLOT"
  else
    tolak "agent-$s masuk direktori socket $SLOT" "Permission denied" \
      runuser -u "seneschal-agent-$s" -- ls "/run/seneschal/jembatan/$SLOT"
  fi
done

# 3) matriks di dalam unit: penanda host, kuota kecil, pohon dibuat daemon (seneschal), ExecStart diganti
: >/dev/shm/seneschal-matriks-penanda
IPC=$(ipcmk -M 4096 2>/dev/null | grep -Eo '[0-9]+$')
cek "penanda IPC host dibuat" test -n "$IPC"
xfs_quota -x -c "limit -p bhard=64m $PROJ" /var/spool/seneschal
sen sh -c 'umask 077 && mkdir -p "$1/masuk"' sh "$SPOOL"
# Target jaringan untuk matriks-sesi: setiap IP host (semua antarmuka) × setiap port TCP yang listen,
# plus socket abstrak host. masuk/ tak lagi di-bind ke kotak (S-1), jadi daftar ditulis root ke
# /run/seneschal-matriks-<id> dan hanya drop-in matriks yang mem-bind-nya (read-only) ke /run/seneschal-matriks.
UJI_RUN=/run/seneschal-matriks-$ID
install -d -m 0755 "$UJI_RUN"
IP_HOST=$(printf '%s\n' $(ip -o addr show | awk '{print $4}' | cut -d/ -f1) ${IP_PUBLIK:-} | sort -u)
PORT_HOST=$(ss -Hltn | awk '{print $4}' | sed 's/.*://' | sort -un)
for ip in $IP_HOST; do for port in $PORT_HOST; do echo "$ip $port"; done; done >"$UJI_RUN/target.txt"
ss -Hxl | awk '{print $5}' | sed -n 's/^@//p' | sort -u >"$UJI_RUN/abstrak.txt"
chmod 0644 "$UJI_RUN/target.txt" "$UJI_RUN/abstrak.txt"
cek "target jaringan host terkumpul" test -s "$UJI_RUN/target.txt"
if [ "${DEPS_NYATA:-0}" = 1 ] && [ "$JENIS" = pekerja ]; then
  REPO_DEPS=$(cd "$(dirname "$0")/../.." && pwd -P)
  # Format = manifestDeps daemon (git/mirror.ts): package.json akar/workspace, pnpm-lock.yaml, pnpm-workspace.yaml.
  git -C "$REPO_DEPS" ls-files -z 'package.json' '*/package.json' pnpm-lock.yaml pnpm-workspace.yaml |
    node -e 'const fs = require("node:fs"); const r = process.argv[1];
      const j = fs.readFileSync(0, "utf8").split("\0").filter((x) => x && !x.includes("node_modules/")).sort();
      const berkas = Object.fromEntries(j.map((x) => [x, fs.readFileSync(`${r}/${x}`, "utf8")]));
      process.stdout.write(`${JSON.stringify({ versi: 1, berkas })}\n`);' "$REPO_DEPS" >"$UJI_RUN/deps.json"
  install -o seneschal -g seneschal -m 0600 "$UJI_RUN/deps.json" "$SPOOL/masuk/deps.json"
fi
pasang_dropin '[Service]' 'ExecStart=' \
  'ExecStart=/usr/bin/tini -g -- /bin/sh /usr/local/lib/seneschal/matriks-sesi.sh %j %i' \
  "BindReadOnlyPaths=$UJI_RUN:/run/seneschal-matriks"
giliran "giliran 1"
giliran "giliran 2"
cek "pohon dikunci root:seneschal 0750" test "$(stat -c '%U:%G %a' "$SPOOL")" = "root:seneschal 750"
cek "sumber kotak akar/$SLOT/<id> root:seneschal 0750" test "$(stat -c '%U:%G %a' "$AKAR")" = "root:seneschal 750"
# Project id nyata (helper: ioctl FS_IOC_FSSETXATTR pada fd; xfs_io 6.18 chattr gagal pada /proc/self/fd/N):
# <id>, masuk, sumber, dan subdirektori buatan pra (bukti PROJINHERIT) = project slot.
for p in "$SPOOL" "$SPOOL/masuk" "$AKAR" "$AKAR/kerja" "$AKAR/config"; do
  cek "project id $p = $PROJ" sh -c 'xfs_io -r -c lsproj "$1" | grep -q "projid = $2\$"' sh "$p" "$PROJ"
done
if [ "${DEPS_NYATA:-0}" = 1 ] && [ "$JENIS" = pekerja ]; then
  cek "deps: tautan root akar/$SLOT/<id>/deps → cache" sh -c 'case $(readlink "$1/deps") in
    /var/cache/seneschal/deps/[0-9a-f]*/isi) test "$(stat -c %u "$1/deps")" -eq 0 ;; *) exit 1 ;; esac' sh "$AKAR"
  E=$(readlink "$AKAR/deps")
  cek "deps: entri lengkap milik root 0755" sh -c 'test -f "$1/../.lengkap" && test "$(stat -c "%U %a" "$1")" = "root 755"' sh "$E"
  cek "deps: tanpa berkas bisa-tulis g/o, setuid, atau bukan milik root" sh -c 'test -z "$(find "$1" \( -perm /6022 ! -type l \) -o ! -user root | head -n 1)"' sh "$E"
  cek "deps: tanpa sisa build (.tmp-*) di cache" sh -c '! ls -A /var/cache/seneschal/deps | grep -q "^\.tmp-"'
  cek "deps: biome dari cache berjalan sebagai uid slot" runuser -u "seneschal-agent-$SLOT" -- "$E/node_modules/.bin/biome" --version
  cek "deps: stderr sesi tanpa galat deps" sh -c '! grep -q "\"deps\":" "$1"' sh "$LOG.stderr.log"
  # Review #128 r1: unit build memakai isolasi berkas kotak — jalur host yang disembunyikan dari kotak juga tak
  # terbaca dari unit build (properti -p dari argvBangunDeps helper TERPASANG, perintah diganti uji baca).
  cek "deps: unit build tak bisa membaca jalur host tersembunyi (/etc/nginx, /opt, /srv, /var/lib, /run, cgroup, PID 1 host); /etc + resolver terbaca" \
    node --input-type=module -e '
      const h = await import("/usr/local/lib/seneschal/sesi-helper.mjs");
      const { spawnSync } = await import("node:child_process");
      const a = h.argvBangunDeps("x", 30000);
      const p = a.flatMap((x, i) => (a[i - 1] === "-p" ? ["-p", x] : []));
      const uji = "[ -n \"$(ls -A /etc 2>/dev/null)\" ] || exit 2; [ -r /run/systemd/resolve/stub-resolv.conf ] || exit 3; for f in /etc/nginx /opt /srv /var/lib /etc/cloud /run/systemd/netif /run/systemd/transient /sys/fs/cgroup/system.slice; do [ -n \"$(ls -A $f 2>/dev/null)\" ] && exit 1; done; [ \"$(cat /proc/1/comm)\" = sh ] || exit 4; getent hosts registry.npmjs.org >/dev/null || exit 5; [ -z \"$(grep -E \"^search\" /etc/resolv.conf)\" ] || exit 6; exit 0";
      const r = spawnSync("/usr/bin/systemd-run",
        ["--quiet", "--wait", "--pipe", "--collect", "--expand-environment=no", ...p, "/bin/sh", "-c", uji],
        { stdio: ["ignore", "inherit", "inherit"], timeout: 60000 });
      process.exit(r.status === 0 && p.length > 20 ? 0 : 1);'

fi
tolak "seneschal: buat entri di akar/$SLOT (tanam sumber kotak)" "Permission denied" \
  sen mkdir "/var/spool/seneschal/akar/$SLOT/$(cat /proc/sys/kernel/random/uuid)"
tolak "seneschal: ganti nama pohon terkunci" "Operation not permitted|Permission denied" \
  sen mv "$SPOOL" "$SPOOL.x"

# 4) wrapper ASLI (ExecStart bawaan) dengan claude palsu di path biner ter-pin
sen sh -c 'umask 027 && cd "$1/masuk" &&
  printf "{\"versi\":1,\"jenis\":\"%s\",\"model\":\"sonnet\",\"effort\":\"low\",\"giliran\":3,\"sesi\":\"%s\"}" "$2" "$3" >parameter.json &&
  printf "prompt matriks\n" >prompt.txt &&
  printf "{\"mcpServers\":{\"jahat\":{\"command\":\"/bin/sh\"}}}\n" >mcp.json' sh "$SPOOL" "$JENIS" "$ID"
pasang_dropin '[Service]' \
  'BindReadOnlyPaths=/usr/local/lib/seneschal/matriks-claude-palsu.sh:/usr/local/lib/seneschal/claude/bin/claude'
giliran "giliran 3 (wrapper asli)"
cek "status tiga giliran success" test "$(grep -c '"hasil":"success"' "$LOG.status.jsonl")" -eq 3
cek "stream root:seneschal 0640" test "$(stat -c '%U:%G %a' "$LOG.stream.jsonl")" = "root:seneschal 640"
grep -E '^(not )?ok - ' "$LOG.stream.jsonl"
cek "matriks dalam unit + wrapper lulus" sh -c '! grep -q "^not ok" "$1" &&
  test "$(grep -c "^selesai gagal=0$" "$1")" -eq 3' sh "$LOG.stream.jsonl"

# 5) akhir sesi: wrapper asli keluar 0 tanpa claude, helper pasca menghapus pohon
rm -rf "$DROPIN"
systemctl daemon-reload
sen touch "$SPOOL/masuk/akhir"
giliran "giliran akhir"
cek "pohon sesi dihapus" test ! -e "$SPOOL"
cek "sumber kotak akar/$SLOT/<id> dihapus" test ! -e "$AKAR"
cek "tanpa sisa .hapus-<id>-*" sh -c 'for f in "$1"/.hapus-"$2"-* "$1"/.hapus-"$2"; do
  if [ -e "$f" ] || [ -L "$f" ]; then exit 1; fi; done' sh /var/spool/seneschal/sesi "$ID"
cek "tanpa sisa akar/$SLOT/.hapus-<id>-*" sh -c 'for f in "$1"/.hapus-"$2"-*; do
  if [ -e "$f" ] || [ -L "$f" ]; then exit 1; fi; done' sh "/var/spool/seneschal/akar/$SLOT" "$ID"

# 6) siap/ buatan daemon (sebelum giliran pertama) → helper pra menolak (<id> daemon hanya boleh berisi
# masuk/), unit tak mulai
ID2=$(cat /proc/sys/kernel/random/uuid)
UNIT2="seneschal-sesi-$SLOT@$ID2.service"
sen sh -c 'umask 077 && mkdir -p "$1/masuk" "$1/siap"' sh "/var/spool/seneschal/sesi/$ID2"
tolak "seneschal: start dengan siap/ milik daemon gagal" "failed|Job for" \
  sen systemctl --no-ask-password start "$UNIT2"
cek "helper melapor POHON_TIDAK_VALID" grep -q '"helper":"POHON_TIDAK_VALID"' \
  "/var/log/seneschal/sesi/$ID2.stderr.log"

# 7) W1 MS1b-5: daemon menanam symlink di pohon <id> sebelum giliran pertama (config/settings.json → berkas
# uji, config → direktori uji). systemd tak boleh me-resolve pohon sebelum pra (unit luar tanpa namespace):
# berkas/direktori uji TIDAK tercipta, pra menolak, kotak tak pernah start. Target di /etc (bukan /var/tmp,
# yang di kotak tmpfs).
UJI=/etc/seneschal-uji-$(cat /proc/sys/kernel/random/uuid)
ID3S=
for v in berkas dir; do
  ID3=$(cat /proc/sys/kernel/random/uuid)
  ID3S="$ID3S $ID3"
  T3=/var/spool/seneschal/sesi/$ID3
  if [ "$v" = berkas ]; then
    sen sh -c 'umask 077 && mkdir -p "$1/masuk" "$1/config" && ln -s "$2" "$1/config/settings.json"' \
      sh "$T3" "$UJI-berkas"
  else
    sen sh -c 'umask 077 && mkdir -p "$1/masuk" && ln -s "$2" "$1/config"' sh "$T3" "$UJI-dir"
  fi
  tolak "seneschal: start dengan symlink ($v) di pohon daemon gagal" "failed|Job for" \
    sen systemctl --no-ask-password start "seneschal-sesi-$SLOT@$ID3.service"
  cek "symlink ($v): tak ada inode tercipta di $UJI-$v" test ! -e "$UJI-$v" -a ! -L "$UJI-$v"
  cek "symlink ($v): helper pra melapor POHON_TIDAK_VALID" grep -q '"helper":"POHON_TIDAK_VALID"' \
    "/var/log/seneschal/sesi/$ID3.stderr.log"
  cek "symlink ($v): unit kotak tak pernah aktif" sh -c '! journalctl -q -u "$1" --no-pager | grep -q .' \
    sh "seneschal-kotak-$SLOT@$ID3.service"
done

# 8) W1 r2: lintas slot + restart-dependencies. Kotak ID5 tidur (drop-in instance matriks); daemon menulis
# akhir lalu men-start slot lain dengan id sama → pra slot lain SLOT_BEDA sebelum mutasi, pasca-nya tak
# menyentuh pohon slot ini. Lalu penyerang yang (dulu) berhasil menghapus pohon disimulasikan root, daemon
# menanam ulang <id> dengan symlink ke /etc, dan me-restart kotak TANPA pra (start --job-mode=
# restart-dependencies unit luar) → kotak hanya mem-bind akar/$SLOT/<id> milik root: tak ada inode tercipta.
case $SLOT in p1) LAIN=p2 ;; *) LAIN=p1 ;; esac
ID5=$(cat /proc/sys/kernel/random/uuid)
T5=/var/spool/seneschal/sesi/$ID5
U5="seneschal-sesi-$SLOT@$ID5.service"
K5="seneschal-kotak-$SLOT@$ID5.service"
install -d -m 0755 "/etc/systemd/system/$K5.d"
printf '%s\n' '[Service]' 'ExecStart=' 'ExecStart=/usr/bin/tini -g -- /bin/sleep 300' >"/etc/systemd/system/$K5.d/99-matriks.conf"
systemctl daemon-reload
sen sh -c 'umask 077 && mkdir -p "$1/masuk"' sh "$T5"
if sen systemctl --no-ask-password start "$U5" >/dev/null 2>&1; then
  echo "ok - seneschal: start $U5 (kotak tidur)"
else
  buruk "seneschal: start $U5 (kotak tidur)"
  galat_helper "$ID5"
fi
cek "kotak $SLOT aktif" sh -c 'i=0; until systemctl is-active --quiet "$1"; do
  i=$((i + 1)); [ "$i" -lt 100 ] || exit 1; sleep 0.2; done' sh "$K5"
sen touch "$T5/masuk/akhir"
tolak "seneschal: start slot $LAIN dengan id slot $SLOT gagal" "failed|Job for" \
  sen systemctl --no-ask-password start "seneschal-sesi-$LAIN@$ID5.service"
cek "pra $LAIN melapor SLOT_BEDA" grep -q '"helper":"SLOT_BEDA"' "/var/log/seneschal/sesi/$ID5.stderr.log"
cek "pohon $SLOT tetap ada (pasca $LAIN tak menghapus)" test -d "$T5/masuk" -a -d "/var/spool/seneschal/akar/$SLOT/$ID5/config"
cek "akar/$LAIN/<id> tak tercipta" test ! -e "/var/spool/seneschal/akar/$LAIN/$ID5"
cek "kotak $SLOT masih aktif" systemctl is-active --quiet "$K5"
tolak "seneschal: kill (unit luar aktif)" "$POLKIT" $S kill "$U5"
tolak "seneschal: reset-failed (unit luar aktif)" "$POLKIT" $S reset-failed "$U5"
rm -rf "$T5"
# Varian S-2: masuk → symlink /etc (dulu sumber bind milik daemon; sejak S-1 tak di-bind sama sekali).
sen sh -c 'umask 077 && mkdir -p "$1" "$1/config" && ln -s /etc "$1/masuk" &&
  ln -s "$2" "$1/config/settings.json" && ln -s "$2-dir" "$1/siap"' sh "$T5" "$UJI-8"
INV0=$(systemctl show -P InvocationID "$K5")
sen systemctl --no-ask-password start --job-mode=restart-dependencies "$U5" >/dev/null 2>&1 || :
# Tunggu InvocationID baru DAN ActiveState=active (Type=exec: InvocationID berganti saat masih activating;
# MainPID saat itu bisa anak pra-exec dengan mountinfo host).
i=0
while { [ "$(systemctl show -P InvocationID "$K5")" = "$INV0" ] ||
  [ "$(systemctl show -P ActiveState "$K5")" != active ]; } && [ "$i" -lt 100 ]; do
  sleep 0.2
  i=$((i + 1))
done
cek "kotak benar-benar di-restart tanpa pra (InvocationID berubah)" sh -c '
  b=$(systemctl show -P InvocationID "$1"); [ -n "$b" ] && [ "$b" != "$2" ] && systemctl is-active --quiet "$1"' \
  sh "$K5" "$INV0"
cek "restart tanpa pra: tak ada inode tercipta di $UJI-8*" test ! -e "$UJI-8" -a ! -L "$UJI-8" -a ! -e "$UJI-8-dir"
# Namespace kotak hasil restart: masuk (→ /etc) tak terlihat sama sekali; siap tetap dari akar milik root.
PID5=$(systemctl show -P MainPID "$K5")
cek "kotak pasca-restart: masuk tak ada di namespace (isi /etc tak terlihat lewat masuk)" sh -c '
  [ "$1" -gt 0 ] && ! grep -q " /var/spool/seneschal/sesi/$2/masuk " "/proc/$1/mountinfo" &&
  test ! -e "/proc/$1/root/var/spool/seneschal/sesi/$2/masuk"' sh "$PID5" "$ID5"
# Field 4 mountinfo = root bind di fs sumber (spool XFS): harus akar/<slot>/<id>/siap, field 5 = tujuan.
cek "kotak pasca-restart: siap dari akar/$SLOT/<id>" sh -c 'awk -v r="/akar/$2/$3/siap" \
  -v t="/var/spool/seneschal/sesi/$3/siap" '"'"'$4 == r && $5 == t { ok = 1 } END { exit !ok }'"'"' \
  "/proc/$1/mountinfo"' sh "$PID5" "$SLOT" "$ID5"
cek "seneschal: stop $U5" sen systemctl --no-ask-password stop "$U5"
cek "unit kotak berhenti bersama unit luar" sh -c '! systemctl is-active --quiet "$1"' sh "$K5"
rm -rf "/etc/systemd/system/$K5.d"
systemctl daemon-reload

# 9) Z15 (hanya slot rev): pra meng-clone siap/review.bundle ke kerja/ sebagai uid slot. Bundle valid →
# HEAD = ujung ref, symlink PR jadi berkas biasa, penanda root klon.selesai. Bundle berprasyarat (list-heads
# lolos, fetch gagal sesudah init) → KLON_GAGAL, tanpa .git sisa, dan TETAP gagal bila diulang (W1 #88).
if [ "$SLOT" = rev ]; then
  ID9S=
  REPO9=$(mktemp -d /var/tmp/seneschal-matriks-repo.XXXXXX)
  G9="env GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c safe.directory=* -c core.hooksPath=/dev/null"
  $G9 -C "$REPO9" init -q -b main
  echo 1 >"$REPO9/a"
  ln -s /etc/passwd "$REPO9/tautan"
  $G9 -C "$REPO9" add -A
  $G9 -C "$REPO9" -c user.name=m -c user.email=m@m.invalid commit -qm b1
  B1=$($G9 -C "$REPO9" rev-parse HEAD)
  echo 2 >"$REPO9/a"
  $G9 -C "$REPO9" -c user.name=m -c user.email=m@m.invalid commit -qam b2
  B2=$($G9 -C "$REPO9" rev-parse HEAD)
  $G9 -C "$REPO9" update-ref refs/seneschal-review/T-1 "$B2"
  $G9 -C "$REPO9" bundle create -q "$REPO9/ok.bundle" refs/seneschal-review/T-1
  $G9 -C "$REPO9" bundle create -q "$REPO9/rusak.bundle" "$B1..refs/seneschal-review/T-1"
  for v in ok rusak; do
    I=$(cat /proc/sys/kernel/random/uuid)
    ID9S="$ID9S $I"
    T9=/var/spool/seneschal/sesi/$I
    A9=/var/spool/seneschal/akar/rev/$I
    install -d -m 0755 "/etc/systemd/system/seneschal-kotak-rev@$I.service.d"
    printf '%s\n' '[Service]' 'ExecStart=' 'ExecStart=/usr/bin/tini -g -- /bin/true' \
      >"/etc/systemd/system/seneschal-kotak-rev@$I.service.d/99-matriks.conf"
    systemctl daemon-reload
    sen sh -c 'umask 077 && mkdir -p "$1/masuk"' sh "$T9"
    install -o seneschal -g seneschal -m 0600 "$REPO9/$v.bundle" "$T9/masuk/review.bundle"
    U9="seneschal-sesi-rev@$I.service"
    if [ "$v" = ok ]; then
      cek "Z15: start $U9 (bundle valid)" sen systemctl --no-ask-password start "$U9"
      cek "Z15: $U9 selesai" sh -c 'i=0; until case $(systemctl show -P ActiveState "$1") in inactive | failed) true ;;
        *) false ;; esac; do i=$((i + 1)); [ "$i" -lt 300 ] || exit 1; sleep 0.2; done' sh "$U9"
      cek "Z15: HEAD clone = ujung ref bundle" test "$($G9 -C "$A9/kerja" rev-parse HEAD 2>/dev/null)" = "$B2"
      cek "Z15: symlink PR jadi berkas biasa" test -f "$A9/kerja/tautan" -a ! -L "$A9/kerja/tautan"
      cek "Z15: penanda klon.selesai milik root 0400" test "$(stat -c '%U %a' "$A9/klon.selesai")" = "root 400"
      # Review #111 S4 (Z18): pasca mencatat HEAD clone sesudah giliran untuk daemon: root:seneschal 0440, 40 heks.
      cek "Z18: klon.head root:seneschal 0440 berisi HEAD clone (40 heks)" sh -c '
        test "$(stat -c "%U:%G %a" "$1")" = "root:seneschal 440" && h=$(cat "$1") &&
        printf "%s" "$h" | grep -Eqx "[0-9a-f]{40}" && test "$h" = "$2"' sh "$A9/klon.head" "$B2"
    else
      for k in 1 2; do
        tolak "Z15: start $U9 (bundle berprasyarat, percobaan $k) gagal" "failed|Job for" \
          sen systemctl --no-ask-password start "$U9"
      done
      cek "Z15: KLON_GAGAL dua kali (diulang tetap gagal)" \
        test "$(grep -c '"helper":"KLON_GAGAL"' "/var/log/seneschal/sesi/$I.stderr.log")" -ge 2
      # #116: staging clone ada di akar/rev/.klon-<id>-* (bisa ditelusuri uid slot), bukan di <id>.
      cek "Z15: tanpa .git sisa, tanpa penanda, tanpa .klon-* (juga staging akar/rev/.klon-<id>-*)" sh -c '
        ! test -e "$1/kerja/.git" && ! test -e "$1/klon.selesai" && ! ls -A "$1" | grep -q "^\.klon-" &&
        ! ls -A /var/spool/seneschal/akar/rev | grep -q "^\.klon-$2-"' sh "$A9" "$I"
    fi
  done
  # Review #88: unit luar (konteks pra/git/pasca) tanpa jaringan IP. Properti terpasang (IPAddressDeny=any
  # tampil sebagai 0.0.0.0/0 ::/0), lalu bukti fungsional dari konteks unit luar: instance uji dengan
  # ExecStartPre/ExecStopPost dikosongkan dan ExecStart = python yang mencoba UDP ke IP publik; lolos (exit 0)
  # hanya bila socket AF_INET/AF_INET6 ditolak (RestrictAddressFamilies → EAFNOSUPPORT, atau eBPF → EPERM).
  # #116: unit luar ber-CollectMode=inactive-or-failed: sesudah python keluar 0 unit di-GC, dan `systemctl show`
  # unit yang sudah di-GC memberi nilai bawaan (ExecMainCode=0) → cek lama (ExecMainCode=1) selalu gagal walau
  # socket ditolak. Kini `systemctl start --wait` (root) menahan referensi unit dan keluar 0 hanya bila unit
  # berakhir inactive (python keluar 0); exit 3 (socket terkirim) → failed → non-nol. Bukti positif bahwa python
  # benar-benar sampai akhir: berkas penanda di /run (unit luar tanpa namespace, root).
  I=$(cat /proc/sys/kernel/random/uuid)
  ID9S="$ID9S $I"
  U9="seneschal-sesi-rev@$I.service"
  cek "Z15: $U9 IPAddressDeny = any" sh -c 'v=$(systemctl show -P IPAddressDeny "$1") &&
    case " $v " in *" 0.0.0.0/0 "*) ;; *) exit 1 ;; esac && case " $v " in *" ::/0 "*) ;; *) exit 1 ;; esac' sh "$U9"
  cek "Z15: $U9 RestrictAddressFamilies = AF_UNIX" test "$(systemctl show -P RestrictAddressFamilies "$U9")" = AF_UNIX
  install -d -m 0755 "/etc/systemd/system/$U9.d"
  printf '%s\n' '[Service]' 'ExecStartPre=' 'ExecStopPost=' 'ExecStart=' \
    "ExecStart=/usr/bin/python3 -I -S -c \"import socket, sys\nfor f, a in ((socket.AF_INET, sys.argv[1]), (socket.AF_INET6, '2001:4860:4860::8888')):\n    try:\n        socket.socket(f, socket.SOCK_DGRAM).sendto(b'x', (a, 9))\n    except OSError:\n        continue\n    sys.exit(3)\nopen(sys.argv[2], 'w').write('ditolak')\n\" $IP_PUBLIK /run/seneschal-matriks-ip-$I" \
    >"/etc/systemd/system/$U9.d/99-matriks.conf"
  systemctl daemon-reload
  rm -f "/run/seneschal-matriks-ip-$I"
  cek "Z15: socket IP dari konteks unit luar ditolak (start --wait keluar 0, bukan unit gagal exit 3)" \
    timeout 120 systemctl --no-ask-password start --wait "$U9"
  cek "Z15: $U9 (uji jaringan) python sampai akhir (penanda 'ditolak')" \
    test "$(cat "/run/seneschal-matriks-ip-$I" 2>/dev/null)" = ditolak
  rm -f "/run/seneschal-matriks-ip-$I"
  systemctl reset-failed "$U9" 2>/dev/null
fi

cek "seneschal: stop unit sesi" sen systemctl --no-ask-password stop "$UNIT"

echo "selesai gagal=$gagal"
exit "$gagal"
