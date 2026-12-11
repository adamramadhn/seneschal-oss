/*
 * seneschal-peer: pemeriksa peer produksi (J1, J4; deploy/README.md "Pemeriksa peer produksi").
 *
 * Dipasang root 0755 di /usr/local/lib/seneschal/seneschal-peer (tahap m3 M5b, dikompilasi gcc dari
 * checkout ter-verifikasi) dan dijalankan daemon (user seneschal) per koneksi lewat PemeriksaPeerHelper
 * (src/jembatan/peer.ts): socket koneksi di fd 3, tanpa argumen, env kosong, batas waktu 1 dtk dari daemon.
 *
 * Langkah: SO_PEERCRED → uid, pid; SO_PEERPIDFD → pidfd; `Pid:` di /proc/self/fdinfo/<pidfd> = pid (bukan
 * 0/-1: proses sudah mati/di luar namespace); baca /proc/<pid>/cgroup (≤ 4 KiB, O_NOFOLLOW); poll(pidfd,
 * POLLIN, 0) tidak siap (proses masih hidup) dan `Pid:` dibaca ulang tetap sama → isi cgroup terbukti milik
 * proses yang sama dengan SO_PEERCRED (menutup race pid-reuse L5).
 *
 * Keluaran: satu baris JSON {"uid":n,"pid":n,"cgroup":"<isi mentah>"} ke stdout, keluar 0. Isi cgroup di-
 * escape JSON: kutip, backslash, dan byte kontrol (< 0x20, 0x7f) sebagai escape pendek/\u00XX; byte ≥ 0x80
 * juga \u00XX per byte (keluaran selalu ASCII; jalur cgroup non-ASCII tak pernah cocok dengan pola cgroup
 * yang dikonfigurasi). Gagal apa pun → tanpa keluaran, keluar 1. Semua buffer berukuran tetap (tanpa
 * alokasi), setiap nilai kembali diperiksa, tak ada symlink yang diikuti di komponen terakhir.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#ifndef SO_PEERPIDFD
#define SO_PEERPIDFD 77 /* asm-generic (x86_64, aarch64), kernel ≥ 6.5 */
#endif

#define FD_SOKET 3
#define MAKS_CGROUP 4096
#define MAKS_FDINFO 4096
/* Escape terpanjang 6 byte (\u00XX) per byte isi + kepala/ekor JSON. */
#define MAKS_KELUAR (MAKS_CGROUP * 6 + 128)

__attribute__((noreturn)) static void gagal(void) { _exit(1); }

/* Baca berkas /proc ke buf (maks byte); lebih dari maks atau galat → gagal. Mengembalikan panjang. */
static size_t baca_proc(const char *jalur, char *buf, size_t maks) {
  int fd = open(jalur, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NOCTTY);
  if (fd < 0) gagal();
  size_t n = 0;
  for (;;) {
    /* Satu byte cadangan untuk mendeteksi isi yang melebihi batas. */
    if (n > maks) gagal();
    ssize_t r = read(fd, buf + n, maks + 1 - n);
    if (r < 0) {
      if (errno == EINTR) continue;
      gagal();
    }
    if (r == 0) break;
    n += (size_t)r;
  }
  if (n > maks) gagal();
  if (close(fd) != 0) gagal();
  return n;
}

/* `Pid:` dari fdinfo pidfd; tak ada/bukan bilangan → gagal. -1 (mati) dan 0 (namespace lain) dikembalikan. */
static long pid_fdinfo(int pidfd) {
  char jalur[64];
  char buf[MAKS_FDINFO + 2];
  int k = snprintf(jalur, sizeof jalur, "/proc/self/fdinfo/%d", pidfd);
  if (k < 0 || (size_t)k >= sizeof jalur) gagal();
  size_t n = baca_proc(jalur, buf, MAKS_FDINFO);
  buf[n] = '\0';
  if (memchr(buf, '\0', n) != NULL) gagal();
  const char *p = buf;
  while (p != NULL && *p != '\0') {
    if (strncmp(p, "Pid:", 4) == 0) {
      p += 4;
      while (*p == ' ' || *p == '\t') p++;
      errno = 0;
      char *akhir = NULL;
      long v = strtol(p, &akhir, 10);
      if (errno != 0 || akhir == p || (*akhir != '\n' && *akhir != '\0')) gagal();
      return v;
    }
    p = strchr(p, '\n');
    if (p != NULL) p++;
  }
  gagal();
}

