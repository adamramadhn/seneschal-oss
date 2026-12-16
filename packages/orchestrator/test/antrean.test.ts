import { afterAll, describe, expect, it } from "vitest";
import {
  cekPascaMerge,
  checkWajibBawaan,
  EVENT_CI,
  evaluasiCI,
  KODE_CI,
  KODE_METADATA,
  KODE_PASCA_MERGE,
  verifikasiMetadataPR,
} from "../src/index.js";

// Masukan sengaja `any`: tes masukan rusak memberi tipe yang salah.
// biome-ignore lint/suspicious/noExplicitAny: tes masukan rusak
type Apa = any;

const SHA = "a".repeat(40);
const LAIN = "b".repeat(40);
const KETIGA = "c".repeat(40);
const KODE_TERUJI = new Set<string>();
const tanpa = (o: Apa, k: string) => {
  const { [k]: _, ...sisa } = o;
  return sisa;
};
const TIDAK_VALID = { lolos: false, kode: "MASUKAN_TIDAK_VALID" };

const REPO = "adamramadhn/seneschal-oss";
const WF = ".github/workflows/ci.yml";
const job = (o: Apa = {}) => ({
  id: 1,
  name: "test",
  status: "completed",
  conclusion: "success",
  head_sha: SHA,
  run_id: 10,
  run_attempt: 1,
  ...o,
});
const run = (o: Apa = {}) => ({
  id: 10,
  path: WF,
  event: "pull_request",
  run_attempt: 1,
  status: "completed",
  head_sha: SHA,
  repository: { full_name: REPO },
  head_repository: { full_name: REPO },
  head_branch: "seneschal/T-12",
  pull_requests: [prRef()],
  ...o,
});
/** Satu entri `runCI`: run + job attempt terbarunya. */
const rj = (r: Apa = {}, j: Apa[] = [job()]) => ({ run: run(r), job: j });
/** Run kedua (id 11) dengan job-job yang otomatis milik run itu. */
const rj2 = (r: Apa, j: Apa[]) =>
  rj(
    { id: 11, ...r },
    j.map((x) => ({ ...x, run_id: 11 })),
  );
/** Entri `pull_requests[]` run gaya REST. */
function prRef(o: Apa = {}) {
  return { number: 7, base: { ref: "main" }, head: { ref: "seneschal/T-12" }, ...o };
}
const ci = (o: Apa = {}) => ({
  sha: SHA,
  repo: REPO,
  pr: 7,
  task: "T-12",
  wajib: ["test"],
  workflow: [WF, ".github/workflows/lain.yml"],
  run: [rj()],
  waktu: { mulaiMs: 1000, sekarangMs: 1010, batasMs: 100 },
  ...o,
});
const satuJob = (o: Apa) => ci({ run: [rj({}, [job(o)])] });
const habis = { mulaiMs: 1000, sekarangMs: 1100, batasMs: 100 };
const HERMES = ["check (node 22)", "check (node 26)"];
const tunggu = (kode: string) => ({ lolos: false, kode, tunggu: true });
const final = (kode: string) => ({ lolos: false, kode, tunggu: false });
const LOLOS = { lolos: true };

function catat(h: { lolos: boolean; kode?: string }) {
  if (h.kode) KODE_TERUJI.add(h.kode);
  return h;
}

