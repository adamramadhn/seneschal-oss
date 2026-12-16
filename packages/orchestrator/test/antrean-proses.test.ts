import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUTIR_GERBANG,
  type ButirGerbang,
  GalatCairn,
  type Gerbang,
  gerbangBawaan,
  type ItemAntrean,
  type KlienAntrean,
  KlienCairnHttp,
  type KonfigProses,
  konfigGit,
  langkahAntrean,
  mirrorGit,
  type Pemeriksa,
  pemeriksaReviewer,
  rekonsiliasiAntrean,
  verifikasiMetadataPR,
} from "../src/index.js";
import { commit, dirBaru, g } from "./git/helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: palsu
type Apa = any;

const REPO = "adamramadhn/seneschal-oss";
const HEAD = "a".repeat(40);
const MAIN = "b".repeat(40);
const MERGE = "c".repeat(40);
const LAIN = "d".repeat(40);
const BASIS = "e".repeat(40);
const UM = "f".repeat(40);
const T0 = Date.parse("2026-12-06T10:00:00Z");

const lolosSemua = (ganti: Partial<Record<ButirGerbang, Pemeriksa>> = {}): Gerbang =>
  ({
    ...Object.fromEntries(BUTIR_GERBANG.map((b) => [b, () => ({ lolos: true })])),
    ...ganti,
  }) as Gerbang;

function dunia(o: Apa = {}) {
  const log: string[] = [];
  const s = {
    items: (o.items ?? [
      { task: "T-12", repo: REPO, status: "ready", urutan: 1, diperbarui: "2026-12-06T09:00:00Z" },
    ]) as ItemAntrean[],
    sekarang: T0,
    kunciSibuk: false,
    kunciHilang: false,
    /** Perpanjang ke-n (1-based) dan sesudahnya gagal (lease habis di tengah langkah, M5a3). */
    kunciHilangDari: Number.POSITIVE_INFINITY,
    perpanjangKe: 0,
    lepasGagal: false,
    tolak: {} as Record<string, boolean>,
    merged: false,
    mergeGagal: false,
    mergeTetapMerged: false,
    leluhur: true,
    parent: [MAIN, HEAD],
    boleh: [true] as boolean[],
    alarm: [] as Apa[],
    transisi: [] as Apa[],
    harapan: { pr: 7, sha: HEAD } as Apa,
    runCIGagal: false,
    workflowGagal: false,
    workflowDari: "",
    mergeDitolak: false,
    diMain: true,
    base: "main",
    main: MAIN,
    ujungTerakhir: "",
    headKini: HEAD,
    parentHead: [BASIS] as string[],
    catatan: null as Apa,
    hasilUM: { hasil: "bersih", sha: UM } as Apa,
    pushGagal: false,
    catatanMerge: null as Apa,
    mergedBy: "seneschal-bot",
    treeMerge: "2".repeat(40),
    treeHarap: "2".repeat(40) as string | null,
    ...o,
  };
  const cairn: KlienAntrean = {
    daftar: async () => s.items.map((i: ItemAntrean) => ({ ...i })),
    ambilKunci: async (repo) => {
      log.push("kunci");
      return s.kunciSibuk ? null : { repo, token: "tok" };
    },
    perpanjangKunci: async () => {
      log.push("perpanjang");
      s.perpanjangKe++;
      if (s.kunciHilang || s.perpanjangKe >= s.kunciHilangDari)
        throw new GalatCairn(409, "KONFLIK");
    },
    lepasKunci: async () => {
      log.push("lepas");
      if (s.lepasGagal) throw new GalatCairn(500, "INTERNAL");
    },
    transisi: async (task, t, idem) => {
      log.push(`transisi:${t.status}`);
      s.transisi.push({ task, t, idem });
      if (s.tolak[t.status]) throw new GalatCairn(409, "GERBANG");
      const i = s.items.find((x: ItemAntrean) => x.task === task) as ItemAntrean;
      i.status = t.status;
      i.diperbarui = new Date(s.sekarang).toISOString();
    },
    enqueue: async () => {},
  };
  const metadata = () => ({
    number: 7,
    url: `https://github.com/${REPO}/pull/7`,
    state: s.merged ? "MERGED" : "OPEN",
    isDraft: false,
    isCrossRepository: false,
    baseRefName: s.merged ? s.base : "main",
    headRefName: "seneschal/T-12",
    headRefOid: s.headKini,
    headRepository: { name: "seneschal-oss" },
    headRepositoryOwner: { login: "adamramadhn" },
    mergedBy: s.merged ? { login: s.mergedBy } : null,
    mergeCommit: s.merged ? { oid: MERGE } : null,
  });
  const k: KonfigProses = {
    repo: REPO,
    holder: "uji",
    wajib: ["test"],
    batasTungguMs: 60_000,
    batasPemeriksaMs: 200,
    cairn,
    github: {
      push: async (task) => {
        log.push(`push:${task}`);
        if (s.pushGagal) throw new Error("PUSH_DITOLAK");
      },
      metadataPR: async () => metadata(),
      // CI harus untuk head yang dievaluasi (X, atau M sesudah update-merge).
      runCI: async (sha) => {
        if (s.runCIGagal) throw new Error("GH_GAGAL");
        if (sha !== s.headKini) throw new Error(`runCI untuk SHA salah: ${sha}`);
        return [];
      },
      merge: async (pr, sha) => {
        log.push(`merge:${pr}:${sha}`);
        if (s.mergeGagal) {
          if (s.mergeTetapMerged) s.merged = true;
          throw Object.assign(new Error("x"), {
            kode: s.mergeDitolak ? "MERGE_DITOLAK" : "GH_GAGAL",
          });
        }
        s.merged = true;
      },
    },
    mirror: {
      segarkanMain: async () => {
        s.ujungTerakhir = s.merged ? MERGE : s.main;
        return s.ujungTerakhir;
      },
      // Argumen kedua diperiksa (review #33): basis = (main, head); S1 = (mergeSha, ujung SESUDAH merge).
      leluhur: async (a, b) => {
        log.push(a === MERGE ? "leluhur:merge" : "leluhur:basis");
        if (a === MERGE) return b === s.ujungTerakhir && s.diMain;
        return a === s.main && b === s.headKini && s.leluhur;
      },
      parent: async (sha) => {
        if (sha === MERGE) return s.parent;
        if (sha === s.headKini) return s.parentHead;
        throw new Error(`parent untuk SHA tak dikenal: ${sha}`);
      },
      kembalikanUpdateMerge: async (task, m, x) => {
        log.push(`kembalikan:${task}:${m}:${x}`);
      },
      updateMerge: async (task, x, main) => {
        log.push(`update-merge:${task}:${x}:${main}`);
        if (s.hasilUM === "lempar") throw new Error("git");
        return s.hasilUM;
      },
      // Workflow dibaca dari ujung `main` yang sama dengan hasil `segarkanMain` langkah ini.
      workflowMain: async (main) => {
        s.workflowDari = main;
        if (s.workflowGagal) throw new Error("GIT_GAGAL");
        return [".github/workflows/ci.yml"];
      },
      tree: async (sha) => (sha === MERGE ? s.treeMerge : "1".repeat(40)),
      mergeTree: async () => s.treeHarap,
    },
    catatan: {
      catatMerge: async (task, c) => {
        log.push(`catat-merge:${task}`);
        s.catatanMerge = c;
      },
      merge: async () => s.catatanMerge,
      terakhir: async () => s.catatan,
      catat: async (task, c) => {
        log.push(`catat:${task}:${c.sha}`);
        s.catatan = c;
        s.headKini = c.sha;
      },
    },
    alarm: { kirim: async (a) => void s.alarm.push(a) },
    jeda: {
      bolehMerge: () =>
        s.boleh.length > 1 ? (s.boleh.shift() as boolean) : (s.boleh[0] as boolean),
    },
    harapan: { harapan: async () => s.harapan },
    gerbang: o.gerbang ?? lolosSemua(),
    jam: () => s.sekarang,
  };
  return { s, k, log, merges: () => log.filter((l) => l.startsWith("merge:")) };
}