/* Tulis seluruh buf ke stdout (tulis parsial diulang). */
static void tulis_semua(const char *buf, size_t n) {
  while (n > 0) {
    ssize_t r = write(STDOUT_FILENO, buf, n);
    if (r < 0) {
      if (errno == EINTR) continue;
      gagal();
    }
    if (r == 0) gagal();
    buf += r;
    n -= (size_t)r;
  }
}

int main(int argc, char **argv) {
  (void)argv;
  if (argc != 1) gagal();

  /* fd 3 wajib socket AF_UNIX. */
  struct stat st;
  if (fstat(FD_SOKET, &st) != 0 || !S_ISSOCK(st.st_mode)) gagal();
  int domain = 0;
  socklen_t len = sizeof domain;
  if (getsockopt(FD_SOKET, SOL_SOCKET, SO_DOMAIN, &domain, &len) != 0 || len != sizeof domain ||
      domain != AF_UNIX)
    gagal();

  struct ucred kred;
  len = sizeof kred;
  if (getsockopt(FD_SOKET, SOL_SOCKET, SO_PEERCRED, &kred, &len) != 0 || len != sizeof kred) gagal();
  if (kred.pid <= 0) gagal();

  int pidfd = -1;
  len = sizeof pidfd;
  if (getsockopt(FD_SOKET, SOL_SOCKET, SO_PEERPIDFD, &pidfd, &len) != 0 || len != sizeof pidfd ||
      pidfd < 0)
    gagal();

  long pid1 = pid_fdinfo(pidfd);
  if (pid1 <= 0 || pid1 != (long)kred.pid) gagal();

  char jalur[PATH_MAX];
#ifdef SENESCHAL_PEER_UJI_CGROUP
  /* HANYA tes vitest (escape JSON, batas ukuran, O_NOFOLLOW): berkas pengganti /proc/<pid>/cgroup. Build
   * produksi (tahap m3) tak pernah mendefinisikannya; tesnya memeriksa baris perintah gcc m3. */
  int k = snprintf(jalur, sizeof jalur, "%s", SENESCHAL_PEER_UJI_CGROUP);
#else
  int k = snprintf(jalur, sizeof jalur, "/proc/%ld/cgroup", pid1);
#endif
  if (k < 0 || (size_t)k >= sizeof jalur) gagal();
  static char cg[MAKS_CGROUP + 1];
  size_t ncg = baca_proc(jalur, cg, MAKS_CGROUP);
  if (ncg == 0) gagal();

  /* Proses masih hidup (pidfd belum siap dibaca) dan pidfd masih menunjuk pid yang sama. */
  struct pollfd pf = {.fd = pidfd, .events = POLLIN, .revents = 0};
  int pr;
  do {
    pr = poll(&pf, 1, 0);
  } while (pr < 0 && errno == EINTR);
  if (pr != 0) gagal();
  if (pid_fdinfo(pidfd) != pid1) gagal();

  static char keluar[MAKS_KELUAR];
  size_t n = 0;
  k = snprintf(keluar, sizeof keluar, "{\"uid\":%u,\"pid\":%ld,\"cgroup\":\"", (unsigned)kred.uid, pid1);
  if (k < 0 || (size_t)k >= sizeof keluar) gagal();
  n = (size_t)k;
  static const char heks[] = "0123456789abcdef";
  for (size_t i = 0; i < ncg; i++) {
    unsigned char c = (unsigned char)cg[i];
    if (n + 6 > sizeof keluar) gagal();
    switch (c) {
    case '"': keluar[n++] = '\\'; keluar[n++] = '"'; break;
    case '\\': keluar[n++] = '\\'; keluar[n++] = '\\'; break;
    case '\n': keluar[n++] = '\\'; keluar[n++] = 'n'; break;
    case '\r': keluar[n++] = '\\'; keluar[n++] = 'r'; break;
    case '\t': keluar[n++] = '\\'; keluar[n++] = 't'; break;
    case '\b': keluar[n++] = '\\'; keluar[n++] = 'b'; break;
    case '\f': keluar[n++] = '\\'; keluar[n++] = 'f'; break;
    default:
      if (c < 0x20 || c >= 0x7f) {
        keluar[n++] = '\\';
        keluar[n++] = 'u';
        keluar[n++] = '0';
        keluar[n++] = '0';
        keluar[n++] = heks[c >> 4];
        keluar[n++] = heks[c & 0xf];
      } else {
        keluar[n++] = (char)c;
      }
    }
  }
  if (n + 3 > sizeof keluar) gagal();
  keluar[n++] = '"';
  keluar[n++] = '}';
  keluar[n++] = '\n';
  tulis_semua(keluar, n);
  return 0;
}
