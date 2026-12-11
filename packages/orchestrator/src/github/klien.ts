import { isAbsolute } from "node:path";
import { MAKS_RUN_CI } from "../antrean/ci.js";
import { CABANG_BASE } from "../git/cabang.js";
import { GalatGit, keGalatGit } from "../git/galat.js";
import { jalankanGit, jalankanProses, type KonfigGit } from "../git/jalankan.js";
import { KELAS_TERLARANG } from "../reviewer/skema.js";

export interface PullRequest {
  nomor: number;
  url: string;
}

/** Log CI = teks TAK TEPERCAYA (ditulis kode yang dikendalikan penulis PR); jangan dieksekusi/ditafsir sebagai perintah. */
export interface LogCI {
  runId: number;
  status: string;
  kesimpulan: string | null;
  headSha: string;
  teks: string;
  terpotong: boolean;
  takTepercaya: true;
}

/** Permukaan GitHub alur pekerja. Sengaja TANPA merge/admin: merge hanya lewat `KlienGitHubAntrean`. */
export interface KlienGitHub {
  /** Push fast-forward `refs/karantina/T-n` (mirror) → `seneschal/T-n`. Tanpa force. */
  push(task: string): Promise<void>;
  /**
   * Satu task = satu PR TERBUKA: PR terbuka untuk branch itu dikembalikan, bukan dibuat ulang. PR yang
   * sudah ditutup/merged tidak dipakai ulang: PR baru dibuat (gh menolak bila tak ada commit baru → `GH_GAGAL`).
   */
  bukaPR(task: string, judul: string, isi: string): Promise<PullRequest>;
  /** Log CI run untuk commit `headSha` di branch task (terikat SHA); `null` bila belum ada run. */
  logCI(task: string, headSha: string): Promise<LogCI | null>;
}

/**
 * Permukaan GitHub untuk PROSES ANTREAN (M2a2), terpisah dari `KlienGitHub` (alur pekerja): hanya proses
 * antrean yang menerima objek bertipe ini. Data yang dikembalikan MENTAH; gerbang memvalidasinya.
 */
export interface KlienGitHubAntrean {
  /** Push fast-forward `refs/karantina/T-n` → `seneschal/T-n` (update-merge M2b; sama dengan `KlienGitHub`). */
  push(task: string): Promise<void>;
  /** `gh pr view <n> --json` (field §5.1 butir 8 + `mergeCommit`). */
  metadataPR(nomor: number): Promise<unknown>;
  /**
   * Bukti CI dari Actions API (M2a3; token fine-grained tak punya izin Checks): semua workflow run untuk
   * `head_sha` (semua halaman, ≤ `MAKS_RUN_CI`) dan, per run, SEMUA job attempt terbarunya
   * (`attempts/{run_attempt}/jobs`, semua halaman). Hasil `[{ run, job }]` mentah. Tak lengkap → `GH_GAGAL`.
   */
  runCI(sha: string): Promise<{ run: unknown; job: unknown[] }[]>;
  /**
   * `gh pr merge <n> -R <repo> --merge --match-head-commit <sha>`; tanpa `--admin`, squash, rebase.
   * Penolakan GitHub yang jelas (`RE_MERGE_DITOLAK`) → `MERGE_DITOLAK`; galat lain (batas waktu, jaringan,
   * keluar non-nol tanpa pesan dikenal) → kode lain = TAK PASTI, mungkin sudah merge.
   */
  merge(nomor: number, sha: string): Promise<void>;
}

/** Field `gh pr view --json` untuk gerbang (§5.1 butir 8) dan cek pasca-merge (`mergeCommit.oid`). */
export const FIELD_PR = [
  "number",
  "url",
  "state",
  "isDraft",
  "isCrossRepository",
  "baseRefName",
  "headRefName",
  "headRefOid",
  "headRepository",
  "headRepositoryOwner",
  "mergeCommit",
  "mergedBy",
].join(",");
/** Pesan gh/GitHub yang pasti berarti merge TIDAK terjadi. Selain ini dianggap tak pasti. */
export const RE_MERGE_DITOLAK =
  /head branch was modified|base branch was modified|not mergeable|merge conflict|protected branch|required status check|review is required|rule violations/i;