describe("langkahAntrean: alur", () => {
  it("sukses: kunci → ci → gerbang → perpanjang → merge → cek ^1/^2 → merged → lepas", async () => {
    const d = dunia();
    expect(await langkahAntrean(d.k)).toEqual({ aksi: "merged", task: "T-12", mergeSha: MERGE });
    expect(d.log).toEqual([
      "kunci",
      "transisi:ci",
      "leluhur:basis",
      "perpanjang",
      "catat-merge:T-12",
      `merge:7:${HEAD}`,
      "leluhur:merge",
      "perpanjang",
      "transisi:merged",
      "lepas",
    ]);
    const merged = d.s.transisi.at(-1);
    expect(merged.idem).toBe(`merged:T-12:${HEAD}`);
    expect(merged.t).toMatchObject({
      status: "merged",
      token: "tok",
      head_sha: HEAD,
      merge_sha: MERGE,
    });
    expect(d.s.alarm).toEqual([]);
  });

  it("M2a3: gerbang ci menerima runCI head + workflow dari ujung main yang sama", async () => {
    let f: Apa;
    const d = dunia({
      gerbang: lolosSemua({
        ci: (x) => {
          f = x;
          return { lolos: true };
        },
      }),
    });
    await langkahAntrean(d.k);
    expect(d.s.workflowDari).toBe(MAIN);
    expect(f).toMatchObject({ runCI: [], workflow: [".github/workflows/ci.yml"], ujungMain: MAIN });
    expect(f).not.toHaveProperty("aplikasi");
    expect(f).not.toHaveProperty("checkRuns");
  });

  it("idempoten: dipanggil dua kali → merge sekali, langkah kedua kosong", async () => {
    const d = dunia();
    await langkahAntrean(d.k);
    expect(await langkahAntrean(d.k)).toEqual({ aksi: "kosong" });
    expect(d.merges()).toHaveLength(1);
  });

  it("crash sesudah gh merge sebelum `merged`: PR sudah MERGED tanpa catatan merge → W1 gagal sebelum gerbang, tidak merge lagi (S2)", async () => {
    const d = dunia({
      merged: true,
      items: [
        { task: "T-12", repo: REPO, status: "ci", urutan: 1, diperbarui: "2026-12-06T09:59:00Z" },
      ],
      gerbang: lolosSemua({
        metadata: (f) =>
          verifikasiMetadataPR(f.metadata as Apa, {
            repo: f.repo,
            task: f.task,
            pr: f.pr,
            sha: f.sha,
          }),
      }),
    });
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "MERGED_TANPA_ANTREAN",
      pascaMerge: true,
    });
    expect(d.merges()).toEqual([]);
    expect(d.s.alarm).toHaveLength(1);
  });

  it("memilih item `ci` lebih dulu, lalu `ready` urutan terkecil; repo lain/waiting/halted diabaikan", async () => {
    const it_ = (task: string, status: string, urutan: number, repo = REPO) =>
      ({ task, repo, status, urutan, diperbarui: "2026-12-06T09:00:00Z" }) as ItemAntrean;
    const d = dunia({
      items: [
        it_("T-1", "ready", 5),
        it_("T-2", "ready", 2),
        it_("T-3", "waiting", 1),
        it_("T-4", "ci", 9, "lain/repo"),
      ],
      harapan: null,
    });
    expect(await langkahAntrean(d.k)).toMatchObject({ task: "T-2" });
    const d2 = dunia({ items: [it_("T-1", "ready", 1), it_("T-5", "ci", 7)], harapan: null });
    expect(await langkahAntrean(d2.k)).toMatchObject({ task: "T-5" });
    expect(await langkahAntrean(dunia({ items: [it_("T-3", "halted", 1)] }).k)).toEqual({
      aksi: "kosong",
    });
  });
});

describe("langkahAntrean: tidak merge", () => {
  const tabel: [string, Apa, Apa][] = [
    ["jeda aktif", { boleh: [false] }, { aksi: "dijeda" }],
    ["jeda diaktifkan di sela gerbang dan merge", { boleh: [true, false] }, { aksi: "dijeda" }],
    ["kunci sibuk", { kunciSibuk: true }, { aksi: "kunci_sibuk" }],
    ["harapan daemon tak ada", { harapan: null }, { aksi: "halted", kode: "HARAPAN_TIDAK_ADA" }],
    [
      "harapan sha rusak",
      { harapan: { pr: 7, sha: "abc" } },
      { aksi: "halted", kode: "HARAPAN_TIDAK_ADA" },
    ],
    [
      "head di Cairn (MC2) beda dari catatan daemon",
      {
        items: [
          { task: "T-12", repo: REPO, status: "ready", urutan: 1, diperbarui: "x", head_sha: LAIN },
        ],
      },
      { aksi: "halted", kode: "HARAPAN_BEDA_CAIRN" },
    ],
    [
      "fakta GitHub gagal (run/job Actions terpotong)",
      { runCIGagal: true },
      { aksi: "menunggu", kode: "FAKTA_GAGAL" },
    ],
    [
      "workflow main di mirror gagal dibaca",
      { workflowGagal: true },
      { aksi: "menunggu", kode: "FAKTA_GAGAL" },
    ],
    [
      "basis bergerak, head sudah update-merge dari X → rantai (R5)",
      {
        leluhur: false,
        catatan: { sha: UM, dariHead: HEAD, main: LAIN, bersih: true, dibuatMs: T0 },
        headKini: UM,
      },
      { aksi: "halted", kode: "RANTAI_UPDATE_MERGE" },
    ],
    ["kunci hilang sebelum merge", { kunciHilang: true }, { aksi: "galat", kode: "KUNCI_HILANG" }],
    [
      "transisi ci ditolak Cairn",
      { tolak: { ci: true } },
      { aksi: "galat", kode: "CI_DITOLAK_CAIRN" },
    ],
  ];
  it.each(tabel)("%s", async (_, o, harapan) => {
    const d = dunia(o);
    expect(await langkahAntrean(d.k)).toMatchObject(harapan);
    expect(d.merges()).toEqual([]);
    if (harapan.aksi !== "kunci_sibuk" && harapan.aksi !== "dijeda")
      expect(d.log.at(-1)).toBe("lepas");
  });

  it("jeda mengembalikan bukan boolean = terjeda", async () => {
    const d = dunia();
    d.k.jeda = { bolehMerge: () => undefined as Apa };
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "dijeda" });
    expect(d.merges()).toEqual([]);
  });

  it("jeda melempar = terjeda (fail-closed)", async () => {
    const d = dunia();
    d.k.jeda = {
      bolehMerge: () => {
        throw new Error("berkas jeda rusak");
      },
    };
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "dijeda" });
    expect(d.log).toEqual([]);
  });

  it("gerbang bawaan (default-deny) → halted + alarm, tidak merge", async () => {
    const d = dunia({ gerbang: gerbangBawaan() });
    expect(await langkahAntrean(d.k)).toEqual({
      aksi: "halted",
      task: "T-12",
      kode: "approval:GERBANG_BELUM_ADA",
      pascaMerge: false,
    });
    expect(d.merges()).toEqual([]);
    expect(d.s.alarm).toEqual([
      { repo: REPO, task: "T-12", kode: "approval:GERBANG_BELUM_ADA", pascaMerge: false },
    ]);
    expect(d.s.transisi.at(-1).t).toMatchObject({ status: "halted", token: "tok" });
  });

  it.each([
    [
      "gagal",
      () => ({ lolos: false, kode: "SENSITIF_TANPA_APPROVAL" }),
      "sensitif:SENSITIF_TANPA_APPROVAL",
    ],
    [
      "melempar",
      () => {
        throw new Error("x");
      },
      "sensitif:PEMERIKSA_GALAT",
    ],
    ["tak pernah selesai", () => new Promise(() => {}), "sensitif:PEMERIKSA_BATAS_WAKTU"],
  ] as [string, Pemeriksa, string][])("satu pemeriksa %s → halted", async (_, p, kode) => {
    const d = dunia({ gerbang: lolosSemua({ sensitif: p }) });
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "halted", kode });
    expect(d.merges()).toEqual([]);
    expect(d.log.at(-1)).toBe("lepas");
  });

  it("CI menunggu → menunggu (item tetap ci); lewat batas tunggu → halted", async () => {
    const ci = () => ({ lolos: false, kode: "CI_MENUNGGU", tunggu: true }) as const;
    const d = dunia({ gerbang: lolosSemua({ ci }) });
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "menunggu", kode: "ci:CI_MENUNGGU" });
    expect(d.s.items[0]?.status).toBe("ci");
    d.s.sekarang += 60_000;
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "halted", kode: "ci:CI_MENUNGGU" });
    expect(d.merges()).toEqual([]);
  });

  it("approval dicabut di sela pemeriksaan dan merge → halted, tidak merge (cek ulang butir 1)", async () => {
    let n = 0;
    const d = dunia({
      gerbang: lolosSemua({
        approval: () => (n++ === 0 ? { lolos: true } : { lolos: false, kode: "DICABUT" }),
      }),
    });
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "APPROVAL_BERUBAH",
      pascaMerge: false,
    });
    expect(d.merges()).toEqual([]);
  });

  it("gh pr merge ditolak (head berubah, --match-head-commit) dan PR masih OPEN → halted + alarm", async () => {
    const d = dunia({ mergeGagal: true, mergeDitolak: true });
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "MERGE_GAGAL",
      pascaMerge: false,
    });
    expect(d.merges()).toHaveLength(1);
    expect(d.s.alarm).toHaveLength(1);
  });
});

