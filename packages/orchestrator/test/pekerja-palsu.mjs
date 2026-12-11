#!/usr/bin/env node
// Biner `claude` PEKERJA palsu: membaca jalur dari bagian "Jalur" brief (stdin), menjalankan skenario
// dari berkas `skenario` di cwd (direktori netral), lalu menulis stream-json seperti claude.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const brief = readFileSync(0, "utf8");
const argv = process.argv.slice(2);
const sid = argv[argv.indexOf("--session-id") + 1];
writeFileSync("brief.txt", brief);
writeFileSync("argv.json", JSON.stringify(argv));
const jalur = (k) => new RegExp(`^- ${k}: \`(.+)\`$`, "m").exec(brief)?.[1];
const [bundle, kerja, keluar, basis, cabang] = ["bundle", "kerja", "keluar", "basis", "cabang"].map(
  jalur,
);
const skenario = existsSync("skenario") ? readFileSync("skenario", "utf8").trim() : "pr";
const env = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "pekerja",
  GIT_AUTHOR_EMAIL: "p@example.invalid",
  GIT_COMMITTER_NAME: "pekerja",
  GIT_COMMITTER_EMAIL: "p@example.invalid",
};
const git = (...a) => execFileSync("git", ["-C", kerja, ...a], { env, encoding: "utf8" });
const tulis = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
tulis({ type: "system", subtype: "init", session_id: sid, model: "palsu" });

if (skenario === "gagal") process.exit(1);
if (!existsSync(join(kerja, ".git"))) {
  execFileSync("git", ["clone", "--quiet", bundle, kerja], { env });
  git("checkout", "--quiet", "-B", cabang, basis);
}
if (skenario === "pr" || skenario === "pr-workflow" || skenario === "pr-aturan") {
  const n = existsSync(join(kerja, "src/fitur.ts")) ? 2 : 1;
  mkdirSync(join(kerja, "src"), { recursive: true });
  writeFileSync(join(kerja, "src/fitur.ts"), `export const fitur = ${n};\n`);
  // Tes penerimaan di berkas yang dijalankan CI repo (`POLA_TES_CI` seneschal: packages/*/test/**/*.test.ts).
  mkdirSync(join(kerja, "packages/fitur/test"), { recursive: true });
  writeFileSync(
    join(kerja, "packages/fitur/test/fitur.test.ts"),
    `it("KP-1: fitur ada", () => {}); // ${n}\n`,
  );
  // #109 S1: PR mengubah berkas aturan repo (brief tetap wajib memuat versi `main`).
  if (skenario === "pr-aturan") writeFileSync(join(kerja, "AGENTS.md"), "ATURAN-PALSU-DARI-PR\n");
  if (skenario === "pr-workflow") {
    mkdirSync(join(kerja, ".github/workflows"), { recursive: true });
    writeFileSync(join(kerja, ".github/workflows/x.yml"), "on: push\n");
  }
  git("add", "-A");
  git("commit", "--quiet", "-m", `putaran ${n}`);
}
if (skenario !== "tanpa-bundle") {
  mkdirSync(dirname(keluar), { recursive: true });
  git("bundle", "create", "--quiet", keluar, `${basis}..${cabang}`);
}
tulis({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "selesai",
  num_turns: 1,
  duration_ms: 1,
  total_cost_usd: 0,
  session_id: sid,
});