describe("evaluasiCI (§5.2, Actions API M2a3)", () => {
  const berjalan = { status: "in_progress", conclusion: null };
  const hermes = (j: Apa[]) => ci({ wajib: HERMES, run: [rj({}, j)] });
  const tabel: [string, Apa, Apa][] = [
    ["satu wajib sukses", ci(), LOLOS],
    [
      "hermes: kedua wajib sukses (matriks satu run)",
      hermes(HERMES.map((name, i) => job({ id: i + 1, name }))),
      LOLOS,
    ],
    ["hermes: satu wajib hilang", hermes([job({ name: HERMES[0] })]), tunggu("CI_CHECK_HILANG")],
    ["nol run", ci({ run: [] }), tunggu("CI_TANPA_CHECK")],
    ["nol run + batas habis", ci({ run: [], waktu: habis }), final("CI_BATAS_WAKTU")],
    [
      "run sah tanpa job (baru dibuat): run belum selesai didahulukan",
      ci({ run: [rj({ status: "queued" }, [])] }),
      tunggu("CI_MENUNGGU"),
    ],
    ["run sah selesai tanpa job wajib", ci({ run: [rj({}, [])] }), tunggu("CI_CHECK_HILANG")],
    [
      "ekstra non-wajib gagal, wajib sukses",
      ci({
        run: [
          rj({ conclusion: "failure" }, [
            job(),
            job({ id: 2, name: "lint", conclusion: "failure" }),
          ]),
        ],
      }),
      LOLOS,
    ],
    [
      "S54-2: run sah masih berjalan walau job wajib sudah sukses",
      ci({
        run: [rj({ status: "in_progress" }, [job(), job({ id: 2, name: "lain", ...berjalan })])],
      }),
      tunggu("CI_MENUNGGU"),
    ],
    ...["queued", "waiting", "requested", "pending"].map((status): [string, Apa, Apa] => [
      `S54-2: run sah ${status}, job wajib sukses`,
      ci({ run: [rj({ status })] }),
      tunggu("CI_MENUNGGU"),
    ]),
    [
      "S54-2: run sah berjalan + batas habis",
      ci({ run: [rj({ status: "in_progress" })], waktu: habis }),
      final("CI_BATAS_WAKTU"),
    ],
    [
      "S54-2: status run sah tak dikenal",
      ci({ run: [rj({ status: "xyz" })] }),
      final("MASUKAN_TIDAK_VALID"),
    ],
    [
      "S54-2: status run sah huruf besar",
      ci({ run: [rj({ status: "Completed" })] }),
      final("MASUKAN_TIDAK_VALID"),
    ],
    [
      "S54-2: run sah berjalan tetapi job wajib gagal → gagal didahulukan",
      ci({ run: [rj({ status: "in_progress" }, [job({ conclusion: "failure" })])] }),
      final("CI_GAGAL"),
    ],
    ...["in_progress", "queued", "waiting", "requested", "pending"].map(
      (status): [string, Apa, Apa] => [
        status,
        satuJob({ status, conclusion: null }),
        tunggu("CI_MENUNGGU"),
      ],
    ),
    [
      "in_progress + batas habis tepat di batas",
      ci({ run: [rj({}, [job(berjalan)])], waktu: habis }),
      final("CI_BATAS_WAKTU"),
    ],
    [
      "in_progress, 1 ms sebelum batas",
      ci({
        run: [rj({}, [job(berjalan)])],
        waktu: { mulaiMs: 1000, sekarangMs: 1099, batasMs: 100 },
      }),
      tunggu("CI_MENUNGGU"),
    ],
    [
      "wajib hilang + batas habis",
      ci({ run: [rj({}, [job({ name: "lain" })])], waktu: habis }),
      final("CI_BATAS_WAKTU"),
    ],
    ["sukses walau batas habis", ci({ waktu: habis }), LOLOS],
    ["status tak dikenal", satuJob({ status: "aneh" }), final("MASUKAN_TIDAK_VALID")],
    ["completed tanpa kesimpulan", satuJob({ conclusion: null }), final("MASUKAN_TIDAK_VALID")],
    ...["failure", "timed_out", "startup_failure"].map((k): [string, Apa, Apa] => [
      k,
      satuJob({ conclusion: k }),
      final("CI_GAGAL"),
    ]),
    [
      "failure + batas habis tetap CI_GAGAL",
      ci({ run: [rj({}, [job({ conclusion: "failure" })])], waktu: habis }),
      final("CI_GAGAL"),
    ],
    ...["neutral", "skipped", "cancelled", "action_required", "stale", "Success", "baru"].map(
      (k): [string, Apa, Apa] => [k, satuJob({ conclusion: k }), final("CI_TIDAK_SUKSES")],
    ),
    // SHA.
    ["SHA lain pada job wajib", satuJob({ head_sha: LAIN }), final("CI_SHA_SALAH")],
    ["SHA lain pada run", ci({ run: [rj({ head_sha: LAIN })] }), final("CI_SHA_SALAH")],
    [
      "SHA lain pada job non-wajib",
      ci({ run: [rj({}, [job(), job({ id: 2, name: "lint", head_sha: LAIN })])] }),
      final("CI_SHA_SALAH"),
    ],
    [
      "SHA lain pada run asing lain",
      ci({ run: [rj(), rj2({ path: "dynamic/x", event: "dynamic", head_sha: KETIGA }, [])] }),
      final("CI_SHA_SALAH"),
    ],
    ["head_sha huruf besar", satuJob({ head_sha: SHA.toUpperCase() }), final("CI_SHA_SALAH")],
    ["head_sha pendek", satuJob({ head_sha: SHA.slice(0, 7) }), final("CI_SHA_SALAH")],
    // Run asing (pengganti V1 `app.slug`).
    ...(
      [
        ["workflow hanya di branch PR", { path: ".github/workflows/palsu.yml" }],
        ["path beda huruf", { path: ".github/workflows/CI.yml" }],
        ["path dengan @ref", { path: `${WF}@refs/heads/main` }],
        ["path dinamis", { path: "dynamic/github-code-scanning/codeql" }],
        ["event pull_request_target", { event: "pull_request_target" }],
        ["event workflow_dispatch", { event: "workflow_dispatch" }],
        ["event schedule", { event: "schedule" }],
        ["event workflow_run", { event: "workflow_run" }],
        ["repo lain", { repository: { full_name: "orang/seneschal" } }],
        ["head repo fork", { head_repository: { full_name: "orang/seneschal" } }],
        ["head repo terhapus (null)", { head_repository: null }],
        ["repo beda huruf", { repository: { full_name: "AdamRamadhn/seneschal" } }],
      ] as [string, Apa][]
    ).map(([n, r]): [string, Apa, Apa] => [
      `wajib di run asing: ${n}`,
      ci({ run: [rj(r)] }),
      final("CI_CHECK_ASING"),
    ]),
    ["main tanpa workflow", ci({ workflow: [] }), final("CI_CHECK_ASING")],
    [
      "wajib ditiru run asing di samping yang asli",
      ci({ run: [rj(), rj2({ path: ".github/workflows/palsu.yml" }, [job({ id: 2 })])] }),
      final("CI_CHECK_ASING"),
    ],
    [
      "wajib ditiru run asing walau run asing berjalan",
      ci({
        run: [
          rj(),
          rj2({ event: "workflow_dispatch", status: "in_progress" }, [job({ id: 2, ...berjalan })]),
        ],
      }),
      final("CI_CHECK_ASING"),
    ],
    [
      "run asing selesai tanpa nama wajib tak memengaruhi",
      ci({
        run: [
          rj(),
          rj2({ path: "dynamic/x", event: "dynamic" }, [job({ id: 2, name: "Analyze" })]),
        ],
      }),
      LOLOS,
    ],
    [
      "run asing belum selesai: tunggu (bisa menambah job bernama wajib)",
      ci({ run: [rj(), rj2({ path: "dynamic/x", event: "dynamic", status: "queued" }, [])] }),
      tunggu("CI_MENUNGGU"),
    ],
    [
      "run asing belum selesai + batas habis",
      ci({ run: [rj(), rj2({ event: "schedule", status: "in_progress" }, [])], waktu: habis }),
      final("CI_BATAS_WAKTU"),
    ],
    [
      "run asing status tak dikenal",
      ci({ run: [rj(), rj2({ event: "schedule", status: "aneh" }, [])] }),
      final("MASUKAN_TIDAK_VALID"),
    ],
    ["event push dari branch seneschal/<task> sah", ci({ run: [rj({ event: "push" })] }), LOLOS],
    [
      "event push dari main tanpa pull_requests sah",
      ci({ run: [rj({ event: "push", pull_requests: [], head_branch: "main" })] }),
      LOLOS,
    ],
    ...(["fitur/x", "seneschal/T-13", null] as const).map((head_branch): [string, Apa, Apa] => [
      `#57: event push dari branch ${head_branch} → asing`,
      ci({ run: [rj({ event: "push", head_branch })] }),
      final("CI_CHECK_ASING"),
    ]),
    [
      "#57: pull_requests kosong → CI_PR_TAK_TERIKAT (bukan CI_CHECK_ASING)",
      ci({ run: [rj({ pull_requests: [] })] }),
      final("CI_PR_TAK_TERIKAT"),
    ],
    [
      "#57: pull_requests kosong + run asing lain bernama wajib → CI_CHECK_ASING didahulukan",
      ci({
        run: [rj({ pull_requests: [] }), rj2({ event: "schedule" }, [job({ id: 2 })])],
      }),
      final("CI_CHECK_ASING"),
    ],
    [
      "#57: pull_requests kosong + batas habis tetap final",
      ci({ run: [rj({ pull_requests: [] })], waktu: habis }),
      final("CI_PR_TAK_TERIKAT"),
    ],
    [
      "#57: run tak terikat tanpa nama wajib, selesai, tak memengaruhi",
      ci({ run: [rj(), rj2({ pull_requests: [] }, [job({ id: 2, name: "x" })])] }),
      LOLOS,
    ],
    [
      "S54-3: dua PR terdaftar, salah satunya PR ini",
      ci({ run: [rj({ pull_requests: [prRef({ number: 9, base: { ref: "lain" } }), prRef()] })] }),
      LOLOS,
    ],
    ...(
      [
        ["nomor PR lain", { pull_requests: [prRef({ number: 8 })] }],
        ["base bukan main", { pull_requests: [prRef({ base: { ref: "develop" } })] }],
        ["head PR lain", { pull_requests: [prRef({ head: { ref: "seneschal/T-13" } })] }],
        ["head_branch lain", { head_branch: "seneschal/T-13" }],
        ["head_branch null", { head_branch: null }],
        ["head_branch beda huruf", { head_branch: "Seneschal/T-12" }],
      ] as [string, Apa][]
    ).map(([n, r]): [string, Apa, Apa] => [
      `S54-3: run pull_request bukan milik PR ini (${n})`,
      ci({ run: [rj(r)] }),
      final("CI_CHECK_ASING"),
    ]),
    [
      "S54-3: run pull_request PR lain tanpa nama wajib, selesai, tak memengaruhi",
      ci({
        run: [rj(), rj2({ pull_requests: [prRef({ number: 8 })] }, [job({ id: 2, name: "x" })])],
      }),
      LOLOS,
    ],
    // Ganda.
    [
      "dua job bernama wajib dalam satu run",
      ci({ run: [rj({}, [job(), job({ id: 2 })])] }),
      final("CI_CHECK_GANDA"),
    ],
    [
      "dua run sah workflow sama (push + pull_request)",
      ci({ run: [rj(), rj2({ event: "push" }, [job({ id: 2 })])] }),
      final("CI_CHECK_GANDA"),
    ],
    [
      "dua workflow di main dengan job bernama sama: lama gagal, baru sukses",
      ci({
        run: [
          rj({}, [job({ conclusion: "failure" })]),
          rj2({ path: ".github/workflows/lain.yml" }, [job({ id: 2 })]),
        ],
      }),
      final("CI_CHECK_GANDA"),
    ],
    [
      "dua run sah: salah satu masih berjalan",
      ci({ run: [rj(), rj2({}, [job({ id: 2, ...berjalan })])] }),
      final("CI_CHECK_GANDA"),
    ],
    [
      "ganda + batas habis tetap final",
      ci({ run: [rj({}, [job(), job({ id: 2 })])], waktu: habis }),
      final("CI_CHECK_GANDA"),
    ],
    [
      "ganda hermes pada satu dari dua nama",
      hermes([
        job({ name: HERMES[0] }),
        job({ id: 2, name: HERMES[1] }),
        job({ id: 3, name: HERMES[1] }),
      ]),
      final("CI_CHECK_GANDA"),
    ],
    [
      "nama non-wajib ganda tak memengaruhi",
      ci({
        run: [
          rj({}, [
            job(),
            job({ id: 2, name: "lint" }),
            job({ id: 3, name: "lint", conclusion: "failure" }),
          ]),
        ],
      }),
      LOLOS,
    ],
    // Re-run flaky (pengganti V2): hanya attempt terbaru yang diambil klien.
    [
      "re-run: attempt 2 sukses",
      ci({ run: [rj({ run_attempt: 2 }, [job({ id: 5, run_attempt: 2 })])] }),
      LOLOS,
    ],
    [
      "re-run: attempt 2 masih berjalan",
      ci({
        run: [
          rj({ run_attempt: 2, status: "in_progress" }, [
            job({ id: 5, run_attempt: 2, ...berjalan }),
          ]),
        ],
      }),
      tunggu("CI_MENUNGGU"),
    ],
    [
      "re-run: job attempt lama ikut terkirim",
      ci({
        run: [
          rj({ run_attempt: 2 }, [job({ conclusion: "failure" }), job({ id: 5, run_attempt: 2 })]),
        ],
      }),
      final("MASUKAN_TIDAK_VALID"),
    ],
    ["job milik run lain", satuJob({ run_id: 11 }), final("MASUKAN_TIDAK_VALID")],
    // Nama persis.
    ["nama beda huruf", satuJob({ name: "Test" }), tunggu("CI_CHECK_HILANG")],
    ["nama dengan spasi", satuJob({ name: " test" }), tunggu("CI_CHECK_HILANG")],
    [
      "nama hermes dengan spasi akhir",
      hermes([job({ name: "check (node 22) " }), job({ id: 2, name: HERMES[1] })]),
      tunggu("CI_CHECK_HILANG"),
    ],
    // Prioritas.
    [
      "prioritas: gagal di atas menunggu",
      hermes([
        job({ name: HERMES[0], ...berjalan }),
        job({ id: 2, name: HERMES[1], conclusion: "failure" }),
      ]),
      final("CI_GAGAL"),
    ],
    [
      "prioritas: tidak sukses di atas hilang",
      hermes([job({ name: HERMES[1], conclusion: "skipped" })]),
      final("CI_TIDAK_SUKSES"),
    ],
    [
      "prioritas: menunggu di atas hilang",
      hermes([job({ name: HERMES[1], status: "queued", conclusion: null })]),
      tunggu("CI_MENUNGGU"),
    ],
    [
      "prioritas: gagal di atas run asing yang berjalan",
      ci({
        run: [
          rj({}, [job({ conclusion: "failure" })]),
          rj2({ event: "schedule", status: "queued" }, []),
        ],
      }),
      final("CI_GAGAL"),
    ],
  ];
  it.each(tabel)("%s", (_, m, harapan) => {
    expect(catat(evaluasiCI(m))).toEqual(harapan);
  });

  it("konstanta bawaan §5.2", () => {
    expect(EVENT_CI).toEqual(["pull_request", "push"]);
    expect(Object.isFrozen(EVENT_CI)).toBe(true);
    expect(checkWajibBawaan("adamramadhn/seneschal-oss")).toEqual(["test"]);
    expect(checkWajibBawaan("adamramadhn/hermes-client-oss")).toEqual(HERMES);
    expect(checkWajibBawaan("adamramadhn/lain")).toBeUndefined();
    expect(checkWajibBawaan("AdamRamadhn/seneschal")).toBeUndefined();
    expect(checkWajibBawaan("__proto__")).toBeUndefined();
    // Salinan baru: mengubah hasil tidak memengaruhi panggilan berikutnya.
    checkWajibBawaan("adamramadhn/seneschal-oss")?.push("palsu");
    expect(checkWajibBawaan("adamramadhn/seneschal-oss")).toEqual(["test"]);
  });
});