describe("langkahAntrean: sesudah merge", () => {
  it("data janggal: mergeCommit ada tapi state bukan MERGED → halted, tidak merged", async () => {
    const d = dunia();
    const asli = d.k.github.metadataPR;
    d.k.github.metadataPR = async (n) => ({ ...((await asli(n)) as object), state: "OPEN" });
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "MERGE_TAK_TERKONFIRMASI",
      pascaMerge: true,
    });
    expect(d.log).not.toContain("transisi:merged");
  });

  it("gh gagal tapi GitHub sudah merge → lanjut cek pasca-merge → merged", async () => {
    const d = dunia({ mergeGagal: true, mergeTetapMerged: true });
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "merged", mergeSha: MERGE });
  });

  it.each([
    ["^1 salah (main bergerak di sela)", { parent: [LAIN, HEAD] }, "MERGE_PARENT1_SALAH"],
    ["^2 salah", { parent: [MAIN, LAIN] }, "MERGE_PARENT2_SALAH"],
    ["squash/rebase (1 parent)", { parent: [MAIN] }, "MERGE_BUKAN_MERGE_COMMIT"],
  ])("%s → halted + alarm, tidak merged", async (_, o, kode) => {
    const d = dunia(o);
    expect(await langkahAntrean(d.k)).toEqual({
      aksi: "halted",
      task: "T-12",
      kode,
      pascaMerge: true,
    });
    expect(d.s.alarm).toEqual([{ repo: REPO, task: "T-12", kode, pascaMerge: true }]);
    expect(d.log).not.toContain("transisi:merged");
    expect(d.s.transisi.at(-1).t).toMatchObject({ status: "halted", alasan: kode });
  });

  it("transisi merged ditolak Cairn (task blocked) → halted + alarm, tidak dipaksa", async () => {
    const d = dunia({ tolak: { merged: true } });
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "MERGED_DITOLAK_CAIRN",
      pascaMerge: true,
    });
    expect(d.log.filter((l) => l === "transisi:merged")).toHaveLength(1);
    expect(d.log.at(-2)).toBe("transisi:halted");
    expect(d.s.alarm).toHaveLength(1);
  });

  it("alarm, transisi halted, dan lepas kunci semuanya gagal → tetap tidak melempar", async () => {
    const d = dunia({ parent: [LAIN, HEAD], lepasGagal: true, tolak: { halted: true } });
    d.k.alarm = {
      kirim: async () => {
        throw new Error("push mati");
      },
    };
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "halted", pascaMerge: true });
    expect(d.log.at(-1)).toBe("lepas");
  });
});

describe("KlienCairnHttp", () => {
  function palsu(jawab: (url: string, init: Apa) => [number, unknown]) {
    const kirim: Apa[] = [];
    const fetch = (async (u: URL, init: Apa) => {
      kirim.push({ url: String(u), ...init, body: init.body && JSON.parse(init.body) });
      const [status, isi] = jawab(String(u), init);
      return new Response(typeof isi === "string" ? isi : JSON.stringify(isi), { status });
    }) as Apa;
    return { kirim, fetch };
  }
  const item = {
    task: "T-1",
    repo: REPO,
    status: "ready",
    urutan: 3,
    diperbarui: "x",
    branch: "b",
  };

  it("daftar memvalidasi bentuk; rusak → GalatCairn", async () => {
    const p = palsu(() => [200, [item]]);
    const c = new KlienCairnHttp({ url: "http://cairn", token: "t", fetch: p.fetch });
    expect(await c.daftar()).toEqual([
      { task: "T-1", repo: REPO, status: "ready", urutan: 3, diperbarui: "x" },
    ]);
    expect(p.kirim[0].headers.authorization).toBe("Bearer t");
    for (const rusak of [
      [{ ...item, status: "aneh" }],
      [{ ...item, head_sha: "ABC" }],
      { item },
      "<html>",
    ]) {
      const c2 = new KlienCairnHttp({
        url: "http://cairn",
        token: "t",
        fetch: palsu(() => [200, rusak]).fetch,
      });
      await expect(c2.daftar()).rejects.toBeInstanceOf(GalatCairn);
    }
  });

  it("ambilKunci: 409 → null; galat lain melempar", async () => {
    const sibuk = new KlienCairnHttp({
      url: "http://c",
      token: "t",
      fetch: palsu(() => [409, { error: { kode: "KONFLIK" } }]).fetch,
    });
    expect(await sibuk.ambilKunci(REPO, "h", 900)).toBeNull();
    const mati = new KlienCairnHttp({
      url: "http://c",
      token: "t",
      fetch: palsu(() => [500, {}]).fetch,
    });
    await expect(mati.ambilKunci(REPO, "h", 900)).rejects.toMatchObject({ status: 500 });
  });

  it("transisi: field MC2 hanya dikirim bila mc2 aktif; Idempotency-Key diteruskan", async () => {
    const t = { status: "merged", token: "tok", head_sha: HEAD, merge_sha: MERGE } as const;
    const p = palsu(() => [200, {}]);
    await new KlienCairnHttp({ url: "http://c", token: "t", fetch: p.fetch }).transisi(
      "T-1",
      t,
      "k1",
    );
    expect(p.kirim[0].body).toEqual({ status: "merged", token: "tok" });
    expect(p.kirim[0].headers["idempotency-key"]).toBe("k1");
    expect(p.kirim[0].url).toBe("http://c/ledger/queue/T-1/transition");
    const p2 = palsu(() => [200, {}]);
    await new KlienCairnHttp({ url: "http://c", token: "t", fetch: p2.fetch, mc2: true }).transisi(
      "T-1",
      t,
    );
    expect(p2.kirim[0].body).toEqual(t);
  });

  it("enqueue sekali: Idempotency-Key task+head, branch seneschal/T-n; argumen rusak ditolak", async () => {
    const p = palsu(() => [201, {}]);
    const c = new KlienCairnHttp({ url: "http://c", token: "t", fetch: p.fetch });
    await c.enqueue("T-12", HEAD, ["T-3"], 7);
    expect(p.kirim[0].body).toEqual({
      task: "T-12",
      branch: "seneschal/T-12",
      base: "main",
      depends_on: ["T-3"],
    });
    expect(p.kirim[0].headers["idempotency-key"]).toBe(`enqueue:T-12:${HEAD}`);
    await expect(c.enqueue("T-12", "abc")).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    await expect(c.enqueue("T-01", HEAD)).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    expect(p.kirim).toHaveLength(1);
    const p2 = palsu(() => [201, {}]);
    await new KlienCairnHttp({ url: "http://c", token: "t", fetch: p2.fetch, mc2: true }).enqueue(
      "T-12",
      HEAD,
      [],
      7,
    );
    expect(p2.kirim[0].body).toMatchObject({ head_sha: HEAD, pr: 7 });
  });
});

describe("mirrorGit (git asli)", () => {
  it("segarkanMain, leluhur, parent merge commit; SHA tak dikenal = galat", async () => {
    const akar = dirBaru();
    const kerja = join(akar, "kerja");
    g(akar, "init", "-q", "-b", "main", kerja);
    const basis = commit(kerja, "a", "1");
    g(kerja, "switch", "-q", "-c", "fitur");
    const head = commit(kerja, "b", "2");
    g(kerja, "switch", "-q", "main");
    const maju = commit(kerja, "c", "3");
    g(kerja, "merge", "-q", "--no-ff", "-m", "m", "fitur");
    const merge = g(kerja, "rev-parse", "HEAD");
    const mirror = join(akar, "mirror.git");
    g(akar, "init", "-q", "--bare", mirror);
    const m = mirrorGit(konfigGit(), mirror, kerja);
    expect(await m.segarkanMain()).toBe(merge);
    expect(await m.leluhur(basis, head)).toBe(true);
    expect(await m.leluhur(maju, head)).toBe(false);
    expect(await m.parent(merge)).toEqual([maju, head]);
    expect(await m.parent(basis)).toEqual([]);
    await expect(m.parent(LAIN)).rejects.toMatchObject({ kode: "GIT_GAGAL" });
    await expect(m.leluhur(LAIN, head)).rejects.toMatchObject({ kode: "GIT_GAGAL" });
    await expect(m.parent("ABC")).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
  });

  it("workflowMain (M2a3): hanya blob .yml/.yaml langsung di .github/workflows pada commit itu", async () => {
    const akar = dirBaru();
    const kerja = join(akar, "kerja");
    g(akar, "init", "-q", "-b", "main", kerja);
    const kosong = commit(kerja, "a", "1");
    const wf = join(kerja, ".github", "workflows");
    mkdirSync(join(wf, "sub"), { recursive: true });
    mkdirSync(join(kerja, ".github", "workflows.yml"), { recursive: true });
    for (const n of [
      "ci.yml",
      "rilis.yaml",
      "catatan.md",
      "CI.YML",
      "sub/dalam.yml",
      "spasi dan\ttab.yml",
    ])
      writeFileSync(join(wf, n), "on: push\n");
    writeFileSync(join(kerja, ".github", "workflows.yml", "x.yml"), "x\n");
    writeFileSync(join(kerja, ".github", "lain.yml"), "x\n");
    symlinkSync("ci.yml", join(wf, "tautan.yml"));
    writeFileSync(join(wf, "eksekusi.yml"), "x\n", { mode: 0o755 });
    const ada = commit(kerja, "b", "2");
    const mirror = join(akar, "mirror.git");
    g(akar, "init", "-q", "--bare", mirror);
    const m = mirrorGit(konfigGit(), mirror, kerja);
    expect(await m.segarkanMain()).toBe(ada);
    expect((await m.workflowMain(ada)).sort()).toEqual(
      [
        ".github/workflows/ci.yml",
        ".github/workflows/eksekusi.yml",
        ".github/workflows/rilis.yaml",
        ".github/workflows/spasi dan\ttab.yml",
      ].sort(),
    );
    expect(await m.workflowMain(kosong)).toEqual([]);
    await expect(m.workflowMain(LAIN)).rejects.toMatchObject({ kode: "GIT_GAGAL" });
    await expect(m.workflowMain("ABC")).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
  });
});