/** 100 job per halaman × 10 halaman per run. Lebih = jangan evaluasi (fail-closed). */
export const MAKS_HALAMAN_JOB = 10;

export interface KonfigGh {
  /** `pemilik/nama`. */
  repo: string;
  git: KonfigGit;
  mirror: string;
  /** URL remote untuk push (bawaan `https://github.com/<repo>.git`). */
  urlRemote?: string;
  gh?: string;
  /** Titik injeksi env (mis. `GH_TOKEN`, `GH_CONFIG_DIR`); tes tidak memakai token asli. */
  envTambahan?: Readonly<Record<string, string>>;
  batasLogByte?: number;
  batasWaktuMs?: number;
  /**
   * #20: nama/berkas workflow CI (mis. `ci.yml`) untuk `logCI` (`gh run list --workflow`). Tanpa = semua
   * workflow untuk SHA itu; run gagal tetap diutamakan, jadi run sukses workflow lain tak menutupinya.
   */
  workflowCI?: string;
}

/** Run per SHA yang dibaca `logCI` (gh mengurutkan terbaru dulu). Lebih = data tak lengkap → `GH_GAGAL`. */
export const MAKS_RUN_LOG = 20;

const RE_TASK = /^T-[1-9][0-9]{0,8}$/;
const RE_SHA = /^[0-9a-f]{40}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: karakter kontrol memang yang dicari
const RE_KONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: karakter kontrol memang yang dicari
const RE_KONTROL_BADAN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const RE_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const RE_TERLARANG_JUDUL = new RegExp(KELAS_TERLARANG, "u");