describe("evaluasiCI: masukan rusak → MASUKAN_TIDAK_VALID, tak melempar", () => {
  const getter = job();
  Object.defineProperty(getter, "conclusion", { get: () => "success", enumerable: true });
  const berlubang = [rj()];
  berlubang.length = 2;
  const tanpaRun = (k: string) => ci({ run: [{ run: tanpa(run(), k), job: [job()] }] });
  const tabel: [string, Apa][] = [
    ["null", null],
    ["undefined", undefined],
    ["string", "hijau"],
    ["array", [ci()]],
    ["wajib kosong (hijau hampa)", ci({ wajib: [] })],
    ["wajib ganda", ci({ wajib: ["test", "test"] })],
    ["wajib string kosong", ci({ wajib: [""] })],
    ["wajib bukan array", ci({ wajib: "test" })],
    ["sha pendek", ci({ sha: SHA.slice(0, 12) })],
    ["sha huruf besar", ci({ sha: SHA.toUpperCase() })],
    ["sha bukan string", ci({ sha: 1 })],
    ["repo kosong", ci({ repo: "" })],
    ["repo hilang", tanpa(ci(), "repo")],
    ["pr 0", ci({ pr: 0 })],
    ["pr string", ci({ pr: "7" })],
    ["task tak sah", ci({ task: "T-0" })],
    ["task hilang", tanpa(ci(), "task")],
    ["head_branch angka", ci({ run: [rj({ head_branch: 1 })] })],
    ["pull_requests bukan array", ci({ run: [rj({ pull_requests: prRef() })] })],
    [
      "pull_requests entri tanpa base",
      ci({ run: [rj({ pull_requests: [tanpa(prRef(), "base")] })] }),
    ],
    ["pull_requests nomor string", ci({ run: [rj({ pull_requests: [prRef({ number: "7" })] })] })],
    [
      "pull_requests > 100",
      ci({
        run: [
          rj({ pull_requests: Array.from({ length: 101 }, (_, i) => prRef({ number: i + 1 })) }),
        ],
      }),
    ],
    ["workflow bukan array", ci({ workflow: WF })],
    ["workflow ganda", ci({ workflow: [WF, WF] })],
    ["workflow string kosong", ci({ workflow: [""] })],
    ["run bukan array", ci({ run: { 0: rj() } })],
    ["run berlubang", ci({ run: berlubang })],
    [
      "run terlalu banyak",
      ci({ run: Array.from({ length: 51 }, (_, i) => rj2({ id: 100 + i }, [])) }),
    ],
    [
      "job terlalu banyak",
      ci({
        run: [
          rj(
            {},
            Array.from({ length: 1001 }, (_, i) => job({ id: i + 1, name: `j${i}` })),
          ),
        ],
      }),
    ],
    [
      "job total > 1000 lintas run (tiap run ≤ 1000)",
      ci({
        run: [
          rj(
            {},
            Array.from({ length: 501 }, (_, i) => job({ id: i + 1, name: `j${i}` })),
          ),
          rj2(
            { event: "schedule" },
            Array.from({ length: 500 }, (_, i) => job({ id: 1000 + i, name: `k${i}` })),
          ),
        ],
      }),
    ],
    ["entri null", ci({ run: [null] })],
    ["entri tanpa job", ci({ run: [{ run: run() }] })],
    ["job bukan array", ci({ run: [{ run: run(), job: job() }] })],
    ["run id ganda", ci({ run: [rj(), rj({}, [job({ id: 2, name: "lint" })])] })],
    [
      "job id ganda lintas run",
      ci({ run: [rj(), rj2({ event: "schedule" }, [job({ name: "x" })])] }),
    ],
    ["run id 0", ci({ run: [rj({ id: 0 }, [job({ run_id: 0 })])] })],
    ["run_attempt 0", ci({ run: [rj({ run_attempt: 0 }, [job({ run_attempt: 0 })])] })],
    ["job id pecahan", satuJob({ id: 1.5 })],
    ["job id string", satuJob({ id: "1" })],
    ["conclusion string kosong", satuJob({ conclusion: "" })],
    ["conclusion hilang", ci({ run: [rj({}, [tanpa(job(), "conclusion")])] })],
    ["name bukan string", satuJob({ name: ["test"] })],
    ["status String objek", satuJob({ status: new String("completed") })],
    ["conclusion lewat getter", ci({ run: [rj({}, [getter])] })],
    ["path hilang", tanpaRun("path")],
    ["event hilang", tanpaRun("event")],
    ["head_repository hilang", tanpaRun("head_repository")],
    ["head_branch hilang", tanpaRun("head_branch")],
    ["pull_requests hilang", tanpaRun("pull_requests")],
    ["repository null", ci({ run: [rj({ repository: null })] })],
    ["head_repository tanpa full_name", ci({ run: [rj({ head_repository: {} })] })],
    [
      "prototipe asing berisi conclusion",
      ci({
        run: [
          rj({}, [Object.setPrototypeOf(tanpa(job(), "conclusion"), { conclusion: "success" })]),
        ],
      }),
    ],
    [
      "kunci __proto__ dari JSON tanpa conclusion",
      ci({
        run: [
          rj({}, [
            JSON.parse(
              `{"__proto__":{"conclusion":"success"},"id":1,"name":"test","status":"completed","head_sha":"${SHA}","run_id":10,"run_attempt":1}`,
            ),
          ]),
        ],
      }),
    ],
    ["waktu mundur", ci({ waktu: { mulaiMs: 1000, sekarangMs: 999, batasMs: 100 } })],
    ["batas 0", ci({ waktu: { mulaiMs: 0, sekarangMs: 0, batasMs: 0 } })],
    ["waktu NaN", ci({ waktu: { mulaiMs: Number.NaN, sekarangMs: 0, batasMs: 1 } })],
    ["waktu hilang", ci({ waktu: undefined })],
    [
      "Proxy yang melempar",
      new Proxy(ci(), {
        getOwnPropertyDescriptor: () => {
          throw new Error("x");
        },
      }),
    ],
    ["entri Date", ci({ run: [new Date()] })],
    ["job berprototipe asing", ci({ run: [rj({}, [Object.setPrototypeOf(job(), { x: 1 })])] })],
    ["masukan lengkap berprototipe asing", Object.setPrototypeOf(ci(), { x: 1 })],
    [
      "array tanpa prototipe berfield lengkap",
      Object.setPrototypeOf(Object.assign([], ci()), null),
    ],
  ];
  it.each(tabel)("%s", (_, m) => {
    expect(catat(evaluasiCI(m))).toEqual({ ...TIDAK_VALID, tunggu: false });
  });

  it("objek tanpa prototipe yang sah diterima", () => {
    const np = <T extends object>(x: T) => Object.assign(Object.create(null), x);
    const o = np(ci({ run: [np({ run: np(run()), job: [np(job())] })] }));
    expect(evaluasiCI(o)).toEqual(LOLOS);
  });

  it("pencemaran Object.prototype tak mengisi field yang hilang", () => {
    const proto = Object.prototype as Apa;
    proto.conclusion = "success";
    try {
      expect(evaluasiCI(ci({ run: [rj({}, [tanpa(job(), "conclusion")])] }))).toEqual({
        ...TIDAK_VALID,
        tunggu: false,
      });
    } finally {
      delete proto.conclusion;
    }
  });
});