describe("perbaikan review #27", () => {
  it("S1: sesudah merge, base PR bukan main → halted + alarm, tidak merged", async () => {
    const d = dunia({ base: "develop" });
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "MERGE_TAK_TERKONFIRMASI",
      pascaMerge: true,
    });
    expect(d.log).not.toContain("transisi:merged");
  });

  it("S1: merge commit bukan leluhur ujung main mirror → MERGE_TIDAK_DI_MAIN", async () => {
    const d = dunia({ diMain: false });
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "MERGE_TIDAK_DI_MAIN",
      pascaMerge: true,
    });
    expect(d.s.alarm).toHaveLength(1);
    expect(d.log).not.toContain("transisi:merged");
  });

  it("S2: PR sudah MERGED sebelum gerbang → halted tanpa menjalankan gerbang", async () => {
    let dipanggil = 0;
    const gerbang = lolosSemua({
      ci: () => {
        dipanggil++;
        return { lolos: true };
      },
    });
    const d = dunia({ merged: true, gerbang });
    expect(await langkahAntrean(d.k)).toMatchObject({
      kode: "MERGED_TANPA_ANTREAN",
      pascaMerge: true,
    });
    expect(dipanggil).toBe(0);
    expect(d.merges()).toEqual([]);
  });

  it("S3: gh merge gagal TAK PASTI (jaringan/batas waktu) dan PR masih OPEN → MERGE_TAK_PASTI, pascaMerge", async () => {
    const d = dunia({ mergeGagal: true });
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "MERGE_TAK_PASTI",
      pascaMerge: true,
    });
    expect(d.s.alarm[0]).toMatchObject({ kode: "MERGE_TAK_PASTI", pascaMerge: true });
  });

  it("S3: gh merge ditolak jelas tapi GitHub ternyata MERGED → tetap cek pasca-merge → merged", async () => {
    const d = dunia({ mergeGagal: true, mergeDitolak: true, mergeTetapMerged: true });
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "merged", mergeSha: MERGE });
  });

  it("C4: item berubah (halted owner) di antara daftar dan kunci → kosong, tanpa transisi, kunci dilepas", async () => {
    const d = dunia();
    const asli = d.k.cairn.daftar;
    let n = 0;
    d.k.cairn.daftar = async () => {
      const x = await asli();
      if (n++ > 0) for (const i of x) i.status = "halted";
      return x;
    };
    expect(await langkahAntrean(d.k)).toEqual({ aksi: "kosong" });
    expect(d.log).toEqual(["kunci", "lepas"]);
  });

  it("C4: daftar gagal setelah kunci → galat DAFTAR_GAGAL, kunci dilepas, tidak melempar", async () => {
    const d = dunia();
    const asli = d.k.cairn.daftar;
    let n = 0;
    d.k.cairn.daftar = () => (n++ > 0 ? Promise.reject(new Error("x")) : asli());
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "galat", kode: "DAFTAR_GAGAL" });
    expect(d.log).toEqual(["kunci", "lepas"]);
  });

  it("C6: alarm, transisi halted, harapan, dan lepas kunci yang melempar SINKRON tak lolos", async () => {
    const d = dunia();
    const lempar = () => {
      throw new Error("sinkron");
    };
    d.k.alarm = { kirim: lempar as Apa };
    d.k.harapan = { harapan: lempar as Apa };
    const asliTransisi = d.k.cairn.transisi;
    d.k.cairn.transisi = ((task: string, t: Apa, i?: string) =>
      t.status === "halted" ? lempar() : asliTransisi(task, t, i)) as Apa;
    d.k.cairn.lepasKunci = lempar as Apa;
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "halted", kode: "HARAPAN_TIDAK_ADA" });
    expect(d.merges()).toEqual([]);
  });

  it("kontrak M3c: pemeriksa approval DAN sensitif dipanggil lagi SESUDAH cek basis, tepat sebelum merge", async () => {
    const d = dunia();
    d.k.gerbang = lolosSemua({
      approval: () => {
        d.log.push("approval");
        return { lolos: true };
      },
      sensitif: () => {
        d.log.push("sensitif");
        return { lolos: true };
      },
    });
    await langkahAntrean(d.k);
    const i = (x: string) => d.log.indexOf(x);
    for (const b of ["approval", "sensitif"]) {
      expect(d.log.filter((x) => x === b)).toHaveLength(2);
      expect(d.log.lastIndexOf(b)).toBeGreaterThan(i("leluhur:basis"));
      expect(d.log.lastIndexOf(b)).toBeLessThan(i(`merge:7:${HEAD}`));
    }
  });

  it("#61: approval sensitif berubah di sela pemeriksaan dan merge → halted, tidak merge", async () => {
    let n = 0;
    const d = dunia({
      gerbang: lolosSemua({
        sensitif: () =>
          n++ === 0 ? { lolos: true } : { lolos: false, kode: "SENSITIF_BUKAN_SYSTEM" },
      }),
    });
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "halted", kode: "APPROVAL_BERUBAH" });
    expect(d.merges()).toEqual([]);
  });

  it("C8: URL dasar berawalan path dipertahankan; query/fragmen/kredensial/protokol lain ditolak", async () => {
    const kirim: string[] = [];
    const fetch = (async (u: URL) => {
      kirim.push(String(u));
      return new Response("[]", { status: 200 });
    }) as Apa;
    for (const url of ["http://h:1/cairn/", "http://h:1/cairn", "http://h:1"])
      await new KlienCairnHttp({ url, token: "t", fetch }).daftar();
    expect(kirim).toEqual([
      "http://h:1/cairn/ledger/queue",
      "http://h:1/cairn/ledger/queue",
      "http://h:1/ledger/queue",
    ]);
    for (const url of ["http://h/?a=1", "http://h/#x", "http://u:p@h/", "ftp://h/", "bukan url"])
      expect(() => new KlienCairnHttp({ url, token: "t", fetch })).toThrow(GalatCairn);
  });
});

describe("M2b: basis bergerak di langkahAntrean", () => {
  const catatanUM = { sha: UM, dariHead: HEAD, main: MAIN, bersih: true, dibuatMs: T0 };

  it("main bergerak → update-merge X+main, dicatat SEBELUM push, push, transisi ci membawa head M (MC2b); tanpa merge", async () => {
    const d = dunia({ leluhur: false });
    expect(await langkahAntrean(d.k)).toEqual({ aksi: "update_merge", task: "T-12", sha: UM });
    const i = (x: string) => d.log.indexOf(x);
    expect(i(`update-merge:T-12:${HEAD}:${MAIN}`)).toBeGreaterThan(-1);
    expect(i(`catat:T-12:${UM}`)).toBeLessThan(i("push:T-12"));
    expect(d.s.transisi.at(-1).t).toEqual({ status: "ci", token: "tok", head_sha: UM });
    expect(d.s.catatan).toMatchObject({
      sha: UM,
      dariHead: HEAD,
      main: MAIN,
      bersih: true,
      dibuatMs: T0,
    });
    expect(d.merges()).toEqual([]);
    expect(d.log.at(-1)).toBe("lepas");
  });

  it.each([
    [
      "konflik → halted (kembali ke pekerja), tanpa catat/push",
      { hasilUM: { hasil: "konflik" } },
      { aksi: "halted", kode: "UPDATE_MERGE_KONFLIK" },
    ],
    [
      "mirror gagal → menunggu",
      { hasilUM: "lempar" },
      { aksi: "menunggu", kode: "UPDATE_MERGE_GAGAL" },
    ],
    [
      "hasil tak konsisten (tidak_perlu padahal basis bergerak) → menunggu",
      { hasilUM: { hasil: "tidak_perlu" } },
      { aksi: "menunggu", kode: "BASIS_TIDAK_KONSISTEN" },
    ],
    ["push gagal → menunggu", { pushGagal: true }, { aksi: "menunggu", kode: "PUSH_GAGAL" }],
    [
      "Cairn tanpa MC2b menolak ci→ci → galat",
      {
        tolak: { ci: true },
        items: [
          { task: "T-12", repo: REPO, status: "ci", urutan: 1, diperbarui: "2026-12-06T09:59:00Z" },
        ],
      },
      { aksi: "galat", kode: "HEAD_DITOLAK_CAIRN" },
    ],
  ] as [string, Apa, Apa][])("%s", async (_, o, harapan) => {
    const d = dunia({ leluhur: false, ...o });
    expect(await langkahAntrean(d.k)).toMatchObject(harapan);
    expect(d.merges()).toEqual([]);
    if (harapan.kode === "UPDATE_MERGE_KONFLIK")
      expect(d.log.some((l) => l.startsWith("push:"))).toBe(false);
  });

  it("langkah berikutnya memakai head M: reviewer (putusanBerlaku) lolos untuk M sah, merge --match-head-commit M", async () => {
    const d = dunia({
      catatan: catatanUM,
      headKini: UM,
      parentHead: [HEAD, MAIN],
      parent: [MAIN, UM],
      items: [
        { task: "T-12", repo: REPO, status: "ci", urutan: 1, diperbarui: "2026-12-06T09:59:00Z" },
      ],
      gerbang: lolosSemua({
        reviewer: pemeriksaReviewer({ aman: async (_t, sha) => sha === HEAD }),
      }),
    });
    expect(await langkahAntrean(d.k)).toEqual({ aksi: "merged", task: "T-12", mergeSha: MERGE });
    expect(d.merges()).toEqual([`merge:7:${UM}`]);
    expect(d.s.transisi.at(-1).t).toMatchObject({ status: "merged", head_sha: UM });
    expect(d.s.catatanMerge).toEqual({ pr: 7, main: MAIN, head: UM });
  });

  it("reviewer menolak M bila M tak tercatat sebagai buatan daemon dari X", async () => {
    const d = dunia({
      catatan: { ...catatanUM, main: LAIN },
      headKini: UM,
      parentHead: [HEAD, MAIN],
      items: [
        { task: "T-12", repo: REPO, status: "ci", urutan: 1, diperbarui: "2026-12-06T09:59:00Z" },
      ],
      gerbang: lolosSemua({ reviewer: pemeriksaReviewer({ aman: async () => true }) }),
    });
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "reviewer:UPDATE_TIDAK_DICATAT",
    });
    expect(d.merges()).toEqual([]);
  });

  it("batas tunggu CI untuk M dihitung sejak M dibuat; lewat → halted", async () => {
    const ci = () => ({ lolos: false, kode: "CI_MENUNGGU", tunggu: true }) as const;
    const d = dunia({
      catatan: { ...catatanUM, dibuatMs: T0 - 1000 },
      headKini: UM,
      parentHead: [HEAD, MAIN],
      // Item masuk `ci` jauh sebelum batas; M baru dibuat → masih menunggu.
      items: [
        { task: "T-12", repo: REPO, status: "ci", urutan: 1, diperbarui: "2026-12-06T08:00:00Z" },
      ],
      gerbang: lolosSemua({ ci }),
    });
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "menunggu" });
    d.s.sekarang = T0 - 1000 + 60_000;
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "halted", kode: "ci:CI_MENUNGGU" });
  });

  it.each([
    [
      "catatan gagal dibaca → menunggu",
      { catatanGagal: true },
      { aksi: "menunggu", kode: "CATATAN_GAGAL" },
    ],
    [
      "catatan rusak → halted",
      { catatan: { sha: "abc", dariHead: HEAD, main: MAIN, bersih: true, dibuatMs: T0 } },
      { aksi: "halted", kode: "CATATAN_RUSAK" },
    ],
    [
      "catatan putaran lama (dariHead lain) diabaikan → head = X",
      { catatan: { ...catatanUM, dariHead: LAIN } },
      { aksi: "merged" },
    ],
    [
      "catatan gagal ditulis → galat, tanpa push",
      { leluhur: false, catatGagal: true },
      { aksi: "galat", kode: "CATATAN_GAGAL" },
    ],
  ] as [string, Apa, Apa][])("%s", async (_, o, harapan) => {
    const d = dunia(o);
    if (o.catatanGagal)
      d.k.catatan.terakhir = async () => {
        throw new Error("x");
      };
    if (o.catatGagal)
      d.k.catatan.catat = () => {
        throw new Error("sinkron");
      };
    expect(await langkahAntrean(d.k)).toMatchObject(harapan);
    if (o.catatGagal) expect(d.log.some((l) => l.startsWith("push:"))).toBe(false);
  });
});