export class KlienGh implements KlienGitHub, KlienGitHubAntrean {
  constructor(private readonly c: KonfigGh) {
    if (!RE_REPO.test(c.repo) || !isAbsolute(c.mirror)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
  }

  private async gh(args: string[], o: { stdin?: string; ekorByte?: number } = {}) {
    const { gh = "gh", envTambahan = {}, batasWaktuMs = 60_000 } = this.c;
    const env = {
      PATH: this.c.git.path,
      NO_COLOR: "1",
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      ...envTambahan,
    };
    const h = await jalankanProses(gh, args, env, { batasWaktuMs, batasKeluaranByte: 1 << 20 }, o);
    if (h.kode !== 0) throw new GalatGit("GH_GAGAL", h.stderr);
    return h;
  }

  push(task: string): Promise<void> {
    return this.aman(() => this.dorongan(task));
  }

  bukaPR(task: string, judul: string, isi: string): Promise<PullRequest> {
    return this.aman(() => this.buatPR(task, judul, isi));
  }

  logCI(task: string, headSha: string): Promise<LogCI | null> {
    return this.aman(() => this.ambilLog(task, headSha));
  }

  metadataPR(nomor: number): Promise<unknown> {
    return this.aman(async () => {
      if (!Number.isSafeInteger(nomor) || nomor < 1) throw new GalatGit("ARGUMEN_TIDAK_VALID");
      const h = await this.gh(["pr", "view", String(nomor), "-R", this.c.repo, "--json", FIELD_PR]);
      return json(h.stdout);
    });
  }

  runCI(sha: string): Promise<{ run: unknown; job: unknown[] }[]> {
    return this.aman(async () => {
      if (!RE_SHA.test(sha)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
      const dasar = `repos/${this.c.repo}/actions/runs`;
      const run = await this.semuaHalaman(`${dasar}?head_sha=${sha}`, "workflow_runs", 1);
      if (run.length > MAKS_RUN_CI) throw new GalatGit("GH_GAGAL", "workflow run terlalu banyak");
      const hasil: { run: unknown; job: unknown[] }[] = [];
      for (const r of run) {
        const o = r as Record<string, unknown> | null;
        const [id, attempt] = [o?.id, o?.run_attempt];
        if (![id, attempt].every((n) => Number.isSafeInteger(n) && (n as number) >= 1))
          throw new GalatGit("GH_GAGAL", "workflow run tak valid");
        // Attempt TERBARU yang dilaporkan run (re-run flaky); job attempt lama tak diambil.
        const jalur = `${dasar}/${id}/attempts/${attempt}/jobs`;
        hasil.push({ run: r, job: await this.semuaHalaman(jalur, "jobs", MAKS_HALAMAN_JOB) });
      }
      return hasil;
    });
  }

  /** `gh api` GET per halaman (100) sampai `total_count`; terpotong/berubah/lebih → `GH_GAGAL`. */
  private async semuaHalaman(jalur: string, kunci: string, maksHalaman: number) {
    const semua: unknown[] = [];
    let total: unknown;
    for (let hal = 1; hal <= maksHalaman; hal++) {
      const url = `${jalur}${jalur.includes("?") ? "&" : "?"}per_page=100&page=${hal}`;
      const x = json((await this.gh(["api", "--method", "GET", url])).stdout) as Record<
        string,
        unknown
      >;
      const isi = x?.[kunci];
      const ok = Number.isSafeInteger(x?.total_count) && (hal === 1 || x.total_count === total);
      if (!ok || !Array.isArray(isi)) throw new GalatGit("GH_GAGAL", `halaman ${kunci} tak valid`);
      total = x.total_count;
      semua.push(...isi);
      if (semua.length === total) return semua;
      // Halaman kosong/kurang padahal belum lengkap, atau lebih dari total = data berubah/terpotong.
      if (isi.length < 100 || semua.length > (total as number))
        throw new GalatGit("GH_GAGAL", `${kunci} tak lengkap`);
    }
    throw new GalatGit("GH_GAGAL", `${kunci} melebihi batas halaman`);
  }

  merge(nomor: number, sha: string): Promise<void> {
    return this.aman(async () => {
      if (!Number.isSafeInteger(nomor) || nomor < 1 || !RE_SHA.test(sha))
        throw new GalatGit("ARGUMEN_TIDAK_VALID");
      const argv = ["pr", "merge", String(nomor), "-R", this.c.repo, "--merge"];
      try {
        await this.gh([...argv, "--match-head-commit", sha]);
      } catch (e) {
        if (e instanceof GalatGit && e.kode === "GH_GAGAL" && RE_MERGE_DITOLAK.test(e.detail))
          throw new GalatGit("MERGE_DITOLAK", e.detail);
        throw e;
      }
    });
  }

  private async aman<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw keGalatGit(e);
    }
  }

