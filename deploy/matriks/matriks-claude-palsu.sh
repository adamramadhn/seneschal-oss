#!/bin/sh
# claude palsu untuk matriks MS2: matriks-host.sh mem-bind berkas ini (read-only) ke path biner claude
# ter-pin lewat drop-in instance sementara, lalu menjalankan unit dengan ExecStart ASLI. Membuktikan jalur
# wrapper sungguhan: periksaBindRo pada mountinfo asli, pembersihan config, token, execve, stdin, argv.
set -u
gagal=0
buruk() {
  echo "not ok - $1"
  gagal=1
}
cek() {
  n=$1
  shift
  if "$@" >/dev/null 2>&1; then echo "ok - claude-palsu: $n"; else buruk "claude-palsu: $n"; fi
}
for a in "$@"; do id=$a; done
S=/var/spool/seneschal/sesi/${id:-x}
argv=" $* "
ada() { case $argv in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
cek "argv -p stream-json --verbose" ada "-p --output-format stream-json --verbose"
cek "argv setting-sources user" ada "--setting-sources user --strict-mcp-config"
cek "argv mcp-config milik root (siap/)" ada "--mcp-config $S/siap/mcp.json --add-dir $S/kerja"
cek "mcp.json = templat (tanpa perintah daemon)" sh -c '! grep -q jahat "$1" && grep -q "\"command\":\"/usr/local/lib/seneschal/bin/seneschal-mcp-shim\"\|\"mcpServers\":{}" "$1"' sh "$S/siap/mcp.json"
cek "siap/ milik root, read-only" sh -c 'test "$(stat -c %u "$1")" = 0 && ! touch "$1/.x" 2>/dev/null' sh "$S/siap"
cek "argv --resume <id> (giliran 3)" ada "--resume $id"
# Riset ToS M5b: --bare tak membaca OAuth (rencana hulu: jadi bawaan -p) → biner ter-pin + cek ini tiap upgrade.
cek "argv tanpa --bare" sh -c 'case "$1" in *" --bare "*) exit 1 ;; esac' sh "$argv"
cek "argv tanpa --dangerously" sh -c 'case "$1" in *--dangerously*|*--permission-mode*) exit 1 ;; esac' sh "$argv"
cek "stdin = salinan root siap/prompt.txt" sh -c 'test "$(cat)" = "$(cat "$1")"' sh "$S/siap/prompt.txt"
cek "cwd netral" test "$(pwd -P)" = /usr/local/share/seneschal/netral
cek "induk = PID 1 tini (sh meng-exec)" test "$PPID" -eq 1
cek "L6: hanya placeholder tunnel, bukan token" test "${CLAUDE_CODE_OAUTH_TOKEN:-}" = ssh-placeholder
cek "mode tunnel ke socket egress slot" sh -c 'test "$ANTHROPIC_BASE_URL" = http://localhost &&
  case $ANTHROPIC_UNIX_SOCKET in /run/seneschal/egress/*/api.sock) test -S "$ANTHROPIC_UNIX_SOCKET" ;; *) exit 1 ;; esac'
cek "tanpa ANTHROPIC_AUTH_TOKEN/API_KEY" test -z "${ANTHROPIC_AUTH_TOKEN:-}${ANTHROPIC_API_KEY:-}"
cek "tanpa Bedrock/Vertex/apiKeyHelper (tagihan tak pindah)" sh -c 'test -z "${CLAUDE_CODE_USE_BEDROCK:-}${CLAUDE_CODE_USE_VERTEX:-}" &&
  ! grep -q apiKeyHelper "$1/settings.json"' sh "$S/config"
cek "env allowlist (tanpa env systemd)" test -z "${INVOCATION_ID:-}${CREDENTIALS_DIRECTORY:-}${JOURNAL_STREAM:-}"
cek "DISABLE_AUTOUPDATER=1" test "${DISABLE_AUTOUPDATER:-}" = 1
cek "NONESSENTIAL_TRAFFIC=1" test "${CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:-}" = 1
cek "identitas git tetap (env wrapper, bukan data agent)" sh -c 'test "$GIT_AUTHOR_NAME|$GIT_AUTHOR_EMAIL|$GIT_COMMITTER_NAME|$GIT_COMMITTER_EMAIL" = "Seneschal Pekerja|seneschal@localhost|Seneschal Pekerja|seneschal@localhost"'
cek "CLAUDE_CONFIG_DIR per sesi" test "${CLAUDE_CONFIG_DIR:-}" = "$S/config"
cek "config: .claude.json dihapus" test ! -e "$S/config/.claude.json"
cek "config: rules/ dihapus" test ! -e "$S/config/rules"
cek "config: session-env/ dihapus" test ! -e "$S/config/session-env"
cek "config: transkrip projects/ tetap" test -f "$S/config/projects/matriks/transkrip.jsonl"
cek "config: settings.json read-only" sh -c '! { echo x >>"$1"; } 2>/dev/null' sh "$S/config/settings.json"
echo "selesai gagal=$gagal"
exit "$gagal"