describe("sisa review #33", () => {
  it("URL dasar `//host` ditolak; asal URL dijaga sebelum fetch", async () => {
    let dipanggil = 0;
    const fetch = (async () => {
      dipanggil++;
      return new Response("[]");
    }) as Apa;
    for (const url of ["http://h:1//evil.example/", "http://h:1/a//b"])
      expect(() => new KlienCairnHttp({ url, token: "t", fetch })).toThrow(GalatCairn);
    const c = new KlienCairnHttp({ url: "http://h:1/cairn", token: "t", fetch });
    (c as Apa).awalan = "//evil.example";
    await expect(c.daftar()).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    expect(dipanggil).toBe(0);
  });

  it("task bukan T-n (mis. `..`) ditolak di daftar dan transisi, tanpa fetch", async () => {
    const kirim: string[] = [];
    const fetch = (async (u: URL) => {
      kirim.push(String(u));
      return new Response(
        JSON.stringify([{ task: "..", repo: REPO, status: "ci", urutan: 1, diperbarui: "x" }]),
      );
    }) as Apa;
    const c = new KlienCairnHttp({ url: "http://h:1", token: "t", fetch });
    await expect(c.daftar()).rejects.toBeInstanceOf(GalatCairn);
    const n = kirim.length;
    for (const t of ["..", "T-1/../locks", "T-01"])
      await expect(c.transisi(t, { status: "halted", token: "x" })).rejects.toMatchObject({
        kode: "ARGUMEN_TIDAK_VALID",
      });
    expect(kirim).toHaveLength(n);
  });

  it("S1 dengan mirror git asli: merge commit di main → merged; merge commit di luar main → MERGE_TIDAK_DI_MAIN", async () => {
    for (const diMain of [true, false]) {
      const akar = dirBaru();
      const kerja = join(akar, "kerja");
      g(akar, "init", "-q", "-b", "main", kerja);
      commit(kerja, "a", "1");
      g(kerja, "switch", "-q", "-c", "seneschal/T-12");
      const x = commit(kerja, "b", "2");
      g(kerja, "switch", "-q", "main");
      const mirror = join(akar, "mirror.git");
      g(akar, "init", "-q", "--bare", mirror);
      g(kerja, "push", "-q", mirror, `${x}:refs/karantina/T-12`);
      const d = dunia({ harapan: { pr: 7, sha: x }, headKini: x });
      d.k.mirror = mirrorGit(konfigGit(), mirror, kerja);
      let mergeSha = "";
      d.k.github.merge = async () => {
        if (!diMain) g(kerja, "switch", "-q", "-c", "lain");
        g(kerja, "merge", "-q", "--no-ff", "-m", "m", "seneschal/T-12");
        mergeSha = g(kerja, "rev-parse", "HEAD");
        if (!diMain) g(kerja, "push", "-q", mirror, `${mergeSha}:refs/heads/lain`);
        d.s.merged = true;
      };
      const asli = d.k.github.metadataPR;
      d.k.github.metadataPR = async (n) => {
        const m = (await asli(n)) as Apa;
        return { ...m, headRefOid: x, ...(d.s.merged && { mergeCommit: { oid: mergeSha } }) };
      };
      const h = await langkahAntrean(d.k);
      if (diMain) expect(h).toEqual({ aksi: "merged", task: "T-12", mergeSha });
      else
        expect(h).toMatchObject({ aksi: "halted", kode: "MERGE_TIDAK_DI_MAIN", pascaMerge: true });
    }
  });
});

