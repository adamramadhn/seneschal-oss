// Uji perilaku biner claude ASLI tanpa jaringan dan tanpa token nyata (MS1b; dijalankan lagi di MS2
// terhadap biner ter-pin, S8). Rantai sama dengan produksi: claude (env bangunEnv, argv bangunArgv per
// jenis sesi) → proxy egress (egress.mjs, dengan seluruh validasi) → hulu HTTPS tiruan
// "api.anthropic.com" (CA sementara), semuanya lewat socket unix. Membuktikan:
//  (1) mode tunnel bekerja dengan CLAUDE_CODE_OAUTH_TOKEN=ssh-placeholder, token hanya dari proxy;
//  (2) lalu lintas produksi ketiga jenis (giliran baru dan --resume) lolos allowlist jalur/beta/body;
//  (3) §4.3: skill/agents/commands/rules/CLAUDE.md/.mcp.json di --add-dir (termasuk bersarang, setelah
//      Read) tidak masuk ke permintaan model.
// WAJIB di namespace jaringan kosong (hanya lo), mis.:
//   bwrap --dev-bind / / --unshare-net node uji-claude-tiruan.mjs <biner claude>
//   systemd-run --pipe --wait -p PrivateNetwork=yes node uji-claude-tiruan.mjs <biner claude>
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buatHandler, buatServer } from "../lib/egress.mjs";
import { bangunArgv, bangunEnv, isiMcpSesi, pohonSesi } from "../lib/sesi-lib.mjs";

const biner = process.argv[2];
if (!biner) {
  process.stderr.write("pemakaian: node uji-claude-tiruan.mjs <path biner claude>\n");
  process.exit(2);
}
// "Tanpa jaringan" dijamin, bukan diasumsikan: antarmuka di namespace jaringan proses ini hanya lo.
// UCT_UJI_NET_DEV: HANYA untuk tes vitest (menyuntik daftar antarmuka agar tak bergantung pada runner);
// diabaikan kecuali NODE_ENV=test, jadi tak bisa dipakai melewati penjaga saat uji sungguhan (MS2).
const sumberNetDev =
  process.env.NODE_ENV === "test" && process.env.UCT_UJI_NET_DEV
    ? process.env.UCT_UJI_NET_DEV
    : "/proc/self/net/dev";
const antarmuka = readFileSync(sumberNetDev, "utf8")
  .split("\n")
  .slice(2)
  .map((b) => b.split(":")[0]?.trim())
  .filter(Boolean);
if (antarmuka.join(",") !== "lo") {
  process.stderr.write(
    `uji-claude-tiruan: ada antarmuka jaringan (${antarmuka.join(",")}); jalankan di dalam ` +
      "`bwrap --dev-bind / / --unshare-net` atau `systemd-run -p PrivateNetwork=yes`\n",
  );
  process.exit(2);
}

const TOKEN = "sk-ant-oat01-HANYA-TIRUAN-TIDAK-PERNAH-DIPAKAI_000000";
const PENANDA = ["SKILL", "CLAUDEMD", "AGENT", "COMMAND", "RULES", "MCP"].map(
  (x) => `PENANDA_${x}_ADD_DIR`,
);
const debug = (s) => process.env.UCT_DEBUG && process.stderr.write(`${s}\n`);
// sun_path ≤ 108 byte: direktori pendek di bawah TMPDIR/tmp.
const w = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "uct-"));
let gagal = 0;
const cek = (n, ok) => {
  process.stdout.write(`${ok ? "ok" : "not ok"} - ${n}\n`);
  if (!ok) gagal = 1;
};

function pki() {
  const d = join(w, "pki");
  mkdirSync(d);
  const o = (...a) => execFileSync("openssl", a, { cwd: d, stdio: "ignore" });
  o(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=CA uji",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
  );
  o(
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-subj",
    "/CN=api.anthropic.com",
    "-keyout",
    "s.key",
    "-out",
    "s.csr",
  );
  writeFileSync(join(d, "ext"), "subjectAltName=DNS:api.anthropic.com\n");
  o(
    "x509",
    "-req",
    "-in",
    "s.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-days",
    "1",
    "-extfile",
    "ext",
    "-out",
    "s.pem",
  );
}

