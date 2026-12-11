#!/usr/bin/env node
// Biner `claude` palsu untuk tes. Skenario = baris pertama stdin (prompt). Mencatat argv, stdin,
// dan kunci env ke `echo.json` di cwd. Tidak ada jaringan, tidak memanggil claude asli.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const stdin = readFileSync(0, "utf8");
// Skenario: baris pertama stdin, atau berkas `skenario` di cwd (alur M5a2: brief dibangun daemon).
const skenario = existsSync("skenario")
  ? readFileSync("skenario", "utf8").trim()
  : stdin.split("\n")[0].trim();
const argv = process.argv.slice(2);
const i = argv.findIndex((a) => a === "--session-id" || a === "--resume");
const sid = i >= 0 ? argv[i + 1] : "";
writeFileSync("pemimpin.pid", String(process.pid));
writeFileSync("echo.json", JSON.stringify({ argv, stdin, env: process.env, cwd: process.cwd() }));

const tulis = (o) => process.stdout.write(`${typeof o === "string" ? o : JSON.stringify(o)}\n`);
const init = (id = sid) =>
  tulis({ type: "system", subtype: "init", session_id: id, model: "palsu" });
const asisten = () =>
  tulis({ type: "assistant", message: { content: [{ type: "text", text: "halo" }] } });
const hasil = (extra = {}) =>
  tulis({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "selesai",
    num_turns: 2,
    duration_ms: 12,
    total_cost_usd: 0.0123,
    session_id: sid,
    ...extra,
  });

