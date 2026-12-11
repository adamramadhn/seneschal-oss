#!/bin/sh
# Verifikasi unit MS1a tanpa root: systemd-analyze verify pada root staging sementara yang berisi
# unit + drop-in dari repo dan berkas tiruan untuk path executable/bind (tini, node, wrapper, helper).
# Tidak menyentuh /etc atau systemd host. Pemakaian: sh deploy/periksa-unit.sh
set -eu
dir=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d "${TMPDIR:-/tmp}/seneschal-verify.XXXXXX")
trap 'rm -rf "$root"' EXIT INT TERM
unit="$root/etc/systemd/system"
mkdir -p "$unit" "$root/usr/bin" "$root/usr/local/lib/seneschal/orkestrator/dist/bin" "$root/usr/local/share/seneschal/netral"
cp "$dir"/systemd/*.service "$dir"/systemd/*.slice "$dir"/systemd/*.mount "$unit"/
cp -r "$dir/systemd/seneschal-sesi-.service.d" "$dir/systemd/seneschal-kotak-.service.d" "$unit"/
for f in usr/bin/tini usr/bin/node usr/bin/systemctl usr/bin/printf usr/local/lib/seneschal/sesi-wrapper.mjs \
  usr/local/lib/seneschal/sesi-helper.mjs usr/local/lib/seneschal/egress.mjs \
  usr/local/lib/seneschal/orkestrator/dist/bin/seneschal.js; do
  printf '#!/bin/sh\n' >"$root/$f"
  chmod 0755 "$root/$f"
done
id=0b5c1d2e-3f40-4a51-8b62-7c83d94ea5f6
status=0
# Peringatan (mis. kunci tak dikenal) tidak mengubah kode keluar verify; keluaran apa pun = gagal.
verifikasi() {
  echo "== $1"
  keluaran=$(systemd-analyze verify --root="$root" --man=no --generators=no \
    --recursive-errors=no "$1" 2>&1) || status=1
  if [ -n "$keluaran" ]; then
    printf '%s\n' "$keluaran"
    status=1
  fi
}
for s in p1 p2 rev plan; do
  verifikasi "seneschal-sesi-$s@$id.service"
  verifikasi "seneschal-kotak-$s@$id.service"
done
verifikasi seneschal.slice
verifikasi var-spool-seneschal.mount
verifikasi seneschal-egress.service
verifikasi seneschal.service
verifikasi seneschal-gagal@seneschal.service.service
exit "$status"