describe("M2b: rekonsiliasi crash (§6.2, W1)", () => {
  const itemCi = () => [
    { task: "T-12", repo: REPO, status: "ci", urutan: 1, diperbarui: "2026-12-06T09:59:00Z" },
  ];
  const sah = (o: Apa = {}) => {
    const d = dunia({
      items: itemCi(),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
      ...o,
    });
    return { d, k: { ...d.k, akunDaemon: "seneschal-bot", ...o.k } };
  };

  it("merged sah → `merged` dengan Idempotency-Key deterministik, tanpa merge ulang; idempoten", async () => {
    const { d, k } = sah();
    expect(await rekonsiliasiAntrean(k)).toEqual([
      { task: "T-12", aksi: "merged", mergeSha: MERGE },
    ]);
    const t = d.s.transisi.at(-1);
    expect(t.idem).toBe(`merged:T-12:${HEAD}`);
    expect(t.t).toEqual({ status: "merged", token: "tok", head_sha: HEAD, merge_sha: MERGE });
    expect(await rekonsiliasiAntrean(k)).toEqual([]);
    expect(d.merges()).toEqual([]);
    expect(d.log.filter((l) => l === "lepas")).toHaveLength(1);
  });

  it("PR masih OPEN → dibiarkan (alur biasa), tanpa transisi", async () => {
    const { d, k } = sah({ merged: false });
    expect(await rekonsiliasiAntrean(k)).toEqual([{ task: "T-12", aksi: "biarkan" }]);
    expect(d.s.transisi).toEqual([]);
  });

  const tabel: [string, Apa, string][] = [
    ["PR ditutup tanpa merge", { metaGanti: { state: "CLOSED" } }, "PR_DITUTUP"],
    ["merged manual (tanpa catatan merge daemon)", { catatanMerge: null }, "MERGED_TANPA_ANTREAN"],
    [
      "catatan merge untuk PR lain",
      { catatanMerge: { pr: 8, main: MAIN, head: HEAD } },
      "MERGED_TANPA_ANTREAN",
    ],
    ["mergedBy akun lain", { mergedBy: "pemilik" }, "MERGED_OLEH_AKUN_LAIN"],
    ["akun daemon tak dikonfigurasi", { k: { akunDaemon: "" } }, "MERGED_OLEH_AKUN_LAIN"],
    ["mergedBy hilang", { metaGanti: { mergedBy: null } }, "MERGED_OLEH_AKUN_LAIN"],
    [
      "akun daemon dan mergedBy sama-sama kosong",
      { k: { akunDaemon: "" }, mergedBy: "" },
      "MERGED_OLEH_AKUN_LAIN",
    ],
    ["base bukan main", { base: "develop" }, "MERGE_TAK_TERKONFIRMASI"],
    ["merge commit tidak di main", { diMain: false }, "MERGE_TIDAK_DI_MAIN"],
    ["^1 bukan main tercatat", { parent: [LAIN, HEAD] }, "MERGE_PARENT1_SALAH"],
    ["^2 bukan head tercatat", { parent: [MAIN, LAIN] }, "MERGE_PARENT2_SALAH"],
    ["tree merge commit beda (evil merge)", { treeMerge: "3".repeat(40) }, "MERGE_TREE_BEDA"],
    ["merge-tree ^1 ^2 konflik", { treeHarap: null }, "MERGE_TREE_BEDA"],
    [
      "transisi merged ditolak Cairn (task blocked)",
      { tolak: { merged: true } },
      "MERGED_DITOLAK_CAIRN",
    ],
    ["tanpa nomor PR di mana pun", { catatanMerge: null, harapan: null }, "REKONSILIASI_TANPA_PR"],
    ["state PR tak dikenal", { metaGanti: { state: "ANEH" } }, "PR_TAK_DIKENAL"],
  ];
  it.each(tabel)("%s → halted + alarm, tidak merged, tanpa merge ulang", async (_, o, kode) => {
    const { d, k } = sah(o);
    if (o.metaGanti) {
      const asli = k.github.metadataPR;
      k.github = {
        ...k.github,
        metadataPR: async (n: number) => ({ ...((await asli(n)) as object), ...o.metaGanti }),
      };
    }
    expect(await rekonsiliasiAntrean(k)).toEqual([{ task: "T-12", aksi: "halted", kode }]);
    // #38: PR tak diketahui (tanpa nomor) = mungkin sudah merged → pascaMerge; hanya CLOSED pasti belum.
    const pascaMerge = kode !== "PR_DITUTUP";
    expect(d.s.alarm).toEqual([{ repo: REPO, task: "T-12", kode, pascaMerge }]);
    expect(d.s.transisi.at(-1).t).toMatchObject({ status: "halted", alasan: kode });
    expect(d.merges()).toEqual([]);
    expect(d.log.at(-1)).toBe("lepas");
  });

  it("fakta gagal (GitHub) → galat tanpa perubahan, kunci dilepas; kunci sibuk → dilewati", async () => {
    const { d, k } = sah();
    k.github = {
      ...k.github,
      metadataPR: async () => {
        throw new Error("jaringan");
      },
    };
    expect(await rekonsiliasiAntrean(k)).toEqual([
      { task: "T-12", aksi: "galat", kode: "FAKTA_GAGAL" },
    ]);
    expect(d.s.transisi).toEqual([]);
    expect(d.log.at(-1)).toBe("lepas");
    const s2 = sah({ kunciSibuk: true });
    expect(await rekonsiliasiAntrean(s2.k)).toEqual([{ task: "T-12", aksi: "kunci_sibuk" }]);
  });

  it("langkahAntrean mencatat merge (main terverifikasi + head) SEBELUM gh pr merge", async () => {
    const d = dunia();
    await langkahAntrean(d.k);
    expect(d.log.indexOf("catat-merge:T-12")).toBeLessThan(d.log.indexOf(`merge:7:${HEAD}`));
    expect(d.s.catatanMerge).toEqual({ pr: 7, main: MAIN, head: HEAD });
    const gagal = dunia();
    gagal.k.catatan.catatMerge = () => {
      throw new Error("disk penuh");
    };
    expect(await langkahAntrean(gagal.k)).toMatchObject({ aksi: "galat", kode: "CATATAN_GAGAL" });
    expect(gagal.merges()).toEqual([]);
  });

  it("mirror git asli: tree merge commit normal = merge-tree → merged; evil merge (tree diubah) → MERGE_TREE_BEDA", async () => {
    for (const jahat of [false, true]) {
      const akar = dirBaru();
      const kerja = join(akar, "kerja");
      g(akar, "init", "-q", "-b", "main", kerja);
      commit(kerja, "a", "1");
      g(kerja, "switch", "-q", "-c", "seneschal/T-12");
      const x = commit(kerja, "b", "2");
      g(kerja, "switch", "-q", "main");
      const main = commit(kerja, "c", "3");
      g(kerja, "merge", "-q", "--no-ff", "--no-commit", "seneschal/T-12");
      if (jahat) writeFileSync(join(kerja, "pintu-belakang"), "x");
      g(kerja, "add", "-A");
      g(kerja, "commit", "-qm", "merge");
      const mergeSha = g(kerja, "rev-parse", "HEAD");
      const mirror = join(akar, "mirror.git");
      g(akar, "init", "-q", "--bare", mirror);
      g(kerja, "push", "-q", mirror, `${x}:refs/karantina/T-12`);
      const { d, k } = sah({
        catatanMerge: { pr: 7, main, head: x },
        headKini: x,
        harapan: { pr: 7, sha: x }, // #76 C1: head diharapkan = X dari harapan daemon
      });
      k.mirror = mirrorGit(konfigGit(), mirror, kerja);
      const asli = k.github.metadataPR;
      k.github = {
        ...k.github,
        metadataPR: async (n: number) => ({
          ...((await asli(n)) as object),
          mergeCommit: { oid: mergeSha },
        }),
      };
      const h = await rekonsiliasiAntrean(k);
      if (jahat) expect(h).toEqual([{ task: "T-12", aksi: "halted", kode: "MERGE_TREE_BEDA" }]);
      else expect(h).toEqual([{ task: "T-12", aksi: "merged", mergeSha }]);
      expect(d.merges()).toEqual([]);
    }
  });
});