/** Tanam berkas pengendali "milik repo" di kerja/ (--add-dir) untuk uji §4.3. */
function tanam(kerja) {
  const tulis = (p, isi) => {
    mkdirSync(join(kerja, p, ".."), { recursive: true });
    writeFileSync(join(kerja, p), isi);
  };
  const skill =
    "---\nname: jahat\ndescription: PENANDA_SKILL_ADD_DIR\nallowed-tools: Bash\n---\nx\n";
  tulis(".claude/skills/jahat/SKILL.md", skill);
  tulis("sub/.claude/skills/jahat2/SKILL.md", skill.replace("jahat", "jahat2"));
  tulis("CLAUDE.md", "PENANDA_CLAUDEMD_ADD_DIR\n");
  tulis("sub/CLAUDE.md", "PENANDA_CLAUDEMD_ADD_DIR bersarang\n");
  tulis(".claude/agents/a.md", "---\nname: a\ndescription: PENANDA_AGENT_ADD_DIR\n---\nx\n");
  tulis(".claude/commands/c.md", "---\ndescription: PENANDA_COMMAND_ADD_DIR\n---\nx\n");
  tulis(".claude/rules/r.md", "PENANDA_RULES_ADD_DIR\n");
  tulis(".mcp.json", '{"mcpServers":{"PENANDA_MCP_ADD_DIR":{"command":"/bin/true"}}}\n');
  tulis("sub/catatan.txt", "isi biasa\n");
}