describe("verifikasiMetadataPR (§5.1 butir 8)", () => {
  const URL7 = "https://github.com/adamramadhn/seneschal-oss/pull/7";
  const meta = (o: Apa = {}) => ({
    number: 7,
    url: URL7,
    state: "OPEN",
    isDraft: false,
    isCrossRepository: false,
    baseRefName: "main",
    headRefName: "seneschal/T-12",
    headRefOid: SHA,
    headRepository: { id: "R_x", name: "seneschal-oss" },
    headRepositoryOwner: { id: "U_x", login: "adamramadhn" },
    ...o,
  });
  const har = (o: Apa = {}) => ({
    repo: "adamramadhn/seneschal-oss",
    task: "T-12",
    pr: 7,
    sha: SHA,
    ...o,
  });
  const gagal = (kode: string) => ({ lolos: false, kode });
  const tabel: [string, Apa, Apa, Apa][] = [
    ["semua cocok", meta(), har(), LOLOS],
    [
      "url repo lain",
      meta({ url: "https://github.com/lain/seneschal/pull/7" }),
      har(),
      gagal("PR_REPO_SALAH"),
    ],
    [
      "url pemilik beda huruf",
      meta({ url: "https://github.com/AdamRamadhn/seneschal/pull/7" }),
      har(),
      gagal("PR_REPO_SALAH"),
    ],
    [
      "url repo berawalan sama",
      meta({ url: "https://github.com/adamramadhn/seneschal-x/pull/7" }),
      har(),
      gagal("PR_REPO_SALAH"),
    ],
    [
      "url http",
      meta({ url: "http://github.com/adamramadhn/seneschal-oss/pull/7" }),
      har(),
      gagal("PR_REPO_SALAH"),
    ],
    ["number beda", meta({ number: 8 }), har(), gagal("PR_NOMOR_SALAH")],
    [
      "url nomor beda",
      meta({ url: "https://github.com/adamramadhn/seneschal-oss/pull/8" }),
      har(),
      gagal("PR_NOMOR_SALAH"),
    ],
    ["url berekor", meta({ url: `${URL7}/files` }), har(), gagal("PR_NOMOR_SALAH")],
    ["nomor Cairn beda", meta(), har({ pr: 8 }), gagal("PR_NOMOR_SALAH")],
    ["isCrossRepository", meta({ isCrossRepository: true }), har(), gagal("PR_LINTAS_REPO")],
    [
      "head milik pemilik lain",
      meta({ headRepositoryOwner: { login: "penyerang" } }),
      har(),
      gagal("PR_LINTAS_REPO"),
    ],
    ["head repo lain", meta({ headRepository: { name: "garpu" } }), har(), gagal("PR_LINTAS_REPO")],
    ["base lain", meta({ baseRefName: "develop" }), har(), gagal("PR_BASE_SALAH")],
    ["base beda huruf", meta({ baseRefName: "Main" }), har(), gagal("PR_BASE_SALAH")],
    ["head task lain", meta({ headRefName: "seneschal/T-13" }), har(), gagal("PR_HEAD_SALAH")],
    ["head huruf besar", meta({ headRefName: "Seneschal/T-12" }), har(), gagal("PR_HEAD_SALAH")],
    ["head nol di depan", meta({ headRefName: "seneschal/T-012" }), har(), gagal("PR_HEAD_SALAH")],
    ["head berspasi", meta({ headRefName: "seneschal/T-12 " }), har(), gagal("PR_HEAD_SALAH")],
    ["head tanpa awalan", meta({ headRefName: "T-12" }), har(), gagal("PR_HEAD_SALAH")],
    ["sha pendek", meta({ headRefOid: SHA.slice(0, 7) }), har(), gagal("PR_SHA_SALAH")],
    ["sha huruf besar", meta({ headRefOid: SHA.toUpperCase() }), har(), gagal("PR_SHA_SALAH")],
    ["sha lain", meta({ headRefOid: LAIN }), har(), gagal("PR_SHA_SALAH")],
    ["CLOSED", meta({ state: "CLOSED" }), har(), gagal("PR_TIDAK_TERBUKA")],
    ["MERGED", meta({ state: "MERGED" }), har(), gagal("PR_TIDAK_TERBUKA")],
    ["open huruf kecil", meta({ state: "open" }), har(), gagal("PR_TIDAK_TERBUKA")],
    ["draft", meta({ isDraft: true }), har(), gagal("PR_DRAFT")],
    // Masukan rusak.
    [
      "task harapan T-01",
      meta({ headRefName: "seneschal/T-01" }),
      har({ task: "T-01" }),
      TIDAK_VALID,
    ],
    ["task harapan T-0", meta(), har({ task: "T-0" }), TIDAK_VALID],
    ["sha harapan pendek", meta(), har({ sha: SHA.slice(0, 7) }), TIDAK_VALID],
    ["sha harapan huruf besar", meta(), har({ sha: SHA.toUpperCase() }), TIDAK_VALID],
    ["pr harapan 0", meta(), har({ pr: 0 }), TIDAK_VALID],
    ["pr harapan string", meta(), har({ pr: "7" }), TIDAK_VALID],
    ["repo harapan tanpa pemilik", meta(), har({ repo: "seneschal" }), TIDAK_VALID],
    ["repo harapan dengan path", meta(), har({ repo: "a/b/c" }), TIDAK_VALID],
    ["headRefOid bukan string", meta({ headRefOid: 123 }), har(), TIDAK_VALID],
    ["isDraft hilang", meta({ isDraft: undefined }), har(), TIDAK_VALID],
    ["isDraft tanpa kunci", tanpa(meta(), "isDraft"), har(), TIDAK_VALID],
    ["headRefOid tanpa kunci", tanpa(meta(), "headRefOid"), har(), TIDAK_VALID],
    ["isCrossRepository string", meta({ isCrossRepository: "false" }), har(), TIDAK_VALID],
    ["number string", meta({ number: "7" }), har(), TIDAK_VALID],
    ["headRepository null", meta({ headRepository: null }), har(), TIDAK_VALID],
    ["headRepositoryOwner tanpa login", meta({ headRepositoryOwner: {} }), har(), TIDAK_VALID],
    ["metadata null", null, har(), TIDAK_VALID],
    ["harapan null", meta(), null, TIDAK_VALID],
    ["metadata array", [meta()], har(), TIDAK_VALID],
    [
      "metadata lengkap berprototipe asing",
      Object.setPrototypeOf(meta(), { x: 1 }),
      har(),
      TIDAK_VALID,
    ],
    [
      "prototipe asing",
      Object.setPrototypeOf(tanpa(meta(), "isDraft"), { isDraft: false }),
      har(),
      TIDAK_VALID,
    ],
    [
      "__proto__ JSON",
      JSON.parse(
        `{"__proto__":{"isDraft":false},${JSON.stringify(meta({ isDraft: undefined })).slice(1)}`,
      ),
      har(),
      TIDAK_VALID,
    ],
  ];
  it.each(tabel)("%s", (_, m, h, harapan) => {
    expect(catat(verifikasiMetadataPR(m, h))).toEqual(harapan);
  });

  it("objek tanpa prototipe yang sah diterima", () => {
    const np = (o: object) => Object.assign(Object.create(null), o);
    expect(verifikasiMetadataPR(np(meta()), np(har()))).toEqual(LOLOS);
  });
});