  private async dorongan(task: string): Promise<void> {
    if (!RE_TASK.test(task)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
    const url = this.c.urlRemote ?? `https://github.com/${this.c.repo}.git`;
    // Tanpa `+`/--force: non-fast-forward ditolak remote.
    const spek = `refs/karantina/${task}:refs/heads/seneschal/${task}`;
    const h = await jalankanGit(this.c.git, ["push", "--quiet", "--", url, spek], {
      gitDir: this.c.mirror,
    });
    if (h.kode === 0) return;
    const ditolak = /rejected|non-fast-forward|fetch first/.test(h.stderr);
    throw new GalatGit(ditolak ? "PUSH_DITOLAK" : "GIT_GAGAL", h.stderr);
  }

  private async buatPR(task: string, judul: string, isi: string): Promise<PullRequest> {
    // Judul: satu baris tanpa karakter kontrol; badan: boleh \n dan \t, tanpa karakter kontrol lain.
    // Judul juga tanpa format/bidi/zero-width/private use (#79 S1: U+202E dulu lolos ke --title).
    if (
      !RE_TASK.test(task) ||
      !judul ||
      judul.length > 256 ||
      RE_KONTROL.test(judul) ||
      RE_TERLARANG_JUDUL.test(judul)
    ) {
      throw new GalatGit("ARGUMEN_TIDAK_VALID");
    }
    if (isi.length > 60_000 || RE_KONTROL_BADAN.test(isi))
      throw new GalatGit("ARGUMEN_TIDAK_VALID");
    const { repo } = this.c;
    const base = CABANG_BASE;
    const head = `seneschal/${task}`;
    // #79 C2: hanya PR dari repo ini sendiri (fork bercabang `seneschal/T-n` tak pernah dipakai) ke base.
    const ada = await this.gh(
      ["pr", "list", "-R", repo, "--head", head, "--state", "open"].concat([
        "--json",
        "number,url,isCrossRepository,baseRefName",
        "--limit",
        String(MAKS_DAFTAR_PR),
      ]),
    );
    // #92 catatan: daftar yang penuh bisa terpotong (PR milik sendiri tak terlihat) → galat, bukan PR baru.
    const milik = parsePR(ada.stdout, base, MAKS_DAFTAR_PR);
    if (milik.length > 1) throw new GalatGit("GH_GAGAL", "lebih dari satu PR terbuka untuk task");
    const [pr] = milik;
    if (pr) return pr;
    const baru = await this.gh(
      [
        "pr",
        "create",
        "-R",
        repo,
        "--base",
        base,
        "--head",
        head,
        `--title=${judul}`,
        "--body-file",
        "-",
      ],
      { stdin: isi },
    );
    const url = baru.stdout.trim().split("\n").pop() ?? "";
    const m = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/([0-9]+)$/.exec(url);
    if (!m) throw new GalatGit("GH_GAGAL", "keluaran pr create tak dikenali");
    return { nomor: Number(m[1]), url };
  }

  private async ambilLog(task: string, headSha: string): Promise<LogCI | null> {
    if (!RE_TASK.test(task) || !RE_SHA.test(headSha)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
    const { repo, batasLogByte = 64 * 1024, workflowCI } = this.c;
    if (workflowCI !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(workflowCI))
      throw new GalatGit("ARGUMEN_TIDAK_VALID");
    const cabang = `seneschal/${task}`;
    const daftar = await this.gh(
      ["run", "list", "-R", repo, "--branch", cabang, "--commit", headSha].concat(
        workflowCI === undefined ? [] : ["--workflow", workflowCI],
        [
          "--limit",
          String(MAKS_RUN_LOG + 1),
          "--json",
          "databaseId,status,conclusion,headSha,headBranch,event,workflowName,workflowDatabaseId",
        ],
      ),
    );
    const semua = parseRun(daftar.stdout);
    if (semua.length > MAKS_RUN_LOG) throw new GalatGit("GH_GAGAL", "run terlalu banyak");
    // #78 catatan: SHA DAN cabang wajib sama; event selain pull_request/push (mis. workflow_dispatch) diabaikan.
    if (semua.some((x) => x.headSha !== headSha || x.headBranch !== cabang))
      throw new GalatGit("GH_GAGAL", "run bukan untuk SHA/cabang yang diminta");
    // Per (workflow, event) hanya run TERBARU: kegagalan lama tak menutupi sukses baru, dan (#93 S1) run
    // push sukses yang lebih baru tak menutupi run pull_request gagal untuk SHA yang sama. Kunci = id
    // workflow (nama bisa sama untuk berkas berbeda); urutan = `databaseId` menurun (bukan urutan gh),
    // id ganda → GH_GAGAL.
    if (new Set(semua.map((x) => x.runId)).size !== semua.length)
      throw new GalatGit("GH_GAGAL", "databaseId run ganda");
    const urut = [...semua].sort((a, b) => b.runId - a.runId);
    const terbaru = new Map<string, (typeof semua)[number]>();
    for (const x of urut) {
      const kunci = `${x.workflowId}:${x.event}`;
      if (EVENT_LOG.has(x.event) && !terbaru.has(kunci)) terbaru.set(kunci, x);
    }
    const kandidat = [...terbaru.values()];
    // #78 S2: urutan pilihan = GAGAL sungguhan (failure/timed_out/startup_failure; log dibutuhkan putaran
    // perbaikan) → masih berjalan → non-sukses lain (cancelled/skipped/neutral/…) → sukses.
    const selesai = (x: (typeof semua)[number]) => x.status === "completed";
    const r =
      kandidat.find((x) => selesai(x) && GAGAL_KERAS.has(x.kesimpulan ?? "")) ??
      kandidat.find((x) => !selesai(x)) ??
      kandidat.find((x) => x.kesimpulan !== "success") ??
      kandidat[0];
    if (!r) return null;
    let teks = "";
    let terpotong = false;
    if (r.status === "completed" && GAGAL_KERAS.has(r.kesimpulan ?? "")) {
      const log = await this.gh(["run", "view", String(r.runId), "-R", repo, "--log-failed"], {
        ekorByte: batasLogByte,
      });
      teks = bersihkanLog(log.stdout);
      terpotong = log.terpotong;
    }
    const { runId, status, kesimpulan } = r;
    return { runId, status, kesimpulan, headSha, teks, terpotong, takTepercaya: true };
  }
}

function json(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    throw new GalatGit("GH_GAGAL", "keluaran bukan JSON");
  }
}

/** Batas `gh pr list` untuk `seneschal/T-n`; keluaran sepanjang ini dianggap mungkin terpotong. */
const MAKS_DAFTAR_PR = 100;

function parsePR(s: string, base: string, maks = Number.POSITIVE_INFINITY): PullRequest[] {
  const a = json(s);
  if (!Array.isArray(a)) throw new GalatGit("GH_GAGAL", "bentuk keluaran tak dikenali");
  if (a.length >= maks) throw new GalatGit("GH_GAGAL", "daftar PR mungkin terpotong");
  const hasil: PullRequest[] = [];
  for (const x of a) {
    const url: unknown = x?.url;
    if (
      !Number.isSafeInteger(x?.number) ||
      typeof url !== "string" ||
      typeof x?.isCrossRepository !== "boolean" ||
      typeof x?.baseRefName !== "string"
    ) {
      throw new GalatGit("GH_GAGAL", "entri PR tak valid");
    }
    if (x.isCrossRepository === false && x.baseRefName === base)
      hasil.push({ nomor: x.number as number, url });
  }
  return hasil;
}

/** Kesimpulan run yang benar-benar gagal (log `--log-failed` bermakna). */
const GAGAL_KERAS = new Set(["failure", "timed_out", "startup_failure"]);
/** Event run yang dinilai CI (§5.2); event lain diabaikan untuk log. */
const EVENT_LOG = new Set(["pull_request", "push"]);

interface RunLog {
  runId: number;
  status: string;
  kesimpulan: string | null;
  headSha: string;
  headBranch: string;
  event: string;
  workflow: string;
  workflowId: number;
}

function parseRun(s: string): RunLog[] {
  const a = json(s);
  if (!Array.isArray(a)) throw new GalatGit("GH_GAGAL", "bentuk keluaran tak dikenali");
  return a.map((x) => {
    const {
      databaseId: runId,
      status,
      conclusion,
      headSha,
      headBranch,
      event,
      workflowName,
      workflowDatabaseId,
    } = x ?? {};
    const teks = (v: unknown, maks = 200) =>
      typeof v === "string" && v.length > 0 && v.length <= maks;
    const ok =
      Number.isSafeInteger(runId) &&
      typeof status === "string" &&
      (conclusion === null || conclusion === "" || typeof conclusion === "string") &&
      /^[0-9a-f]{40}$/.test(headSha) &&
      teks(headBranch, 255) &&
      teks(event, 64) &&
      teks(workflowName) &&
      Number.isSafeInteger(workflowDatabaseId) &&
      workflowDatabaseId > 0;
    if (!ok) throw new GalatGit("GH_GAGAL", "entri run tak valid");
    return {
      runId,
      status,
      kesimpulan: conclusion || null,
      headSha,
      headBranch,
      event,
      workflow: workflowName,
      workflowId: workflowDatabaseId,
    };
  });
}

/** Buang urutan ANSI/OSC dan karakter kontrol (kecuali \n, \t) dari log CI sebelum sampai ke pemanggil. */
export function bersihkanLog(s: string): string {
  return (
    s
      // biome-ignore lint/suspicious/noControlCharactersInRegex: karakter kontrol memang yang dicari
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: karakter kontrol memang yang dicari
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: karakter kontrol memang yang dicari
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
  );
}
