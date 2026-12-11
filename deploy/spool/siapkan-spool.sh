#!/bin/sh
# Siapkan spool XFS berkuota (MS1a, N6). Dijalankan ROOT di MS2 (Hermes), idempoten.
# Pemakaian: sh deploy/spool/siapkan-spool.sh <ukuran image, mis. 40G> [<kuota per slot, mis. 8g>]
# Image dibuat dengan fallocate (ruang dipesan di root fs, tak tumbuh diam-diam), lalu mkfs.xfs,
# mount lewat var-spool-seneschal.mount, project quota: 1001..1004 = slot p1,p2,rev,plan; 1000 =
# karantina bundle daemon (kuota = setengah kuota slot).
set -eu
UKURAN=${1:?ukuran image, mis. 40G}
KUOTA=${2:-8g}
DIR=$(cd "$(dirname "$0")/.." && pwd)
IMG=/var/lib/seneschal-spool/spool.img
MNT=/var/spool/seneschal

galat() {
  echo "siapkan-spool: $*" >&2
  exit 1
}
[ "$(id -u)" -eq 0 ] || galat "harus root"
printf '%s' "$UKURAN" | grep -Eq '^[1-9][0-9]*G$' || galat "ukuran harus <n>G"
printf '%s' "$KUOTA" | grep -Eq '^[1-9][0-9]*g$' || galat "kuota harus <n>g"
for b in mkfs.xfs xfs_quota xfs_io fallocate findmnt; do
  command -v "$b" >/dev/null || galat "$b tidak ada (apt install xfsprogs util-linux)"
done
getent passwd seneschal >/dev/null || galat "user seneschal belum dibuat"

install -d -o root -g root -m 0700 /var/lib/seneschal-spool
if [ ! -e "$IMG" ]; then
  # Dibuat di nama sementara lalu rename: fallocate ENOSPC atau mkfs gagal tidak meninggalkan image
  # setengah jadi yang dilewati pada percobaan berikut (mkfs.xfs tanpa -f tak pernah menimpa).
  rm -f "$IMG.baru"
  fallocate -l "$UKURAN" "$IMG.baru" || { rm -f "$IMG.baru"; galat "fallocate $UKURAN gagal (ruang?)"; }
  chmod 0600 "$IMG.baru"
  mkfs.xfs -q -L seneschal "$IMG.baru" || { rm -f "$IMG.baru"; galat "mkfs.xfs gagal"; }
  mv "$IMG.baru" "$IMG"
fi
install -d -o root -g root -m 0755 "$MNT"
install -o root -g root -m 0644 "$DIR/systemd/var-spool-seneschal.mount" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now var-spool-seneschal.mount
findmnt -n -o FSTYPE,OPTIONS --mountpoint "$MNT" | grep -Eq '^xfs .*prjquota' ||
  galat "$MNT bukan XFS dengan prjquota"

chown root:root "$MNT"
chmod 0755 "$MNT"
# sesi/: root:seneschal 1770. Daemon membuat sesi/<id> baru; sticky bit mencegahnya mengganti nama
# atau menghapus <id> setelah helper pra menjadikannya milik root (TOCTOU sumber bind).
install -d -o root -g seneschal -m 1770 "$MNT/sesi"
# akar/<slot>/<id>: sumber bind unit kotak (siap/kerja/keluar/config), dibuat helper pra. Hanya root yang
# bisa membuat entri (0711: daemon cukup menelusuri ke keluar/), jadi daemon tak bisa menanam symlink di
# jalur yang di-resolve systemd saat (re)start kotak (W1 MS1b-5).
install -d -o root -g root -m 0711 "$MNT/akar"
for s in p1 p2 rev plan; do install -d -o root -g root -m 0711 "$MNT/akar/$s"; done
install -d -o seneschal -g seneschal -m 0700 "$MNT/karantina"
xfs_io -r -c 'chproj 1000' -c 'chattr +P' "$MNT/karantina"
for p in 1001 1002 1003 1004; do
  xfs_quota -x -c "limit -p bhard=$KUOTA ihard=1000000 $p" "$MNT"
done
KARANTINA=$((${KUOTA%g} / 2))
[ "$KARANTINA" -ge 1 ] || KARANTINA=1
xfs_quota -x -c "limit -p bhard=${KARANTINA}g ihard=200000 1000" "$MNT"
xfs_quota -x -c 'report -p -h' "$MNT"