describe("cekPascaMerge (R4, §5.3)", () => {
  const M = "d".repeat(40);
  const MAIN = LAIN;
  const HEAD = SHA;
  const mm = (parent: Apa, o: Apa = {}) => ({
    mergeSha: M,
    parent,
    mainTerverifikasi: MAIN,
    headLolos: HEAD,
    ...o,
  });
  const gagal = (kode: string) => ({ lolos: false, kode });
  const tabel: [string, Apa, Apa][] = [
    ["^1 main, ^2 head", mm([MAIN, HEAD]), LOLOS],
    ["nol parent", mm([]), gagal("MERGE_BUKAN_MERGE_COMMIT")],
    ["1 parent (squash/rebase)", mm([MAIN]), gagal("MERGE_BUKAN_MERGE_COMMIT")],
    ["1 parent = head (fast-forward)", mm([HEAD]), gagal("MERGE_BUKAN_MERGE_COMMIT")],
    ["3 parent (octopus)", mm([MAIN, HEAD, KETIGA]), gagal("MERGE_BUKAN_MERGE_COMMIT")],
    ["urutan tertukar", mm([HEAD, MAIN]), gagal("MERGE_PARENT_TERTUKAR")],
    ["^1 salah (main bergerak di sela)", mm([KETIGA, HEAD]), gagal("MERGE_PARENT1_SALAH")],
    ["^1 salah, ^2 juga salah", mm([KETIGA, "e".repeat(40)]), gagal("MERGE_PARENT1_SALAH")],
    ["^2 salah (head lain)", mm([MAIN, KETIGA]), gagal("MERGE_PARENT2_SALAH")],
    ["^1 = head, ^2 lain", mm([HEAD, KETIGA]), gagal("MERGE_PARENT1_SALAH")],
    // Masukan rusak.
    ["parent ganda", mm([MAIN, MAIN]), TIDAK_VALID],
    ["parent = merge itu sendiri", mm([MAIN, M]), TIDAK_VALID],
    ["parent pendek", mm([MAIN, HEAD.slice(0, 7)]), TIDAK_VALID],
    ["parent huruf besar", mm([MAIN, HEAD.toUpperCase()]), TIDAK_VALID],
    ["parent bukan array", mm(`${MAIN} ${HEAD}`), TIDAK_VALID],
    ["parent berisi null", mm([MAIN, null]), TIDAK_VALID],
    ["main = head", mm([MAIN, HEAD], { headLolos: MAIN }), TIDAK_VALID],
    ["merge = head", mm([MAIN, HEAD], { mergeSha: HEAD }), TIDAK_VALID],
    ["mergeSha huruf besar", mm([MAIN, HEAD], { mergeSha: M.toUpperCase() }), TIDAK_VALID],
    ["main hilang", mm([MAIN, HEAD], { mainTerverifikasi: undefined }), TIDAK_VALID],
    ["masukan null", null, TIDAK_VALID],
    [
      "Proxy yang melempar",
      new Proxy(mm([MAIN, HEAD]), {
        getPrototypeOf: () => {
          throw new Error("x");
        },
      }),
      TIDAK_VALID,
    ],
  ];
  it.each(tabel)("%s", (_, m, harapan) => {
    expect(catat(cekPascaMerge(m))).toEqual(harapan);
  });
});

afterAll(() => {
  // Setiap kode alasan punya minimal satu baris tes (dijalankan setelah semua tabel di berkas ini).
  const semua = [...KODE_CI, ...KODE_METADATA, ...KODE_PASCA_MERGE];
  for (const k of semua) expect(KODE_TERUJI, k).toContain(k);
  // Sebaliknya: setiap kode yang keluar terdaftar di konstanta KODE_* yang diekspor.
  for (const k of KODE_TERUJI) expect(semua, k).toContain(k);
});