describe("M2c: perbaikan review M2b", () => {
  const itemCi = (o: Apa = {}) => [
    { task: "T-12", repo: REPO, status: "ci", urutan: 1, diperbarui: "2026-12-06T09:59:00Z", ...o },
  ];
  const catatanUM = { sha: UM, dariHead: HEAD, main: MAIN, bersih: true, dibuatMs: T0 };
  const dariM = (o: Apa = {}) =>
    dunia({ catatan: catatanUM, headKini: UM, parentHead: [HEAD, MAIN], parent: [MAIN, UM], ...o });

  it("Cairn (pasca-MC2b) menyimpan head_sha M sama dengan catatan daemon → lanjut merge M", async () => {
    const d = dariM({ items: itemCi({ head_sha: UM }) });
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "merged" });
    expect(d.merges()).toEqual([`merge:7:${UM}`]);
  });

  it("#76 S2: PR sudah MERGED saat head = M: catatan merge M → merged:T-12:M; catatan merge X → MERGED_HEAD_BEDA", async () => {
    const ok = dariM({
      items: itemCi({ head_sha: UM }),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: UM },
    });
    ok.k.akunDaemon = "seneschal-bot";
    expect(await langkahAntrean(ok.k)).toEqual({ aksi: "merged", task: "T-12", mergeSha: MERGE });
    expect(ok.s.transisi.at(-1)).toMatchObject({
      idem: `merged:T-12:${UM}`,
      t: { status: "merged", head_sha: UM, merge_sha: MERGE },
    });
    const beda = dariM({
      items: itemCi({ head_sha: UM }),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
      parent: [MAIN, HEAD],
    });
    beda.k.akunDaemon = "seneschal-bot";
    expect(await langkahAntrean(beda.k)).toMatchObject({
      aksi: "halted",
      kode: "MERGED_HEAD_BEDA",
      pascaMerge: true,
    });
    expect(beda.s.transisi.some((t: Apa) => t.t.status === "merged")).toBe(false);
    // Rekonsiliasi tanpa head_sha (mc2 belum aktif): head M dari harapan + catatan update-merge (C1).
    const r = dariM({
      items: itemCi(),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
      parent: [MAIN, HEAD],
    });
    expect(await rekonsiliasiAntrean({ ...r.k, akunDaemon: "seneschal-bot" })).toEqual([
      { task: "T-12", aksi: "halted", kode: "MERGED_HEAD_BEDA" },
    ]);
  });

  it("#76 S1: HARAPAN_TIDAK_ADA / CATATAN_GAGAL pada item yang sudah ci → pascaMerge; item ready → tidak", async () => {
    const ci = dunia({ items: itemCi(), harapan: null });
    expect(await langkahAntrean(ci.k)).toMatchObject({
      kode: "HARAPAN_TIDAK_ADA",
      pascaMerge: true,
    });
    const ready = dunia({ harapan: null });
    expect(await langkahAntrean(ready.k)).toMatchObject({
      kode: "HARAPAN_TIDAK_ADA",
      pascaMerge: false,
    });
    // #80 catatan: CATATAN_RUSAK untuk item ci juga mungkin pasca-merge; item ready tidak.
    const rusakCi = dunia({
      items: itemCi(),
      catatan: { sha: "abc", dariHead: HEAD, main: MAIN, bersih: true, dibuatMs: T0 },
    });
    expect(await langkahAntrean(rusakCi.k)).toMatchObject({
      kode: "CATATAN_RUSAK",
      pascaMerge: true,
    });
    const rusakReady = dunia({
      catatan: { sha: "abc", dariHead: HEAD, main: MAIN, bersih: true, dibuatMs: T0 },
    });
    expect(await langkahAntrean(rusakReady.k)).toMatchObject({
      kode: "CATATAN_RUSAK",
      pascaMerge: false,
    });
    const cg = dunia({ items: itemCi({ diperbarui: "2026-12-06T08:00:00Z" }) });
    cg.k.catatan.terakhir = async () => {
      throw new Error("sqlite");
    };
    expect(await langkahAntrean(cg.k)).toMatchObject({
      aksi: "halted",
      kode: "CATATAN_GAGAL",
      pascaMerge: true,
    });
  });

  it("X2: Cairn masih menyimpan X padahal catatan daemon sudah M → HARAPAN_BEDA_CAIRN, tanpa merge", async () => {
    const d = dariM({ items: itemCi({ head_sha: HEAD }) });
    // #80 catatan: item yang sudah `ci` → mungkin pasca-merge (logika #76 S1).
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "HARAPAN_BEDA_CAIRN",
      pascaMerge: true,
    });
    expect(d.merges()).toEqual([]);
  });

  it("W1: crash → restart dalam masa lease (rekonsiliasi kunci_sibuk) → lease habis → langkahAntrean merged", async () => {
    const d = dunia({
      items: itemCi(),
      merged: true,
      kunciSibuk: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
    });
    d.k.akunDaemon = "seneschal-bot";
    expect(await rekonsiliasiAntrean({ ...d.k, akunDaemon: "seneschal-bot" })).toEqual([
      { task: "T-12", aksi: "kunci_sibuk" },
    ]);
    d.s.kunciSibuk = false; // lease 900 dtk habis
    // #76 C2: kunci baru bertoken berbeda; transisi wajib memakai token kunci yang SEDANG dipegang.
    const ambil = d.k.cairn.ambilKunci;
    d.k.cairn.ambilKunci = async (r, h, t) =>
      (await ambil(r, h, t)) && { repo: r, token: "token-kunci-kedua" };
    expect(await langkahAntrean(d.k)).toEqual({ aksi: "merged", task: "T-12", mergeSha: MERGE });
    // #38: token kunci yang SEDANG dipegang ikut diperiksa (replay idempoten butuh body sama, MC2b).
    expect(d.s.transisi.at(-1)).toEqual({
      task: "T-12",
      idem: `merged:T-12:${HEAD}`,
      t: { status: "merged", token: "token-kunci-kedua", head_sha: HEAD, merge_sha: MERGE },
    });
    expect(d.merges()).toEqual([]);
    expect(d.s.alarm).toEqual([]);
  });

  it.each([
    ["mergedBy akun lain", { mergedBy: "pemilik" }, "MERGED_OLEH_AKUN_LAIN"],
    ["tree beda", { treeMerge: "3".repeat(40) }, "MERGE_TREE_BEDA"],
    ["transisi merged ditolak", { tolak: { merged: true } }, "MERGED_DITOLAK_CAIRN"],
  ] as [string, Apa, string][])(
    "cabang S2 tetap fail-closed: %s → halted pascaMerge",
    async (_, o, kode) => {
      const d = dunia({
        items: itemCi(),
        merged: true,
        catatanMerge: { pr: 7, main: MAIN, head: HEAD },
        ...o,
      });
      d.k.akunDaemon = "seneschal-bot";
      expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "halted", kode, pascaMerge: true });
      expect(d.merges()).toEqual([]);
    },
  );

  it("#38: catatan merge untuk head lain dari head yang dievaluasi → MERGED_HEAD_BEDA (S2 dan rekonsiliasi)", async () => {
    const d = dunia({
      items: itemCi(),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: LAIN },
      parent: [MAIN, LAIN],
    });
    d.k.akunDaemon = "seneschal-bot";
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "MERGED_HEAD_BEDA",
      pascaMerge: true,
    });
    expect(d.s.transisi.some((t: Apa) => t.t.status === "merged")).toBe(false);
    // Rekonsiliasi: head_sha Cairn (MC2) dipakai sebagai head yang diharapkan.
    const r = dunia({
      items: itemCi({ head_sha: HEAD }),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: LAIN },
      parent: [MAIN, LAIN],
    });
    expect(await rekonsiliasiAntrean({ ...r.k, akunDaemon: "seneschal-bot" })).toEqual([
      { task: "T-12", aksi: "halted", kode: "MERGED_HEAD_BEDA" },
    ]);
    expect(r.s.alarm).toEqual([
      { repo: REPO, task: "T-12", kode: "MERGED_HEAD_BEDA", pascaMerge: true },
    ]);
  });

  it("#38: FAKTA_GAGAL lewat batas → halted pascaMerge (state PR tak diketahui)", async () => {
    const d = dunia({
      items: itemCi({ diperbarui: new Date(T0).toISOString() }),
      runCIGagal: true,
    });
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "menunggu", kode: "FAKTA_GAGAL" });
    d.s.sekarang += 3_600_000;
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "FAKTA_GAGAL",
      pascaMerge: true,
    });
    expect(d.s.alarm).toEqual([
      { repo: REPO, task: "T-12", kode: "FAKTA_GAGAL", pascaMerge: true },
    ]);
  });

  it("cabang S2: fakta W1 gagal → menunggu, lewat batas → halted pascaMerge", async () => {
    const d = dunia({
      items: itemCi({ diperbarui: new Date(T0).toISOString() }),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
    });
    d.k.akunDaemon = "seneschal-bot";
    d.k.catatan.merge = async () => {
      throw new Error("disk");
    };
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "menunggu", kode: "FAKTA_GAGAL" });
    d.s.sekarang += 3_600_000;
    expect(await langkahAntrean(d.k)).toMatchObject({
      aksi: "halted",
      kode: "PR_SUDAH_MERGED",
      pascaMerge: true,
    });
  });

  it("rekonsiliasi: galat harapan diabaikan bila item.pr + head_sha sudah ada; selain itu → galat tanpa perubahan", async () => {
    const lempar = async () => {
      throw new Error("sqlite");
    };
    const ada = dunia({
      items: itemCi({ pr: 7, head_sha: HEAD }),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
    });
    ada.k.harapan = { harapan: lempar };
    expect(await rekonsiliasiAntrean({ ...ada.k, akunDaemon: "seneschal-bot" })).toEqual([
      { task: "T-12", aksi: "merged", mergeSha: MERGE },
    ]);
    // #76 C1: item.pr tanpa head_sha (mc2 belum aktif) → head dari harapan dibutuhkan: galat = coba lagi.
    const tanpaHead = dunia({
      items: itemCi({ pr: 7 }),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
    });
    tanpaHead.k.harapan = { harapan: lempar };
    expect(await rekonsiliasiAntrean({ ...tanpaHead.k, akunDaemon: "seneschal-bot" })).toEqual([
      { task: "T-12", aksi: "galat", kode: "FAKTA_GAGAL" },
    ]);
    expect(tanpaHead.s.transisi).toEqual([]);
    const tanpa = dunia({
      items: itemCi(),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
    });
    tanpa.k.harapan = { harapan: lempar };
    expect(await rekonsiliasiAntrean({ ...tanpa.k, akunDaemon: "seneschal-bot" })).toEqual([
      { task: "T-12", aksi: "galat", kode: "FAKTA_GAGAL" },
    ]);
    expect(tanpa.s.transisi).toEqual([]);
  });

  it("catat gagal sesudah update-merge → ref karantina dikembalikan M → X (CAS), tanpa push", async () => {
    const d = dunia({ leluhur: false });
    d.k.catatan.catat = async () => {
      throw new Error("disk");
    };
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "galat", kode: "CATATAN_GAGAL" });
    expect(d.log).toContain(`kembalikan:T-12:${UM}:${HEAD}`);
    expect(d.log.some((l) => l.startsWith("push:"))).toBe(false);
  });
});

describe("M5a3: lease kunci habis di tengah merge/rekonsiliasi", () => {
  const itemCi = () => [
    { task: "T-12", repo: REPO, status: "ci", urutan: 1, diperbarui: "2026-12-06T09:59:00Z" },
  ];

  it("lease habis SESUDAH merge → galat tanpa halted/alarm palsu; langkah berikutnya merged lewat W1", async () => {
    // Perpanjang ke-1 = sebelum merge (lolos), ke-2 = sebelum transisi merged (lease sudah habis).
    const d = dunia({ kunciHilangDari: 2 });
    expect(await langkahAntrean(d.k)).toEqual({
      aksi: "galat",
      task: "T-12",
      kode: "KUNCI_HILANG_PASCA_MERGE",
    });
    expect(d.merges()).toHaveLength(1);
    expect(d.s.alarm).toEqual([]);
    expect(d.s.transisi.map((t: Apa) => t.t.status)).toEqual(["ci"]);
    expect(d.log.at(-1)).toBe("lepas");
    // Kunci baru (lease sah lagi): item masih `ci` + catatan merge → cabang S2 menerima tanpa merge ulang.
    d.s.kunciHilangDari = Number.POSITIVE_INFINITY;
    const k = { ...d.k, akunDaemon: "seneschal-bot" };
    expect(await langkahAntrean(k)).toEqual({ aksi: "merged", task: "T-12", mergeSha: MERGE });
    expect(d.merges()).toHaveLength(1);
    expect(d.s.alarm).toEqual([]);
  });

  it("cabang S2: lease habis sebelum transisi merged → galat KUNCI_HILANG, bukan halted", async () => {
    const d = dunia({
      items: itemCi(),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
      kunciHilang: true,
    });
    expect(await langkahAntrean({ ...d.k, akunDaemon: "seneschal-bot" })).toEqual({
      aksi: "galat",
      task: "T-12",
      kode: "KUNCI_HILANG",
    });
    expect(d.s.transisi).toEqual([]);
    expect(d.s.alarm).toEqual([]);
  });

  it("rekonsiliasi: lease habis sebelum transisi merged → galat KUNCI_HILANG (diulang), tanpa halted", async () => {
    const d = dunia({
      items: itemCi(),
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
      kunciHilang: true,
    });
    const k = { ...d.k, akunDaemon: "seneschal-bot" };
    expect(await rekonsiliasiAntrean(k)).toEqual([
      { task: "T-12", aksi: "galat", kode: "KUNCI_HILANG" },
    ]);
    expect(d.s.transisi).toEqual([]);
    expect(d.s.alarm).toEqual([]);
    d.s.kunciHilang = false;
    expect(await rekonsiliasiAntrean(k)).toEqual([
      { task: "T-12", aksi: "merged", mergeSha: MERGE },
    ]);
  });
});