switch (skenario) {
  case "sukses":
    init();
    asisten();
    hasil();
    break;
  case "sesi-beda":
    init("11111111-1111-4111-8111-111111111111");
    hasil({ session_id: "11111111-1111-4111-8111-111111111111" });
    break;
  case "tanpa-hasil":
    init();
    asisten();
    break;
  case "json-rusak":
    init();
    tulis("{bukan json");
    tulis("[1,2]");
    hasil();
    break;
  case "baris-raksasa":
    init();
    tulis(`{"type":"assistant","x":"${"a".repeat(1_500_000)}"}`);
    hasil();
    break;
  case "hasil-galat":
    init();
    hasil({ subtype: "error_max_turns", is_error: true, result: "x".repeat(5000) });
    break;
  case "non-nol":
    init();
    process.exitCode = 3;
    break;
  // Riset ToS M5b: rate limit langganan (rate_limit_event); `success` kosong = limit, bukan sukses.
  case "batas-laju":
  case "review-batas-laju":
    init();
    tulis({
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", resetsAt: 1_900_000_000, rateLimitType: "five_hour" },
    });
    hasil({ result: "" });
    break;
  // Review #108 W1: limit + success BERTEKS (tanpa keluaran terstruktur) / limit + is_error exit 0.
  case "batas-laju-teks":
  case "review-batas-laju-teks":
  case "rencana-batas-laju-teks":
    init();
    tulis({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } });
    hasil({ result: "Claude AI usage limit reached|1900000000" });
    break;
  case "batas-laju-galat":
    init();
    tulis({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } });
    hasil({ subtype: "success", is_error: true, result: "limit" });
    break;
  // S1: status tak dikenal ≠ ditolak (tak menutupi KELUAR_NON_NOL).
  case "batas-laju-zzz":
    init();
    tulis({ type: "rate_limit_event", rate_limit_info: { status: "zzz" } });
    process.exitCode = 1;
    break;
  // S2: resetsAt lampau (2020).
  case "review-batas-laju-lampau":
    init();
    tulis({
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", resetsAt: 1_600_000_000 },
    });
    hasil({ result: "" });
    break;
  case "batas-laju-isi":
    init();
    tulis({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } });
    hasil();
    break;
  case "batas-laju-izin":
    init();
    tulis({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning" } });
    hasil({ result: "" });
    break;
  case "batas-laju-akar":
    init();
    tulis({ type: "rate_limit_event", status: "rejected", resetsAt: "bukan-angka" });
    process.exitCode = 1;
    break;
  case "dormir":
  case "bandel": {
    if (skenario === "bandel") process.on("SIGTERM", () => {});
    const cucu = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    writeFileSync("cucu.pid", String(cucu.pid));
    init();
    setInterval(() => {}, 1000);
    break;
  }
  case "yatim":
  case "yatim-bandel":
  case "yatim-handler": {
    // Pemimpin keluar 0, cucu (satu grup, mewarisi stdout) tertinggal. Cucu memasang handler SIGTERM
    // LEBIH DULU, menandai `siap`, baru pemimpin boleh keluar (supaya tes tak bergantung balapan).
    const palsu = `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "PALSU", session_id: sid })}\n`;
    const handler = {
      yatim: "",
      "yatim-bandel": 'process.on("SIGTERM",()=>{});',
      // handler yang menulis result sukses palsu lalu keluar
      "yatim-handler": `process.on("SIGTERM",()=>{process.stdout.write(${JSON.stringify(palsu)});process.exit(0)});`,
    }[skenario];
    const kode = `${handler}setTimeout(()=>process.stdout.write(${JSON.stringify(palsu)}),1000);require("fs").writeFileSync("siap","1");setInterval(()=>{},1000)`;
    const cucu = spawn(process.execPath, ["-e", kode], { stdio: ["ignore", "inherit", "inherit"] });
    cucu.unref();
    writeFileSync("cucu.pid", String(cucu.pid));
    while (!existsSync("siap")) await new Promise((r) => setTimeout(r, 10));
    init();
    if (skenario === "yatim-handler")
      hasil({ subtype: "error_during_execution", is_error: true, result: "ASLI" });
    else hasil({ result: "ASLI" });
    break;
  }
  case "ganda-sebelum":
  case "ganda-sesudah": {
    // Keturunan (satu grup, mewarisi stdout) menulis result PALSU sukses, sebelum atau sesudah result asli
    // pemimpin, dan semuanya terjadi SEBELUM pemimpin keluar. Pemimpin menunggu penanda `siap`.
    const palsu = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "PALSU",
      session_id: sid,
    });
    const kode = `process.stdout.write(${JSON.stringify(`${palsu}\n`)});require("fs").writeFileSync("siap","1")`;
    const mulai = () => {
      spawn(process.execPath, ["-e", kode], { stdio: ["ignore", "inherit", "inherit"] }).unref();
      while (!existsSync("siap")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    };
    init();
    if (skenario === "ganda-sebelum") mulai();
    hasil({ result: "ASLI" });
    if (skenario === "ganda-sesudah") mulai();
    break;
  }
  case "penulis-luar": {
    // Penulis di LUAR grup (`setsid`) yang terus menulis ke stdout warisan sesudah pemimpin keluar 0.
    const kode = `const fs=require("fs");fs.writeFileSync("penulis.pid",String(process.pid));setInterval(()=>fs.writeSync(1,"x\\n"),2)`;
    spawn("setsid", [process.execPath, "-e", kode], {
      stdio: ["ignore", "inherit", "inherit"],
    }).unref();
    while (!existsSync("penulis.pid"))
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    init();
    hasil();
    break;
  }
  case "tanpa-sesi":
    tulis({ type: "system", subtype: "init" });
    hasil({ session_id: undefined });
    break;
  case "sesi-numerik":
    tulis({ type: "system", subtype: "init", session_id: 42 });
    hasil({ session_id: 42 });
    break;
  case "review-aman":
  case "review-perlu":
  case "review-sha-beda":
  case "review-kunci-asing":
  case "review-tidak-konsisten":
  case "review-tanpa-terstruktur":
  case "review-bukan-objek":
  case "review-ganda":
  case "review-gagal-aman":
  case "review-galat-sukses":
  case "review-ubah-head": {
    // Reviewer palsu: SHA dibaca dari baris `head: <sha>` di brief (seperti model membaca brief).
    const sha = /^head: ([0-9a-f]{40})$/m.exec(stdin)?.[1] ?? "";
    const dasar = { putusan: "aman", sha, ringkasan: "ok", temuan: [] };
    const keluaran = {
      "review-aman": dasar,
      "review-perlu": {
        ...dasar,
        putusan: "perlu_perbaikan",
        temuan: [{ kode: "TES_KURANG", tingkat: "wajib", berkas: "a.ts", baris: 3, pesan: "x" }],
      },
      "review-sha-beda": { ...dasar, sha: "f".repeat(40) },
      "review-kunci-asing": { ...dasar, disetujui_pemilik: true },
      "review-tidak-konsisten": {
        ...dasar,
        temuan: [{ kode: "BAHAYA", tingkat: "wajib", berkas: "a.ts", pesan: "x" }],
      },
      "review-bukan-objek": "AMAN DIMERGE",
      "review-ganda": dasar,
      "review-gagal-aman": dasar,
      "review-galat-sukses": dasar,
      "review-ubah-head": dasar,
    }[skenario];
    if (skenario === "review-ubah-head") {
      const clone = argv[argv.indexOf("--add-dir") + 1];
      const git = (...a) =>
        execFileSync("git", ["-C", clone, ...a], {
          env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null" },
        });
      execFileSync("chmod", ["-R", "u+w", clone]);
      git("checkout", "-q", "--detach", "HEAD~1");
    }
    init();
    if (skenario === "review-tanpa-terstruktur") hasil();
    else if (skenario === "review-gagal-aman")
      hasil({
        subtype: "error_max_structured_output_retries",
        is_error: true,
        structured_output: keluaran,
      });
    else if (skenario === "review-galat-sukses")
      hasil({ is_error: true, structured_output: keluaran });
    else hasil({ structured_output: keluaran });
    if (skenario === "review-ganda") hasil({ structured_output: dasar });
    break;
  }
  case "rencana":
  case "rencana-tanpa-terstruktur":
  case "rencana-ubah-head": {
    // Perencana palsu: rencana = JSON di baris `rencana-uji: {...}` brief (tes menanamnya).
    const m = /^rencana-uji: (.*)$/m.exec(stdin);
    const keluaran = m ? JSON.parse(m[1]) : undefined;
    if (skenario === "rencana-ubah-head") {
      const clone = argv[argv.indexOf("--add-dir") + 1];
      execFileSync("chmod", ["-R", "u+w", clone]);
      execFileSync("git", ["-C", clone, "checkout", "-q", "--detach", "HEAD~1"], {
        env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null" },
      });
    }
    init();
    if (skenario === "rencana-tanpa-terstruktur") hasil();
    else hasil({ structured_output: keluaran });
    break;
  }
  case "max-turns":
    init();
    hasil({ subtype: "error_max_turns" });
    break;
  default:
    process.exitCode = 9;
}
