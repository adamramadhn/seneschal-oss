#!/bin/sh
# Rollback M5b MANDIRI (tak butuh checkout/TS: checkout dihapus tahap 12). Dipasang root oleh tahap m3 ke
# /usr/local/lib/seneschal/m5b-mundur.sh. Hanya atas permintaan pemilik.
#   copot                  : daemon M5b dicopot total — stop, disable, hapus unit/drop-in/alarm/tmpfiles PWA/kode
#                            orkestrator/helper peer J1. Status /var/lib/seneschal dan token TIDAK dihapus (keputusan terpisah).
#   pulihkan <cadangan>    : kembali ke keadaan SEBELUM m3 percobaan itu (/root/seneschal-m5b-<TS>.bak): berkas
#                            unit lama (+ helper peer J1 bila ada di cadangan; selain itu dihapus) dipulihkan, kode lama dipulihkan bila m5 mencadangkannya (.kode: ada →
#                            salinan, tidak-ada → dihapus; tanpa .kode dibiarkan), lalu status enable/aktif lama. Tanpa unit lama di cadangan = sebelum M5b → SAMA PERSIS dengan
#                            copot (termasuk kode dihapus: kode tertinggal + m3 berikut = start saat boot).
# Galat mencetak "GAGAL: …" (kode 99). Kait tes (README memanggil lewat `env -i`, jadi tak terwarisi):
# PEMILIK_UID, AKAR_CADANGAN, UNIT_DIR, TMPFILES_DIR, KODE_DIR, PEER_HELPER.
set -eu
umask 022
gagal() {
  echo "GAGAL: $*"
  exit 99
}
# shellcheck disable=SC2154 # rc diisi di dalam trap itu sendiri
trap 'rc=$?; [ "$rc" -eq 0 ] || [ "$rc" -eq 99 ] || echo "GAGAL: mundur M5b berhenti tak terduga (kode $rc)"' EXIT
PEMILIK_UID=${PEMILIK_UID:-0}
AKAR_CADANGAN=${AKAR_CADANGAN:-/root}
[ "$(id -u)" -eq "$PEMILIK_UID" ] || gagal "harus root"
U=${UNIT_DIR:-/etc/systemd/system}
TMPF=${TMPFILES_DIR:-/etc/tmpfiles.d}
KODE=${KODE_DIR:-/usr/local/lib/seneschal/orkestrator}
PEER=${PEER_HELPER:-/usr/local/lib/seneschal/seneschal-peer}
MODE=${1:-}
case $MODE in
copot) [ $# -eq 1 ] || gagal "pemakaian: m5b-mundur.sh copot" ;;
pulihkan)
  [ $# -eq 2 ] || gagal "pemakaian: m5b-mundur.sh pulihkan /root/seneschal-m5b-<TS>.bak"
  BAK=$2
  # TS = format tahap 0 (YYYYMMDDTHHMMSSZ): tanpa '/', '..', atau glob.
  case $BAK in
  "$AKAR_CADANGAN"/seneschal-m5b-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z.bak) ;;
  *) gagal "cadangan harus /root/seneschal-m5b-<TS>.bak dengan TS tahap 0 ($BAK)" ;;
  esac
  [ -d "$BAK" ] && [ ! -L "$BAK" ] && [ "$(stat -c '%u %a' "$BAK")" = "$PEMILIK_UID 700" ] ||
    gagal "$BAK bukan direktori root 0700"
  [ -f "$BAK/.lengkap" ] && [ -f "$BAK/.status" ] || gagal "$BAK tidak lengkap (m3 terputus sebelum cadangan selesai)"
  # .status dibaca sebagai data (tak di-source) dan divalidasi SEBELUM mutasi apa pun.
  lama_file=$(sed -n 's/^UnitFileState=//p' "$BAK/.status")
  lama_aktif=$(sed -n 's/^ActiveState=//p' "$BAK/.status")
  case $lama_file in enabled | disabled | "") ;; *) gagal ".status UnitFileState tak dikenal: '$lama_file'" ;; esac
  case $lama_aktif in active | inactive | failed | activating | deactivating | reloading | "") ;;
  *) gagal ".status ActiveState tak dikenal: '$lama_aktif'" ;;
  esac
  # S6 (review #110): .kode dicatat m5 = keadaan kode SEBELUM m5 (ada → salinan di $BAK/orkestrator; tidak-ada →
  # kode dihapus); tak ada .kode = m5 tak pernah jalan pada TS itu → kode terpasang dibiarkan.
  lama_kode=
  if [ -e "$BAK/.kode" ]; then
    lama_kode=$(cat "$BAK/.kode")
    case $lama_kode in
    ada) [ -d "$BAK/orkestrator" ] && [ ! -L "$BAK/orkestrator" ] || gagal ".kode=ada tetapi $BAK/orkestrator tak ada" ;;
    tidak-ada) ;;
    *) gagal ".kode tak dikenal: '$lama_kode'" ;;
    esac
  fi
  ;;
*) gagal "pemakaian: m5b-mundur.sh copot | pulihkan /root/seneschal-m5b-<TS>.bak" ;;
esac