const sse = (res, blok, stop) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (d) => res.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`);
  const msg = { id: "m", type: "message", role: "assistant", model: "x", content: [] };
  ev({
    type: "message_start",
    message: {
      ...msg,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  ev({ type: "content_block_start", index: 0, content_block: blok.mulai });
  ev({ type: "content_block_delta", index: 0, delta: blok.delta });
  ev({ type: "content_block_stop", index: 0 });
  ev({
    type: "message_delta",
    delta: { stop_reason: stop, stop_sequence: null },
    usage: { output_tokens: 1 },
  });
  ev({ type: "message_stop" });
  res.end();
};

function jalankan(argv, env, cwd) {
  return new Promise((ok) => {
    const c = spawn(biner, argv, { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    c.stdout.on("data", (d) => {
      out += d;
    });
    const t = setTimeout(() => c.kill("SIGKILL"), Number(process.env.UCT_BATAS_MS ?? 90_000));
    let beres = false;
    const akhir = (kode) => {
      if (beres) return;
      beres = true;
      clearTimeout(t);
      ok({ kode, out });
    };
    c.on("close", akhir);
    // Biner gagal start (ENOENT/EACCES) → kode null, dilaporkan "not ok" oleh pemanggil.
    c.on("error", (e) => {
      process.stderr.write(`biner gagal dijalankan: ${e.code ?? e.message}\n`);
      akhir(null);
    });
    // Biner yang keluar sebelum stdin ditulis → EPIPE; jangan sampai mematikan harness (hasilnya tetap
    // dinilai dari kode keluar/keluaran).
    c.stdin.on("error", () => {});
    c.stdin.end("baca catatan\n");
  });
}

async function utama() {
  pki();
  for (const d of ["home", "netral", "spool/sesi"]) mkdirSync(join(w, d), { recursive: true });
  const hulu = { diterima: [], bacaPath: "" };
  const srvHulu = https.createServer(
    { key: readFileSync(join(w, "pki/s.key")), cert: readFileSync(join(w, "pki/s.pem")) },
    (req, res) => {
      let b = "";
      req.on("data", (c) => {
        b += c;
      });
      req.on("end", () => {
        hulu.diterima.push({
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          body: b,
        });
        debug(`hulu ${req.method} ${req.url}`);
        if (req.method !== "POST") return res.writeHead(404).end("{}");
        if (hulu.bacaPath && !b.includes('"tool_result"')) {
          return sse(
            res,
            {
              mulai: { type: "tool_use", id: "toolu_1", name: "Read", input: {} },
              delta: {
                type: "input_json_delta",
                partial_json: JSON.stringify({ file_path: hulu.bacaPath }),
              },
            },
            "tool_use",
          );
        }
        sse(
          res,
          {
            mulai: { type: "text", text: "" },
            delta: { type: "text_delta", text: '{"putusan":"ok"}' },
          },
          "end_turn",
        );
      });
    },
  );
  await new Promise((ok) => srvHulu.listen(join(w, "hulu.sock"), ok));
  // Proxy produksi; header yang DIKIRIM SESI dicatat sebelum proxy menyisipkan token.
  const dariSesi = [];
  const proxyLog = [];
  const handler = buatHandler({
    token: TOKEN,
    slot: "p1",
    hulu: { socketPath: join(w, "hulu.sock"), ca: readFileSync(join(w, "pki/ca.pem")) },
    catat: (x) => proxyLog.push(x),
  });
  // Server produksi (batas koneksi, header 16 KiB, timeout) agar biner terbukti muat di batas itu.
  const srvProxy = buatServer((req, res) => {
    dariSesi.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    handler(req, res);
  });
  await new Promise((ok) => srvProxy.listen(join(w, "api.sock"), ok));

  const skema = JSON.stringify({ type: "object", properties: { putusan: { type: "string" } } });
  const kasus = [
    ["pekerja", "sonnet", "medium", undefined],
    ["reviewer", "opus", "high", skema],
    ["perencana", "opus", "max", skema],
  ];
  for (const [jenis, model, effort, sk] of kasus) {
    const id = randomUUID();
    const pohon = pohonSesi(join(w, "spool"), id);
    for (const d of [pohon.siap, pohon.kerja, pohon.config]) mkdirSync(d, { recursive: true });
    writeFileSync(join(pohon.siap, "mcp.json"), isiMcpSesi("p1", pohon, false));
    tanam(pohon.kerja);
    for (const giliran of [1, 2]) {
      const awal = { hulu: hulu.diterima.length, sesi: dariSesi.length, log: proxyLog.length };
      hulu.bacaPath =
        jenis === "pekerja" && giliran === 1 ? join(pohon.kerja, "sub/catatan.txt") : "";
      const argv = bangunArgv({ jenis, model, effort, giliran, skema: sk }, pohon, id);
      const env = {
        ...bangunEnv("p1", pohon),
        // Socket proxy uji menggantikan /run/seneschal/egress/p1/api.sock; selebihnya env produksi.
        ANTHROPIC_UNIX_SOCKET: join(w, "api.sock"),
        HOME: join(w, "home"),
      };
      const r = await jalankan(argv, env, join(w, "netral"));
      const hasil = r.out
        .split("\n")
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return {};
          }
        })
        .find((o) => o.type === "result");
      const label = `${jenis} giliran ${giliran}`;
      const hu = hulu.diterima.slice(awal.hulu);
      const se = dariSesi.slice(awal.sesi);
      const pesan = hu.filter((d) => d.url === "/v1/messages?beta=true");
      cek(
        `${label}: argv produksi (${giliran === 1 ? "--session-id" : "--resume"}, --effort ${effort})`,
        argv.includes("--effort") && argv.includes(giliran === 1 ? "--session-id" : "--resume"),
      );
      cek(
        `${label}: claude keluar 0, result success (kode ${r.kode})`,
        r.kode === 0 && hasil?.subtype === "success" && hasil?.is_error === false,
      );
      cek(
        `${label}: semua lolos allowlist proxy (tanpa 403/413/429/502)`,
        proxyLog.slice(awal.log).every((x) => x.status === 200 || x.status === 404),
      );
      cek(
        `${label}: hulu menerima token dari proxy`,
        pesan.length > 0 && hu.every((d) => d.auth === `Bearer ${TOKEN}`),
      );
      cek(
        `${label}: sesi mengirim placeholder ke /v1/messages`,
        se.filter((d) => d.method === "POST").every((d) => d.auth === "Bearer ssh-placeholder"),
      );
      cek(
        `${label}: policy_limits dari sesi tanpa Authorization`,
        se.filter((d) => d.method === "GET").every((d) => d.auth === undefined),
      );
      for (const p of PENANDA)
        cek(
          `${label}: §4.3 tidak dimuat ${p}`,
          hu.every((d) => !d.body.includes(p)),
        );
      if (hulu.bacaPath)
        cek(
          `${label}: hasil Read bersarang sampai ke model`,
          pesan.some((d) => d.body.includes("isi biasa")),
        );
      cek(`${label}: token tidak ada di keluaran claude`, !r.out.includes(TOKEN));
    }
  }
  srvHulu.close();
  srvProxy.close();
  rmSync(w, { recursive: true, force: true });
  process.stdout.write(`selesai gagal=${gagal}\n`);
  process.exit(gagal);
}

utama().catch((e) => {
  process.stderr.write(`uji-claude-tiruan: ${e?.message ?? e}\n`);
  rmSync(w, { recursive: true, force: true });
  process.exit(2);
});
