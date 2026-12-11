#!/usr/bin/env node
// `gh` palsu: mencatat argv+stdin ke $FAKE_DIR/catatan.jsonl dan menjawab dari berkas di $FAKE_DIR.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_DIR;
const argv = process.argv.slice(2);
const stdin = argv.includes("-") ? readFileSync(0, "utf8") : "";
appendFileSync(
  join(dir, "catatan.jsonl"),
  `${JSON.stringify({ argv, stdin, env: process.env })}\n`,
);
const baca = (nama, bawaan) =>
  existsSync(join(dir, nama)) ? readFileSync(join(dir, nama), "utf8") : bawaan;
const perintah = argv.slice(0, 2).join(" ");
// Merge hanya dalam bentuk argv tetap `pr merge <n> -R <repo> --merge --match-head-commit <sha>`.
const mergeSah =
  perintah === "pr merge" &&
  argv.length === 8 &&
  argv[3] === "-R" &&
  argv[5] === "--merge" &&
  argv[6] === "--match-head-commit";
if (argv.includes("--admin") || (perintah === "pr merge" && !mergeSah)) {
  console.error("DILARANG: merge/admin");
  process.exit(9);
}
if (perintah === "pr list") process.stdout.write(baca("pr-list.json", "[]"));
else if (perintah === "pr create")
  console.log(baca("pr-url.txt", "https://github.com/pemilik/repo/pull/42"));
else if (perintah === "run list") process.stdout.write(baca("run-list.json", "[]"));
else if (perintah === "run view") process.stdout.write(baca("run-log.txt", ""));
else if (perintah === "pr view") process.stdout.write(baca("pr-view.json", "{}"));
else if (perintah === "pr merge") {
  const kode = Number(baca("merge-kode.txt", "0"));
  if (kode !== 0) process.stderr.write(baca("merge-stderr.txt", "merge ditolak"));
  process.exit(kode);
} else if (argv[0] === "api") {
  // Actions API: `runs-<hal>.json` (daftar run per head_sha) dan `jobs-<run>-<attempt>-<hal>.json`.
  const jalur = argv[argv.length - 1];
  const hal = /[?&]page=([0-9]+)/.exec(jalur)?.[1];
  const job = /\/actions\/runs\/([0-9]+)\/attempts\/([0-9]+)\/jobs\?/.exec(jalur);
  if (job) {
    const kosong = '{"total_count":0,"jobs":[]}';
    process.stdout.write(
      baca("jobs-ulang.json", baca(`jobs-${job[1]}-${job[2]}-${hal}.json`, kosong)),
    );
  } else if (/\/actions\/runs\?head_sha=/.test(jalur)) {
    const kosong = '{"total_count":0,"workflow_runs":[]}';
    process.stdout.write(baca("runs-ulang.json", baca(`runs-${hal}.json`, kosong)));
  } else {
    console.error("jalur api tak dikenal");
    process.exit(2);
  }
} else {
  console.error("perintah tak dikenal");
  process.exit(2);
}