describe("M5a3 X5: rekonsiliasi item selain `ci`", () => {
  const item = (status: string, o: Apa = {}) => ({
    task: "T-12",
    repo: REPO,
    status,
    urutan: 1,
    diperbarui: "2026-12-06T09:00:00Z",
    ...o,
  });

  it.each(["ready", "waiting"])(
    "%s dengan PR MERGED (di luar antrean) → halted MERGED_TANPA_ANTREAN + alarm pasca-merge",
    async (status) => {
      const d = dunia({ items: [item(status)], merged: true });
      expect(await rekonsiliasiAntrean({ ...d.k, akunDaemon: "seneschal-bot" })).toEqual([
        { task: "T-12", aksi: "halted", kode: "MERGED_TANPA_ANTREAN" },
      ]);
      expect(d.s.alarm).toEqual([
        { repo: REPO, task: "T-12", kode: "MERGED_TANPA_ANTREAN", pascaMerge: true },
      ]);
      expect(d.s.transisi.at(-1).t).toMatchObject({
        status: "halted",
        alasan: "MERGED_TANPA_ANTREAN",
      });
      expect(d.merges()).toEqual([]);
      expect(d.log.filter((l) => l === "lepas")).toHaveLength(1);
    },
  );

  it("PR dari item.pr (Cairn) dipakai sebelum harapan daemon", async () => {
    const d = dunia({ items: [item("ready", { pr: 9 })], merged: true, harapan: null });
    const dilihat: number[] = [];
    const asli = d.k.github.metadataPR;
    d.k.github.metadataPR = async (n) => {
      dilihat.push(n);
      return asli(n);
    };
    expect(await rekonsiliasiAntrean({ ...d.k, akunDaemon: "seneschal-bot" })).toMatchObject([
      { aksi: "halted", kode: "MERGED_TANPA_ANTREAN" },
    ]);
    expect(dilihat).toEqual([9]);
  });

  it.each([
    ["PR OPEN", { merged: false }],
    ["PR CLOSED", { merged: false, tutup: true }],
    ["tanpa PR (harapan null, item.pr kosong)", { harapan: null }],
  ] as [string, Apa][])("ready, %s → dibiarkan, tanpa transisi/alarm", async (_, o) => {
    const d = dunia({ items: [item("ready")], ...o });
    if (o.tutup) {
      const asli = d.k.github.metadataPR;
      d.k.github.metadataPR = async (n) => ({ ...((await asli(n)) as object), state: "CLOSED" });
    }
    let dipanggil = 0;
    const asli = d.k.github.metadataPR;
    d.k.github.metadataPR = async (n) => {
      dipanggil++;
      return asli(n);
    };
    expect(await rekonsiliasiAntrean({ ...d.k, akunDaemon: "seneschal-bot" })).toEqual([
      { task: "T-12", aksi: "biarkan" },
    ]);
    expect(d.s.transisi).toEqual([]);
    expect(d.s.alarm).toEqual([]);
    expect(dipanggil).toBe(o.harapan === null ? 0 : 1);
  });

  it("item merged/halted/repo lain tidak diperiksa", async () => {
    const d = dunia({
      items: [
        item("merged"),
        item("halted", { task: "T-13" }),
        item("ready", { task: "T-14", repo: "lain/repo" }),
      ],
      merged: true,
    });
    expect(await rekonsiliasiAntrean({ ...d.k, akunDaemon: "seneschal-bot" })).toEqual([]);
    expect(d.log).toEqual([]);
  });

  it("galat GitHub → galat FAKTA_GAGAL, tanpa transisi", async () => {
    const d = dunia({ items: [item("ready")], merged: true });
    d.k.github.metadataPR = async () => {
      throw new Error("GH_GAGAL");
    };
    expect(await rekonsiliasiAntrean({ ...d.k, akunDaemon: "seneschal-bot" })).toEqual([
      { task: "T-12", aksi: "galat", kode: "FAKTA_GAGAL" },
    ]);
    expect(d.s.transisi).toEqual([]);
  });
});

describe("review #98 W1: rekonsiliasi membaca ulang item DI BAWAH kunci", () => {
  const ready = () => [
    { task: "T-12", repo: REPO, status: "ready", urutan: 1, diperbarui: "2026-12-06T09:00:00Z" },
  ];
  /** Siklus bergerak di sela daftar awal rekonsiliasi dan kunci: `ubah` dijalankan saat ambilKunci. */
  const dengan = (ubah: (s: Apa) => void) => {
    const d = dunia({ items: ready() });
    const ambil = d.k.cairn.ambilKunci;
    let sekali = true;
    d.k.cairn.ambilKunci = async (...a) => {
      if (sekali) ubah(d.s);
      sekali = false;
      return ambil(...a);
    };
    let metadata = 0;
    const asli = d.k.github.metadataPR;
    d.k.github.metadataPR = async (n) => {
      metadata++;
      return asli(n);
    };
    return { d, k: { ...d.k, akunDaemon: "seneschal-bot" }, metadata: () => metadata };
  };

  it("PoC: ready basi, siklus sudah ready → ci → merge (lease habis) → diterima W1, bukan alarm palsu", async () => {
    const { d, k } = dengan((s) => {
      s.items[0].status = "ci";
      s.merged = true;
      s.catatanMerge = { pr: 7, main: MAIN, head: HEAD };
    });
    expect(await rekonsiliasiAntrean(k)).toEqual([
      { task: "T-12", aksi: "merged", mergeSha: MERGE },
    ]);
    expect(d.s.alarm).toEqual([]);
    expect(d.merges()).toEqual([]);
  });

  it.each(["merged", "halted"])(
    "siklus sudah menuntaskan item (%s) → dibiarkan, tanpa GitHub/alarm/transisi",
    async (status) => {
      const { d, k, metadata } = dengan((s) => {
        s.items[0].status = status;
        s.merged = true;
      });
      expect(await rekonsiliasiAntrean(k)).toEqual([{ task: "T-12", aksi: "biarkan" }]);
      expect(d.s.alarm).toEqual([]);
      expect(d.s.transisi).toEqual([]);
      expect(metadata()).toBe(0);
    },
  );

  it("item hilang dari daftar → dibiarkan; daftar ulang gagal → galat DAFTAR_GAGAL", async () => {
    const a = dengan((s) => {
      s.items = [];
    });
    expect(await rekonsiliasiAntrean(a.k)).toEqual([{ task: "T-12", aksi: "biarkan" }]);
    const b = dengan(() => {});
    const daftar = b.d.k.cairn.daftar;
    let n = 0;
    b.k.cairn = {
      ...b.d.k.cairn,
      daftar: async () => {
        if (n++ > 0) throw new Error("cairn mati");
        return daftar();
      },
    };
    expect(await rekonsiliasiAntrean(b.k)).toEqual([
      { task: "T-12", aksi: "galat", kode: "DAFTAR_GAGAL" },
    ]);
    expect(b.d.s.alarm).toEqual([]);
  });
});

describe("review #98 C3: halted pasca-merge/rekonsiliasi memperpanjang lease dulu", () => {
  it("langkahAntrean: cek pasca-merge gagal + lease habis → galat, tanpa alarm/halted", async () => {
    const d = dunia({ parent: [LAIN, HEAD], kunciHilangDari: 2 });
    expect(await langkahAntrean(d.k)).toEqual({
      aksi: "galat",
      task: "T-12",
      kode: "KUNCI_HILANG_PASCA_MERGE",
    });
    expect(d.s.alarm).toEqual([]);
    expect(d.s.transisi.map((t: Apa) => t.t.status)).toEqual(["ci"]);
  });

  it("langkahAntrean: cek pasca-merge gagal, lease sah → perpanjang lalu halted + alarm", async () => {
    const d = dunia({ parent: [LAIN, HEAD] });
    expect(await langkahAntrean(d.k)).toMatchObject({ aksi: "halted", pascaMerge: true });
    expect(d.log.slice(-3)).toEqual(["perpanjang", "transisi:halted", "lepas"]);
  });

  it("rekonsiliasi: W1 menolak + lease habis → galat KUNCI_HILANG, tanpa alarm", async () => {
    const d = dunia({
      items: [
        { task: "T-12", repo: REPO, status: "ci", urutan: 1, diperbarui: "2026-12-06T09:59:00Z" },
      ],
      merged: true,
      catatanMerge: { pr: 7, main: MAIN, head: HEAD },
      mergedBy: "orang-lain",
      kunciHilang: true,
    });
    expect(await rekonsiliasiAntrean({ ...d.k, akunDaemon: "seneschal-bot" })).toEqual([
      { task: "T-12", aksi: "galat", kode: "KUNCI_HILANG" },
    ]);
    expect(d.s.alarm).toEqual([]);
    expect(d.s.transisi).toEqual([]);
  });
});