# pulihkan tanpa unit lama = copot (diputuskan sebelum mutasi).
copot=0
if [ "$MODE" = copot ] || [ ! -f "$BAK/seneschal.service" ]; then copot=1; fi

# 1) Berhenti dan tidak enabled — diverifikasi SEBELUM berkas apa pun dihapus. Galat `systemctl show` = GAGAL
# (bukan nilai kosong yang lolos); unit yang tak ada tetap dijawab show (ActiveState=inactive, UnitFileState="").
systemctl stop seneschal.service 2>/dev/null || true
a=$(systemctl show -P ActiveState seneschal.service) || gagal "systemctl show ActiveState gagal"
case $a in inactive | failed) ;; *) gagal "seneschal.service masih '$a' setelah stop" ;; esac
systemctl disable seneschal.service 2>/dev/null || true
f=$(systemctl show -P UnitFileState seneschal.service) || gagal "systemctl show UnitFileState gagal"
case $f in disabled | "") ;; *) gagal "seneschal.service masih '$f' setelah disable" ;; esac

# 2) Berkas M5b dibuang (termasuk helper peer J1 dari m3 dan sisa .baru/.pulih-nya); kode orkestrator dihapus
# pada copot (pulihkan: lihat langkah 3, .kode).
rm -f "$U/seneschal.service" "$U/seneschal-gagal@.service" "$TMPF/seneschal-pwa.conf" "$PEER" "$PEER.baru" "$PEER.pulih" &&
  rm -rf "$U/seneschal.service.d" || gagal "hapus unit M5b"
# Sisa tukar m5 yang terputus ($KODE.lama, $KODE.pulih) tak pernah tertinggal sesudah mundur (copot/pulihkan).
if [ "$copot" = 1 ]; then rm -rf "$KODE" "$KODE.lama" "$KODE.pulih" || gagal "hapus $KODE"; fi
systemctl daemon-reload || gagal "daemon-reload"
systemctl reset-failed seneschal.service 2>/dev/null || true

if [ "$copot" = 1 ]; then
  ls=$(systemctl show -P LoadState seneschal.service) || gagal "systemctl show LoadState gagal"
  [ "$ls" = not-found ] || gagal "seneschal.service masih termuat ('$ls')"
  echo "M5b DICOPOT: daemon berhenti, tidak enabled, unit/alarm/kode/helper peer dihapus; /var/lib/seneschal dan token dibiarkan"
  exit 0
fi

# 3) Pulihkan berkas lama lalu status enable/aktif lama (dibaca sebagai data, tak di-source).
for n in seneschal.service seneschal-gagal@.service; do
  [ ! -f "$BAK/$n" ] || cp -a "$BAK/$n" "$U/" || gagal "pulihkan $n"
done
[ ! -d "$BAK/seneschal.service.d" ] || cp -a "$BAK/seneschal.service.d" "$U/" || gagal "pulihkan drop-in"
# Drop-in sementara matriks m4 tak pernah ikut dipulihkan (cadangan lama dari sebelum pengecualian m3).
rm -f "$U/seneschal.service.d/99-matriks.conf"
[ ! -f "$BAK/seneschal-pwa.conf" ] || cp -a "$BAK/seneschal-pwa.conf" "$TMPF/" || gagal "pulihkan tmpfiles PWA"
# Helper peer lama (cadangan m3) dipulihkan atomik; tanpa salinan = belum ada sebelum m3 → tetap terhapus.
if [ -f "$BAK/seneschal-peer" ] && [ ! -L "$BAK/seneschal-peer" ]; then
  cp -a "$BAK/seneschal-peer" "$PEER.pulih" && mv -f "$PEER.pulih" "$PEER" || gagal "pulihkan helper peer $PEER"
fi
case $lama_kode in
ada)
  rm -rf "$KODE.pulih" && cp -a "$BAK/orkestrator" "$KODE.pulih" && rm -rf "$KODE" && mv -T "$KODE.pulih" "$KODE" ||
    gagal "pulihkan kode $KODE"
  # S4 review #114: kode yang dipulihkan = SHA yang tercatat di cadangan (bila kode lama punya berkas SHA).
  if [ -f "$BAK/orkestrator/SHA" ]; then
    cmp -s "$BAK/orkestrator/SHA" "$KODE/SHA" || gagal "kode dipulihkan bukan SHA cadangan"
  fi
  ;;
tidak-ada) rm -rf "$KODE" || gagal "hapus $KODE" ;;
esac
rm -rf "$KODE.lama" || gagal "hapus $KODE.lama"
systemctl daemon-reload || gagal "daemon-reload"
case $lama_file in enabled) systemctl enable seneschal.service || gagal "enable" ;; esac
case $lama_aktif in active | activating | reloading)
  systemctl start seneschal.service || gagal "start versi lama"
  systemctl is-active --quiet seneschal.service || gagal "versi lama tak aktif setelah start"
  ;;
esac
echo "M5b DIPULIHKAN dari $BAK: UnitFileState=$(systemctl show -P UnitFileState seneschal.service)" \
  "ActiveState=$(systemctl show -P ActiveState seneschal.service) (sebelum m3: $lama_file/$lama_aktif; kode: ${lama_kode:-dibiarkan}" \
  "SHA $(cat "$KODE/SHA" 2>/dev/null || echo -))"
