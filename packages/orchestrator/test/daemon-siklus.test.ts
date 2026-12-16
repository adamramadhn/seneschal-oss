import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  alarmJournal,
  type BacaanKuota,
  bacaMaksHarian,
  GalatKuota,
  GerbangKuota,
  JEDA_LAJU_MAKS_MS,
  KendaliJeda,
  KlienCairnHttp,
  type KlienGitHub,
  type KlienGitHubAntrean,
  type KonfigSiklus,
  type KuotaSiklus,
  kartuSpec,
  klienApproval,
  konfigGit,
  mirrorGit,
  PeluncurLokal,
  PenghitungHarian,
  PenghitungProbe,
  PenyediaPwaDaemon,
  ruangLokal,
  ServerPwa,
  SiklusDaemon,
  type Slot,
  StatusDaemon,
  segarkanMirror,
  siapkanDirStatus,
  siapkanMirror,
  sumberArahanDaemon,
} from "../src/index.js";
import { commit, dirBaru, g } from "./git/helpers.js";
import { BINER_PALSU } from "./helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: palsu
type Apa = any;

const cairn = (p: string) =>
  import(/* @vite-ignore */ new URL(`../../cairn/src/${p}`, import.meta.url).href);
const { buatApp } = await cairn("http/app.ts");
const { Ledger } = await cairn("service/ledger.ts");
const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};
const REPO = "adamramadhn/seneschal-oss";
const AKUN = "seneschal-bot";
const PEKERJA = join(dirname(fileURLToPath(import.meta.url)), "pekerja-palsu.mjs");
const RENCANA = {
  judul: "Tambah fitur",
  ringkasan: "fitur baru di src",
  kriteria: ["fitur ada"],
  cakupan: { berkas: ["src/**", "packages/fitur/**"], maks_baris: 200 },
  sensitif: true,
  anak: [],
};

/** "GitHub" palsu di atas repo bare `asal`: push/PR/CI/merge sungguhan (git), metadata dari keadaan. */
function githubPalsu(asal: string, mirror: string, ci: { gagal: boolean }) {
  const pr = new Map<string, number>();
  const merged = new Map<number, { oid: string }>();
  const shaTask = new Map<string, string>();
  const kepala = (t: string) => g(asal, "rev-parse", `refs/heads/seneschal/${t}`);
  const gh: KlienGitHub & KlienGitHubAntrean = {
    async push(task) {
      g(mirror, "push", "-q", asal, `refs/karantina/${task}:refs/heads/seneschal/${task}`);
      shaTask.set(kepala(task), task);
    },
    async bukaPR(task) {
      if (!pr.has(task)) pr.set(task, 6 + pr.size + 1);
      const n = pr.get(task) as number;
      return { nomor: n, url: `https://github.com/${REPO}/pull/${n}` };
    },
    async logCI() {
      return null;
    },
    async metadataPR(n) {
      const task = [...pr.entries()].find(([, v]) => v === n)?.[0] as string;
      const m = merged.get(n);
      return {
        number: n,
        url: `https://github.com/${REPO}/pull/${n}`,
        state: m ? "MERGED" : "OPEN",
        isDraft: false,
        isCrossRepository: false,
        baseRefName: "main",
        headRefName: `seneschal/${task}`,
        headRefOid: kepala(task),
        headRepository: { name: "seneschal-oss" },
        headRepositoryOwner: { login: "adamramadhn" },
        mergedBy: m ? { login: AKUN } : null,
        mergeCommit: m ? { oid: m.oid } : null,
      };
    },
    async runCI(sha) {
      const task = shaTask.get(sha) as string;
      const n = pr.get(task) as number;
      return [
        {
          run: {
            id: 10,
            path: ".github/workflows/ci.yml",
            event: "pull_request",
            run_attempt: 1,
            status: "completed",
            head_sha: sha,
            repository: { full_name: REPO },
            head_repository: { full_name: REPO },
            head_branch: `seneschal/${task}`,
            pull_requests: [
              { number: n, base: { ref: "main" }, head: { ref: `seneschal/${task}` } },
            ],
          },
          job: [
            {
              id: 3,
              name: "test",
              status: "completed",
              conclusion: ci.gagal ? "failure" : "success",
              head_sha: sha,
              run_id: 10,
              run_attempt: 1,
            },
          ],
        },
      ];
    },
    async merge(n, sha) {
      const task = [...pr.entries()].find(([, v]) => v === n)?.[0] as string;
      if (kepala(task) !== sha) throw Object.assign(new Error("x"), { kode: "MERGE_DITOLAK" });
      const w = dirBaru();
      g(w, "clone", "-q", asal, "k");
      const k = join(w, "k");
      g(k, "merge", "-q", "--no-ff", "-m", `Merge PR #${n}`, `origin/seneschal/${task}`);
      g(k, "push", "-q", "origin", "HEAD:main");
      merged.set(n, { oid: g(k, "rev-parse", "HEAD") });
    },
  };
  return gh;
}

async function dunia(
  o: {
    maksHarian?: number;
    maksMulai?: number;
    unitSisa?: string[];
    /** #90 W1: sumber unit yang TAK memuat sesi siklus ini (unit belum/tak lagi terlihat). */
    unitKosong?: boolean;
    peluncurPekerja?: Apa;
    peluncurReviewer?: Apa;
    antrean?: (asli: Apa) => Apa;
    rencana?: unknown;
    /** Isi `AGENTS.md` di `main` awal (Z16). */
    agentsMd?: string;
    /** Pilot M7: mirror baru di-`init` tanpa fetch (instalasi produksi baru). */
    mirrorKosong?: boolean;
    /** Pembungkus `MirrorAntrean` (mis. `segarkanMain` yang gagal). */
    mirror?: (asli: Apa) => Apa;
    /** W3 #111: peluncur per slot (produksi). */
    peluncurSlot?: (slot: Slot) => Apa;
    /** W3 #111: pembungkus ruang lokal (mis. jalur sesi + headPasca seperti produksi). */
    ruang?: (asli: KonfigSiklus["ruang"]) => KonfigSiklus["ruang"];
    /** Gerbang kuota mingguan (produksi: `GerbangKuota`); tanpa = tanpa gerbang. */
    kuota?: KuotaSiklus;
    /** Hook akhir pohon sesi (produksi: `akhiriPohonSetelahSesi`). */
    akhiriPohon?: KonfigSiklus["akhiriPohon"];
  } = {},
) {
  const akar = dirBaru();
  const kerja = join(akar, "awal");
  mkdirSync(kerja);
  g(kerja, "init", "-q", "-b", "main");
  mkdirSync(join(kerja, ".github/workflows"), { recursive: true });
  writeFileSync(join(kerja, ".github/workflows/ci.yml"), "on: pull_request\n");
  if (o.agentsMd !== undefined) writeFileSync(join(kerja, "AGENTS.md"), o.agentsMd);
  commit(kerja, "README.md", "halo\n", "awal");
  const asal = join(akar, "asal.git");
  g(akar, "init", "-q", "--bare", "-b", "main", asal);
  g(kerja, "push", "-q", asal, "main");
  const k = konfigGit({ batasWaktuMs: 30_000 });
  const mirrorPath = join(akar, "mirror.git");
  await siapkanMirror(k, mirrorPath);
  if (!o.mirrorKosong) await segarkanMirror(k, mirrorPath, asal);
  const dirStatus = join(akar, "status");
  siapkanDirStatus(dirStatus);
  const kendali = new KendaliJeda(dirStatus);
  kendali.lanjut();
  const harian = new PenghitungHarian(dirStatus, o.maksHarian ?? 50);
  harian.reset();
  const l = Ledger.buka(":memory:");
  const app = buatApp({ ledger: l, token: TOKEN });
  const p = l.projects.create(
    { peran: "agent", pelaku: "uji" },
    { nama: "x", tujuan: "y", repo: REPO },
  );
  const http = (peran: keyof typeof TOKEN) =>
    new KlienCairnHttp({
      url: "http://cairn.lokal",
      token: TOKEN[peran],
      mc2: true,
      fetch: ((u: URL, init: RequestInit) => app.request(u.toString(), init)) as Apa,
    });
  const putus = (id: string, keputusan: "setuju" | "tolak" = "setuju") =>
    http("owner").kirimApi("POST", `/ledger/approvals/${id}/decide`, {
      keputusan,
      ...(keputusan === "tolak" && { catatan: "tidak" }),
    });
  const ci = { gagal: false };
  const status = StatusDaemon.memori();
  const log: Record<string, unknown>[] = [];
  const alarm: Record<string, unknown>[] = [];
  const netral = (nama: string, skenario?: string) => {
    const d = join(akar, `netral-${nama}`);
    mkdirSync(d);
    if (skenario) writeFileSync(join(d, "skenario"), skenario);
    return d;
  };
  const dirLog = join(akar, "log");
  mkdirSync(dirLog, { mode: 0o700 });
  const dasar = {
    peluncur: new PeluncurLokal(),
    lokalDisengaja: true as const,
    dirLog,
    effort: "high" as const,
    batasWaktuDetik: 30,
    envSumber: { PATH: process.env.PATH },
  };
  // Unit sisa (mis. dari proses daemon sebelumnya) + sesi siklus ini, seperti `SumberUnitSystemd`.
  const unit = o.unitKosong
    ? { daftarUnitAktif: async () => [] as string[] }
    : o.unitSisa && {
        daftarUnitAktif: async () => [
          ...(o.unitSisa as string[]),
          ...s.berjalan().map((b) => `seneschal-sesi-${b.slot}@${b.sesi}.service`),
        ],
      };
  const s: SiklusDaemon = new SiklusDaemon({
    ...(unit && { unit }),
    repo: REPO,
    project: p.id,
    status,
    kendali,
    harian,
    sumberDaya: async () => ({ boleh: true }),
    kirimCairn: (m, j, b, i) => http("system").kirimApi(m, j, b, i),
    antrean: o.antrean ? o.antrean(http("system")) : http("system"),
    github: githubPalsu(asal, mirrorPath, ci),
    mirror: o.mirror ? o.mirror(mirrorGit(k, mirrorPath, asal)) : mirrorGit(k, mirrorPath, asal),
    git: k,
    mirrorPath,
    dirKarantina: (() => {
      const d = join(akar, "karantina");
      mkdirSync(d, { mode: 0o700 });
      return d;
    })(),
    wajib: ["test"],
    alarm: alarmJournal((a) => void alarm.push(a)),
    holder: "uji",
    akunDaemon: AKUN,
    batasTungguMs: 3_600_000,
    ruang: o.ruang
      ? o.ruang(ruangLokal(join(akar, "spool"), k))
      : ruangLokal(join(akar, "spool"), k),
    ...(o.peluncurSlot && { peluncurSlot: o.peluncurSlot }),
    ...(o.kuota && { kuota: o.kuota }),
    ...(o.akhiriPohon && { akhiriPohon: o.akhiriPohon }),
    sesi: {
      pekerja: {
        ...dasar,
        cwdNetral: netral("pekerja"),
        model: "sonnet",
        biner: PEKERJA,
        ...(o.peluncurPekerja && { peluncur: o.peluncurPekerja }),
      },
      reviewer: {
        ...dasar,
        cwdNetral: netral("rev", "review-aman"),
        model: "opus",
        biner: BINER_PALSU,
        ...(o.peluncurReviewer && { peluncur: o.peluncurReviewer }),
      },
      perencana: {
        ...dasar,
        cwdNetral: netral("plan", "rencana"),
        model: "opus",
        biner: BINER_PALSU,
      },
    },
    idSesi: () => randomUUID(),
    maksMulai: o.maksMulai ?? 4,
    catat: (x) => void log.push(x),
  });
  /** Satu langkah + tunggu sesi latar. */
  const putar = async () => {
    await s.langkah();
    await s.tunggu();
  };
  /** Permintaan → rencana diterapkan → spec + kontrak disetujui pemilik; kembalian = task induk. */
  const siapTask = async () => {
    const pm = status.buatPermintaan({
      repo: REPO,
      project: p.id,
      teks: `tambah fitur\nrencana-uji: ${JSON.stringify(o.rencana ?? RENCANA)}`,
    });
    await putar();
    const ids = status.idEpoch(pm, 0);
    await putus(ids.spec as string);
    await putus(ids.kontrak as string);
    return ids.induk as string;
  };
  const skenarioRev = (x: string) => writeFileSync(join(akar, "netral-rev", "skenario"), x);
  return {
    akar,
    asal,
    l,
    p,
    s,
    status,
    putus,
    putar,
    log,
    alarm,
    ci,
    kendali,
    harian,
    siapTask,
    skenarioRev,
    http,
  };
}

describe("SiklusDaemon (M5a2): perencana → kartu → pekerja → bundle → CI → reviewer → kartu sensitif → enqueue → merge", () => {
  it("ujung ke ujung dengan biner palsu + Cairn lokal: task merged di main lewat gerbang lengkap", async () => {
    const d = await dunia();
    const pm = d.status.buatPermintaan({
      repo: REPO,
      project: d.p.id,
      teks: `tambah fitur\nrencana-uji: ${JSON.stringify(RENCANA)}`,
    });
    // 1. Perencana → task + kartu spec/kontrak system.
    await d.putar();
    expect(d.status.permintaan(pm)?.status).toBe("diterapkan");
    const ids = d.status.idEpoch(pm, 0);
    const task = ids.induk as string;
    // Belum disetujui pemilik: tak ada alur.
    await d.putar();
    expect(d.status.alur(task)).toBeNull();
    // 2. Pemilik menyetujui spec + kontrak → task naik ke build → pekerja → PR → CI hijau.
    await d.putus(ids.spec as string);
    await d.putus(ids.kontrak as string);
    await d.putar(); // temukan + pekerja
    expect(d.status.alur(task)).toMatchObject({ fase: "ci", pr: 7 });
    await d.putar(); // CI hijau → review; reviewer jalan
    expect(d.status.alur(task)).toMatchObject({ fase: "pemilik" });
    // 3. Kartu sensitif (src/** sensitif, Y6) menunggu pemilik.
    await d.putar();
    expect(d.status.alur(task)?.fase).toBe("pemilik");
    const kartu = d.l.approvals
      .list({ project: d.p.id })
      .find((a: Apa) => a.jenis === "sensitif" && a.task === task) as Apa;
    expect(kartu.kartu.head_sha).toBe(d.status.alur(task)?.head);
    await d.putus(kartu.id);
    // 4. Enqueue → antrean (gerbang M3c lengkap, butir 1–8) → merge, dalam satu langkah.
    await d.putar();
    expect(d.status.alur(task)?.fase).toBe("selesai");
    const fase = d.log.filter((x) => x.kejadian === "alur" && x.task === task).map((x) => x.ke);
    expect(fase).toEqual(["ci", "review", "pemilik", "antre", "selesai"]);
    expect(d.log).toContainEqual(
      expect.objectContaining({ kejadian: "antrean", aksi: "merged", task }),
    );
    expect((d.l.tasks.get(task) as Apa).status).toBe("merged");
    // main asal memuat berkas pekerja.
    expect(g(d.asal, "show", "main:src/fitur.ts")).toContain("fitur");
    expect(d.alarm).toEqual([]);
    // Sesi tercatat: perencana, pekerja, reviewer; reviewer ≠ penulis.
    const jenis = d.status.sesiTask(task).map((x) => x.jenis);
    expect(jenis).toEqual(["pekerja", "reviewer"]);
  });

  it("#81 W1-lanjutan: spec baru masih waiting → reviewer TAK dijadwalkan (tanpa sesi/jatah/coba); disetujui → review jalan", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    d.skenarioRev("review-aman");
    await d.putar(); // pekerja → PR
    expect(d.status.alur(task)).toMatchObject({ fase: "ci" });
    // Pemilik diminta menyetujui spec baru (kriteria sama): Cairn mencatatnya `waiting` dulu.
    const sys = klienApproval((m, j, b, i) => d.http("system").kirimApi(m, j, b, i));
    const spec = kartuSpec({ keputusan: "Spec?", konteks: "x", kriteria: RENCANA.kriteria });
    if (!spec.ok) throw new Error("kartu");
    const apr = await sys.buatApproval({ task, jenis: "spec", kartu: spec.kartu });
    const sesi = d.status.sesiTask(task).length;
    const harian = d.harian.periksa();
    await d.putar(); // CI hijau → review; reviewer tak dijadwalkan
    await d.putar();
    expect(d.status.alur(task)).toMatchObject({ fase: "review", coba: 0, putaran: 0 });
    expect(d.status.sesiTask(task)).toHaveLength(sesi);
    expect(d.harian.periksa()).toEqual(harian);
    expect(d.alarm).toEqual([]);
    await d.putus(apr);
    await d.putar(); // reviewer jalan → AMAN → pemilik
    expect(d.status.alur(task)).toMatchObject({ fase: "pemilik" });
  });

  it("#90: spec baru waiting di fase pekerja → pekerja TAK dijadwalkan; disetujui → pekerja jalan", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    d.status.mulaiAlur(task, REPO);
    const sys = klienApproval((m, j, b, i) => d.http("system").kirimApi(m, j, b, i));
    const spec = kartuSpec({ keputusan: "Spec?", konteks: "x", kriteria: RENCANA.kriteria });
    if (!spec.ok) throw new Error("kartu");
    const apr = await sys.buatApproval({ task, jenis: "spec", kartu: spec.kartu });
    const harian = d.harian.periksa();
    await d.putar();
    await d.putar();
    expect(d.status.alur(task)).toMatchObject({ fase: "pekerja", coba: 0, putaran: 0 });
    expect(d.status.sesiTask(task)).toEqual([]);
    expect(d.harian.periksa()).toEqual(harian);
    expect(d.alarm).toEqual([]);
    await d.putus(apr);
    await d.putar();
    expect(d.status.alur(task)).toMatchObject({ fase: "ci", pr: 7 });
  });

  it("penjaga repo: alur milik repo LAIN tak dijadwalkan, dicatat sekali, tak dihapus; alur repo sendiri tetap jalan", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    d.status.mulaiAlur(task, REPO);
    d.status.mulaiAlur("T-99", "adamramadhn/lain-oss");
    await d.putar();
    await d.putar();
    expect(d.status.alur("T-99")).toMatchObject({ fase: "pekerja", repo: "adamramadhn/lain-oss" });
    expect(d.status.sesiTask("T-99")).toEqual([]);
    expect(d.log.filter((x) => x.kejadian === "alur_repo_lain_dilewati")).toEqual([
      expect.objectContaining({ task: "T-99", repo: "adamramadhn/lain-oss" }),
    ]);
    // Satu alarm sekali per task (bukan tiap siklus), supaya pemilik tahu baris lama tak diproses.
    expect(d.alarm).toHaveLength(1);
    expect(d.alarm[0]).toMatchObject({ task: "T-99", kode: "ALUR_REPO_LAIN" });
    expect(d.status.alur(task)?.fase).not.toBe("pekerja"); // alur repo sendiri tetap berjalan
  });

  it("pilot M7: mirror instalasi baru KOSONG → perencana & pekerja menyegarkan main dulu (bukan BASIS_GAGAL)", async () => {
    const d = await dunia({ mirrorKosong: true });
    const task = await d.siapTask();
    await d.putar();
    expect(d.status.alur(task)).toMatchObject({ fase: "ci", pr: 7 });
    expect(d.log.filter((x) => String(x.kode ?? "").startsWith("BASIS_GAGAL"))).toEqual([]);
    expect(d.alarm).toEqual([]);
  });

  it("pilot M7: main maju sesudah perencanaan → basis pekerja = ujung main TERBARU (mirror disegarkan pekerja)", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    const kerja = join(d.akar, "maju");
    g(d.akar, "clone", "-q", d.asal, kerja);
    commit(kerja, "CATATAN.md", "maju\n", "main maju");
    g(kerja, "push", "-q", "origin", "main");
    const baru = g(kerja, "rev-parse", "HEAD").trim();
    await d.putar();
    expect(d.status.alur(task)).toMatchObject({ fase: "ci", pr: 7 });
    // Kepala PR (karantina → cabang seneschal/T-n di asal) berleluhur commit main terbaru.
    g(d.asal, "merge-base", "--is-ancestor", baru, `refs/heads/seneschal/${task}`);
  });

  it("pilot M7: segarkan main GAGAL (jaringan) pada mirror berisi → dicatat mirror_segar_gagal, pekerja tetap jalan", async () => {
    let gagal = false;
    const d = await dunia({
      mirror: (asli: Apa) => ({
        ...asli,
        segarkanMain: () =>
          gagal
            ? Promise.reject(Object.assign(new Error("x"), { kode: "GIT_GAGAL" }))
            : asli.segarkanMain(),
      }),
    });
    const task = await d.siapTask();
    gagal = true;
    await d.putar();
    expect(d.log).toContainEqual(
      expect.objectContaining({ kejadian: "mirror_segar_gagal", kunci: task, kode: "GIT_GAGAL" }),
    );
    expect(d.status.alur(task)).toMatchObject({ fase: "ci", pr: 7 });
  });

  it("#90: putusan reviewer tak sah (permanen, sementara=false) → berhenti + alarm, bukan review_gagal berulang", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    d.skenarioRev("review-sha-beda");
    await d.putar(); // pekerja → PR
    await d.putar(); // CI hijau → review → keluaran SHA lain
    expect(d.status.alur(task)).toMatchObject({ fase: "berhenti", kode: "KELUARAN_SHA_BEDA" });
    expect(d.alarm).toContainEqual(expect.objectContaining({ task, kode: "KELUARAN_SHA_BEDA" }));
    expect(d.status.sesiTask(task).filter((s) => s.jenis === "reviewer")).toHaveLength(1);
  });

  it("#90 W1: unit sesi belum terlihat → slot sesi berjalan tetap terisi; langkah() tak tumpang tindih", async () => {
    let lepas = () => {};
    const tahan = new Promise<void>((r) => {
      lepas = r;
    });
    const d = await dunia({
      maksMulai: 64,
      unitKosong: true,
      rencana: {
        ...RENCANA,
        anak: [1, 2, 3].map((i) => ({
          judul: `Anak ${i}`,
          kriteria: ["anak ada"],
          cakupan: { berkas: [`src/anak${i}/**`], maks_baris: 50 },
          sensitif: true,
        })),
      },
      peluncurPekerja: {
        jalankan: async () => {
          await tahan;
          return { jenis: "spawn_gagal", alasan: "UJI" };
        },
      },
    });
    // Satu permintaan → induk + 3 anak (mewarisi spec/kontrak induk): 4 task pekerja tanpa `putar()`
    // (yang menunggu sesi tertahan).
    await d.siapTask();
    await d.s.langkah();
    await d.s.langkah();
    await Promise.all([d.s.langkah(), d.s.langkah()]);
    const pekerja = () => d.s.berjalan().filter((b) => b.jenis === "pekerja");
    expect(
      pekerja()
        .map((b) => b.slot)
        .sort(),
    ).toEqual(["p1", "p2"]);
    const mulai = d.log.filter((x) => x.kejadian === "sesi_mulai" && x.jenis === "pekerja");
    expect(mulai).toHaveLength(2); // tak pernah dua sesi di satu slot
    expect(d.log).toContainEqual({ kejadian: "langkah_tumpang" });
    lepas();
    await d.s.tunggu();
  });

  it("#90 W1: spawn ditolak SLOT_AKTIF (unit lain di slot) → tak menghabiskan coba pekerja", async () => {
    const d = await dunia({
      peluncurPekerja: { jalankan: async () => ({ jenis: "spawn_gagal", alasan: "SLOT_AKTIF" }) },
    });
    const task = await d.siapTask();
    for (let i = 0; i < 4; i++) await d.putar();
    expect(d.status.alur(task)).toMatchObject({ fase: "pekerja", coba: 0 });
    expect(d.log).toContainEqual(
      expect.objectContaining({
        kejadian: "giliran_tanpa_coba",
        task,
        kode: "SPAWN_GAGAL:SLOT_AKTIF",
      }),
    );
    expect(d.alarm).toEqual([]);
  });

  it("akhir pohon: hook dipanggil SESUDAH alur sesi selesai (PR terbuat), selagi sesi masih berjalan; setiap sesi satu kali", async () => {
    const panggil: { slot: Slot; sesi: string; berjalan: boolean; selesai: boolean }[] = [];
    let d: Apa;
    d = await dunia({
      akhiriPohon: async (slot, sesi) => {
        panggil.push({
          slot,
          sesi,
          berjalan: d.s.berjalan().some((b: Apa) => b.sesi === sesi),
          selesai: d.status.sesiDenganId(sesi)?.selesaiMs != null,
        });
      },
    });
    const task = await d.siapTask();
    await d.putar();
    expect(d.status.alur(task)).toMatchObject({ fase: "ci", pr: 7 });
    const pekerja = d.status.sesiTask(task).find((x: Apa) => x.jenis === "pekerja") as Apa;
    const hook = panggil.filter((x) => x.sesi === pekerja.sesi);
    expect(hook).toEqual([
      { slot: pekerja.slot, sesi: pekerja.sesi, berjalan: true, selesai: true },
    ]);
    // Perencana juga diakhiri (satu kali per sesi); tak ada sesi ganda.
    expect(new Set(panggil.map((x) => x.sesi)).size).toBe(panggil.length);
    expect(d.s.berjalan()).toEqual([]);
  });

  it("akhir pohon yang melempar/menggantung-gagal tak merusak alur: PR tetap terbuat dan slot dilepas", async () => {
    const d = await dunia({
      akhiriPohon: async () => {
        throw new Error("start gagal");
      },
    });
    const task = await d.siapTask();
    await d.putar();
    expect(d.status.alur(task)).toMatchObject({ fase: "ci", pr: 7 });
    expect(d.s.berjalan()).toEqual([]);
  });

  it("#90 S1: alur `antre` tersangkut dicocokkan dengan item antrean Cairn (merged/halted)", async () => {
    let item: Apa[] = [];
    const d = await dunia({
      antrean: (asli) =>
        Object.assign(Object.create(asli), {
          daftar: async () => [...(await asli.daftar()), ...item],
        }),
    });
    const head = "a".repeat(40);
    for (const t of ["T-91", "T-92"]) {
      d.status.mulaiAlur(t, REPO);
      for (const p of [
        { jenis: "pr", pr: 7, head },
        { jenis: "ci_hijau", head },
        { jenis: "putusan", head, putusan: "aman" },
        { jenis: "antre" },
      ] as Apa[])
        d.status.terapkanAlur(t, p);
    }
    item = [
      { task: "T-91", repo: REPO, status: "merged", urutan: 1, diperbarui: "x" },
      { task: "T-92", repo: REPO, status: "halted", urutan: 2, diperbarui: "x" },
    ];
    await d.s.langkah();
    expect(d.status.alur("T-91")).toMatchObject({ fase: "selesai" });
    expect(d.status.alur("T-92")).toMatchObject({ fase: "berhenti", kode: "HALTED:CAIRN_HALTED" });
  });

  it("penjaga repo: baris repo LAIN di fase ci/pemilik/antre tak disentuh (walau Cairn punya item merged repo ini, task sama)", async () => {
    let item: Apa[] = [];
    const d = await dunia({
      antrean: (asli) =>
        Object.assign(Object.create(asli), {
          daftar: async () => [...(await asli.daftar()), ...item],
        }),
    });
    const LAIN = "adamramadhn/lain-oss";
    const head = "a".repeat(40);
    const urut: Record<string, Apa[]> = {
      "T-93": [{ jenis: "pr", pr: 7, head }],
      "T-94": [
        { jenis: "pr", pr: 7, head },
        { jenis: "ci_hijau", head },
        { jenis: "putusan", head, putusan: "aman" },
      ],
      "T-95": [
        { jenis: "pr", pr: 7, head },
        { jenis: "ci_hijau", head },
        { jenis: "putusan", head, putusan: "aman" },
        { jenis: "antre" },
      ],
    };
    for (const [t, ps] of Object.entries(urut)) {
      d.status.mulaiAlur(t, LAIN);
      for (const x of ps) d.status.terapkanAlur(t, x);
    }
    const fase = (t: string) => d.status.alur(t)?.fase;
    expect(["T-93", "T-94", "T-95"].map(fase)).toEqual(["ci", "pemilik", "antre"]);
    item = ["T-93", "T-94", "T-95"].map((t, i) => ({
      task: t,
      repo: REPO,
      status: "merged",
      urutan: i + 1,
      diperbarui: "x",
    }));
    const awal = ["T-93", "T-94", "T-95"].map((t) => JSON.stringify(d.status.alur(t)));
    await d.putar();
    await d.putar();
    expect(["T-93", "T-94", "T-95"].map((t) => JSON.stringify(d.status.alur(t)))).toEqual(awal);
    expect(d.status.sesiTask("T-93")).toEqual([]);
    // Satu alarm per task (bukan tiap siklus), memuat repo baris.
    expect(d.alarm.filter((a) => a.kode === "ALUR_REPO_LAIN")).toHaveLength(3);
    expect(d.alarm[0]).toMatchObject({ kode: "ALUR_REPO_LAIN", repoAlur: LAIN });
  });

  it("#90 S3: perbaikan dari gerbang (KP-2 tak dinamai) → brief putaran berikutnya memuat kode + penjelasan gerbang", async () => {
    const d = await dunia({ rencana: { ...RENCANA, kriteria: ["fitur ada", "fitur kedua ada"] } });
    const task = await d.siapTask();
    await d.putar(); // pekerja → PR (tes hanya KP-1)
    await d.putar(); // CI hijau → review AMAN → pemilik
    await d.putar(); // pasca: butir 7 KP-2 hilang → perbaikan → pekerja putaran 1 (tick yang sama)
    expect(d.log).toContainEqual(
      expect.objectContaining({
        kejadian: "alur",
        task,
        dari: "pemilik",
        ke: "pekerja",
        kode: "GERBANG:PENERIMAAN:PENERIMAAN_TAK_DINAMAI:KP-2",
      }),
    );
    expect(d.status.alur(task)).toMatchObject({ putaran: 1 });
    const brief = readFileSync(join(d.akar, "netral-pekerja", "brief.txt"), "utf8");
    expect(brief).toContain("GERBANG:PENERIMAAN:PENERIMAAN_TAK_DINAMAI:KP-2");
    expect(brief).toContain("penanda KP-<i>");
    expect(brief).toContain("gerbang merge daemon");
  });

  it("rate limit (riset ToS): reviewer BATAS_LAJU → tanpa coba, penjadwal ditunda sampai resetsAt, satu alarm", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    d.skenarioRev("review-batas-laju");
    await d.putar(); // pekerja → PR
    await d.putar(); // CI hijau → review → limit
    expect(d.status.alur(task)).toMatchObject({ fase: "review", coba: 0 });
    // resetsAt (2030) jauh di depan → dibatasi plafon JEDA_LAJU_MAKS_MS (8 hari) dari saat limit.
    expect(d.s.jedaBatasLaju()).toBeGreaterThan(Date.now() + JEDA_LAJU_MAKS_MS - 60_000);
    expect(d.s.jedaBatasLaju()).toBeLessThanOrEqual(Date.now() + JEDA_LAJU_MAKS_MS);
    const sesi = d.status.sesiTask(task).length;
    await d.putar();
    await d.putar();
    expect(d.status.sesiTask(task)).toHaveLength(sesi); // tak ada sesi baru selama jeda
    expect(d.alarm.filter((a) => a.kode === "BATAS_LAJU")).toHaveLength(1);
    expect(d.log).toContainEqual(expect.objectContaining({ kejadian: "jeda_batas_laju" }));
  });

  it("#90 r1 (4): spawn reviewer ditolak SLOT_AKTIF → tak menghabiskan coba reviewer", async () => {
    const d = await dunia({
      peluncurReviewer: { jalankan: async () => ({ jenis: "spawn_gagal", alasan: "SLOT_AKTIF" }) },
    });
    const task = await d.siapTask();
    await d.putar(); // pekerja → PR
    for (let i = 0; i < 4; i++) await d.putar(); // CI hijau → review berulang kali kena SLOT_AKTIF
    expect(d.status.alur(task)).toMatchObject({ fase: "review", coba: 0 });
    expect(d.log).toContainEqual(
      expect.objectContaining({
        kejadian: "giliran_tanpa_coba",
        task,
        kode: "SPAWN_GAGAL:SLOT_AKTIF",
      }),
    );
    expect(d.alarm).toEqual([]);
  });

  it("Z16: aturan repo brief pekerja/reviewer dibaca dari main MIRROR (AGENTS.md, lalu README.md)", async () => {
    const d = await dunia({ agentsMd: "ATURAN-REPO-UJI: tes wajib hijau\n" });
    const task = await d.siapTask();
    await d.putar(); // pekerja
    await d.putar(); // CI hijau → reviewer
    expect(d.status.alur(task)?.fase).toBe("pemilik");
    const pekerja = readFileSync(join(d.akar, "netral-pekerja", "brief.txt"), "utf8");
    expect(pekerja).toContain("ATURAN-REPO-UJI");
    const rev = JSON.parse(readFileSync(join(d.akar, "netral-rev", "echo.json"), "utf8")).stdin;
    expect(rev).toContain("ATURAN-REPO-UJI");
    const e = await dunia();
    const t2 = await e.siapTask();
    await e.putar();
    expect(e.status.alur(t2)?.fase).toBe("ci");
    expect(readFileSync(join(e.akar, "netral-pekerja", "brief.txt"), "utf8")).toContain("halo");
  });

  it("#109 S1: PR mengubah AGENTS.md → brief reviewer & perencana tetap memuat versi main (bukan head PR)", async () => {
    const d = await dunia({ agentsMd: "ATURAN-MAIN: tes wajib hijau\n" });
    writeFileSync(join(d.akar, "netral-pekerja", "skenario"), "pr-aturan");
    const task = await d.siapTask(); // perencana jalan di sini
    const rencana = JSON.parse(
      readFileSync(join(d.akar, "netral-plan", "echo.json"), "utf8"),
    ).stdin;
    expect(rencana).toContain("ATURAN-MAIN");
    await d.putar(); // pekerja: PR memuat AGENTS.md palsu
    await d.putar(); // CI hijau → reviewer
    expect(d.status.sesiTask(task).map((s) => s.jenis)).toContain("reviewer");
    const rev = JSON.parse(readFileSync(join(d.akar, "netral-rev", "echo.json"), "utf8")).stdin;
    expect(rev).toContain("ATURAN-MAIN");
    // Isi AGENTS.md PR boleh muncul HANYA sebagai patch (data diff), tak pernah di bagian aturan repo.
    const bagianAturan = rev.slice(rev.indexOf("## Aturan repo dari `main`"));
    expect(bagianAturan).toContain("ATURAN-MAIN");
    expect(bagianAturan).not.toContain("ATURAN-PALSU-DARI-PR");
  });

  it("S4: jeda di antara penjadwalan dan spawn → giliran tak dimulai (DIJEDA), tanpa coba", async () => {
    let dipanggil = 0;
    const d = await dunia({
      peluncurPekerja: {
        jalankan: async () => {
          dipanggil++;
          return { jenis: "spawn_gagal", alasan: "UJI" };
        },
      },
    });
    const task = await d.siapTask();
    await d.s.langkah(); // pekerja dijadwalkan (sesi persiapan berjalan di latar)
    expect(d.s.berjalan()).toHaveLength(1);
    d.kendali.jeda(); // pemilik menjeda SEBELUM sesi menyalakan unit
    await d.s.tunggu();
    expect(dipanggil).toBe(0);
    expect(d.status.alur(task)).toMatchObject({ fase: "pekerja", coba: 0 });
    expect(d.log).toContainEqual(
      expect.objectContaining({ kejadian: "giliran_tanpa_coba", task, kode: "DIJEDA" }),
    );
  });

  it("S4: henti paksa slot (batalkanSesi) memotong sesi sebelum DAN sesudah unit menyala; tanpa coba", async () => {
    let dipanggil = 0;
    let masuk = () => {};
    const sudahMasuk = new Promise<void>((r) => {
      masuk = r;
    });
    const d = await dunia({
      maksMulai: 64,
      peluncurPekerja: {
        jalankan: (s: Apa) =>
          new Promise((ok) => {
            dipanggil++;
            masuk();
            if (s.sinyal?.aborted) return ok({ jenis: "dibatalkan" });
            s.sinyal?.addEventListener("abort", () => ok({ jenis: "dibatalkan" }), { once: true });
          }),
      },
    });
    const task = await d.siapTask();
    // (a) sebelum unit menyala: abort segera sesudah dijadwalkan.
    await d.s.langkah();
    expect(d.s.batalkanSesi("p1")).toBe(1);
    await d.s.tunggu();
    expect(dipanggil).toBe(0);
    expect(d.status.alur(task)).toMatchObject({ fase: "pekerja", coba: 0 });
    // (b) sesudah unit menyala (peluncur sedang berjalan).
    await d.s.langkah();
    await sudahMasuk;
    expect(d.s.batalkanSesi("semua")).toBe(1);
    await d.s.tunggu();
    expect(dipanggil).toBe(1);
    expect(d.status.alur(task)).toMatchObject({ fase: "pekerja", coba: 0 });
    expect(
      d.log.filter((x) => x.kejadian === "giliran_tanpa_coba" && x.kode === "DIBATALKAN"),
    ).toHaveLength(2);
    expect(d.s.batalkanSesi("semua")).toBe(0);
  });

  it("task dibatalkan di Cairn: alur berjalan berhenti TASK_DIBATALKAN (sesi dibatalkan, tanpa alarm), tak dijadwalkan lagi", async () => {
    let dipanggil = 0;
    let masuk = () => {};
    const sudahMasuk = new Promise<void>((r) => {
      masuk = r;
    });
    const d = await dunia({
      peluncurPekerja: {
        jalankan: (s: Apa) =>
          new Promise((ok) => {
            dipanggil++;
            masuk();
            if (s.sinyal?.aborted) return ok({ jenis: "dibatalkan" });
            s.sinyal?.addEventListener("abort", () => ok({ jenis: "dibatalkan" }), { once: true });
          }),
      },
    });
    const task = await d.siapTask();
    await d.s.langkah(); // temukan → build + alur pekerja; sesi pekerja mulai
    await sudahMasuk;
    expect(d.status.alur(task)).toMatchObject({ fase: "pekerja" });
    d.l.tasks.batalkan({ peran: "owner", pelaku: "pemilik" }, task, { alasan: "duplikat" });
    await d.s.langkah();
    await d.s.tunggu();
    expect(d.status.alur(task)).toMatchObject({ fase: "berhenti", kode: "TASK_DIBATALKAN" });
    expect(d.log).toContainEqual({ kejadian: "sesi_dibatalkan", target: task, jumlah: 1 });
    expect(d.alarm).toEqual([]);
    for (let i = 0; i < 3; i++) await d.putar();
    expect(dipanggil).toBe(1);
    expect(d.status.alur(task)?.fase).toBe("berhenti");
    expect((d.l.tasks.get(task) as Apa).status).toBe("dibatalkan");
    expect(d.log.filter((x) => x.kejadian === "langkah_galat")).toEqual([]);
  });

  it("task dibatalkan sebelum ditemukan (spec+kontrak sudah disetujui) → tak pernah naik ke build / alur / sesi", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    d.l.tasks.batalkan({ peran: "owner", pelaku: "pemilik" }, task, { alasan: "duplikat" });
    for (let i = 0; i < 2; i++) await d.putar();
    expect(d.status.alur(task)).toBeNull();
    expect(d.status.sesiTask(task)).toEqual([]);
    expect((d.l.tasks.get(task) as Apa).status).toBe("dibatalkan");
    expect(d.log.filter((x) => x.kejadian === "langkah_galat")).toEqual([]);
    expect(d.alarm).toEqual([]);
  });

  it("#108 W1 e2e: reviewer limit + success BERTEKS tanpa keluaran terstruktur → BATAS_LAJU (tanpa coba/alarm berhenti)", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    d.skenarioRev("review-batas-laju-teks");
    await d.putar(); // pekerja → PR
    await d.putar(); // CI hijau → review → limit
    expect(d.status.alur(task)).toMatchObject({ fase: "review", coba: 0 });
    expect(d.s.jedaBatasLaju()).toBeGreaterThan(Date.now());
    expect(d.alarm.map((a) => a.kode)).toEqual(["BATAS_LAJU"]);
    expect(d.log).toContainEqual(
      expect.objectContaining({ kejadian: "giliran_batas_laju", task, kode: "BATAS_LAJU" }),
    );
  });

  it("#108 S2: BATAS_LAJU beruntun → jeda minimal berlipat (resetsAt lampau tak memendekkan), SATU alarm per episode", async () => {
    const d = await dunia();
    const s = d.s as Apa;
    const kini = Date.now();
    s.batasLaju({ task: "T-1", sesi: "x", resetsAtMs: 1_600_000_000_000 }); // lampau
    const j1 = d.s.jedaBatasLaju() - kini;
    expect(j1).toBeGreaterThanOrEqual(5 * 60_000 - 1000);
    expect(j1).toBeLessThan(6 * 60_000);
    s.batasLaju({ task: "T-1", sesi: "x", resetsAtMs: 1_600_000_000_000 });
    expect(d.s.jedaBatasLaju() - kini).toBeGreaterThanOrEqual(10 * 60_000 - 1000);
    for (let i = 0; i < 10; i++) s.batasLaju({ task: "T-1", sesi: "x" });
    expect(d.s.jedaBatasLaju() - Date.now()).toBeLessThanOrEqual(6 * 60 * 60_000 + 1000);
    await new Promise((r) => setTimeout(r, 0));
    expect(d.alarm.filter((a) => a.kode === "BATAS_LAJU")).toHaveLength(1);
    // Episode berakhir saat giliran benar-benar selesai bukan limit (slot sibuk/limit tak mengakhirinya).
    s.dariRunner({ kejadian: "giliran_selesai", kode: "SPAWN_GAGAL:SLOT_AKTIF" });
    s.dariRunner({ kejadian: "giliran_selesai", kode: "BATAS_LAJU" });
    expect(s.lajuBeruntun).toBe(12);
    s.dariRunner({ kejadian: "giliran_selesai", kode: undefined });
    expect(s.lajuBeruntun).toBe(0);
    s.batasLaju({ task: "T-2", sesi: "y" });
    await new Promise((r) => setTimeout(r, 0));
    expect(d.alarm.filter((a) => a.kode === "BATAS_LAJU")).toHaveLength(2); // episode baru
  });

  it("perlu perbaikan → putaran 1 (basis head X, temuan di brief) → aman → kartu → merged", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    d.skenarioRev("review-perlu");
    await d.putar(); // pekerja putaran 0 → PR
    await d.putar(); // CI → review: perlu perbaikan → pekerja putaran 1
    const a = d.status.alur(task);
    expect(a).toMatchObject({ fase: "pekerja", putaran: 1, kode: "REVIEW:PERLU_PERBAIKAN" });
    d.skenarioRev("review-aman");
    await d.putar(); // pekerja putaran 1 (commit di atas X) → PR yang sama
    expect(d.status.alur(task)).toMatchObject({ fase: "ci", putaran: 1, pr: 7 });
    expect(d.status.alur(task)?.head).not.toBe(a?.head);
    const brief = readFileSync(join(d.akar, "netral-pekerja", "brief.txt"), "utf8");
    expect(brief).toContain("Temuan reviewer putaran sebelumnya");
    expect(brief).toContain("TES_KURANG");
    expect(brief).toContain(`- basis: \`${a?.head}\``);
    await d.putar(); // CI → review aman → pemilik
    await d.putar(); // kartu sensitif untuk head putaran 1
    const kartu = d.l.approvals
      .list({ project: d.p.id })
      .filter((x: Apa) => x.jenis === "sensitif");
    expect(kartu).toHaveLength(1);
    expect(kartu[0].kartu.head_sha).toBe(d.status.alur(task)?.head);
    await d.putus(kartu[0].id);
    await d.putar();
    expect(d.status.alur(task)?.fase).toBe("selesai");
    // Z14: dua sesi pekerja (dua putaran) = penulis; reviewer bukan salah satunya.
    expect(d.status.sesiPenulis(task)).toHaveLength(2);
  });

  it("CI gagal → putaran baru; pemilik menolak kartu sensitif → berhenti + alarm, tak pernah antre", async () => {
    const d = await dunia();
    const task = await d.siapTask();
    d.ci.gagal = true;
    await d.putar(); // pekerja → PR
    await d.putar(); // CI gagal → pekerja putaran 1 (langsung dijadwalkan di langkah yang sama)
    expect(d.log).toContainEqual(
      expect.objectContaining({
        kejadian: "alur",
        task,
        dari: "ci",
        ke: "pekerja",
        kode: "CI:CI_GAGAL",
      }),
    );
    expect(d.status.alur(task)).toMatchObject({ fase: "ci", putaran: 1 });
    d.ci.gagal = false;
    await d.putar(); // CI → review aman → pemilik
    await d.putar(); // kartu sensitif
    const kartu = d.l.approvals
      .list({ project: d.p.id })
      .filter((x: Apa) => x.jenis === "sensitif");
    await d.putus(kartu.at(-1).id, "tolak");
    await d.putar();
    expect(d.status.alur(task)).toMatchObject({ fase: "berhenti", kode: "SENSITIF_DITOLAK" });
    expect(d.alarm).toEqual([
      expect.objectContaining({ task, kode: "SENSITIF_DITOLAK", pascaMerge: false }),
    ]);
    expect(d.l.queue.list?.() ?? []).toEqual([]);
  });

  it("W3 #111: peluncur PER SLOT (pekerja di p2 = peluncur p2) + Z18 cloneSesi/headPasca sampai ke reviewer & perencana → merged", async () => {
    const lokal = new PeluncurLokal();
    const dipakai: [string, string][] = [];
    const sisa = "seneschal-sesi-p1@0b5c1d2e-3f40-4a51-8b62-7c83d94ea5f6.service";
    const sesiDari = (a: readonly string[]) => a[a.indexOf("--session-id") + 1] as string;
    const ruangSesi = (akar: string, sesi: string) => join(akar, "spool", sesi);
    // Closure di bawah baru dipanggil saat siklus berjalan (sesudah `d` terisi).
    const d: Awaited<ReturnType<typeof dunia>> = await dunia({
      unitSisa: [sisa], // p1 dipegang unit sisa → pekerja WAJIB di p2
      peluncurSlot: (slot) => ({
        jalankan: async (spek: Apa) => {
          const sesi = sesiDari(spek.argumen);
          dipakai.push([slot, d.s.berjalan().find((x) => x.sesi === sesi)?.slot ?? "?"]);
          const h = await lokal.jalankan(spek);
          // Peran helper PASCA (root): catat HEAD lepas clone rev/plan ke berkas milik "root".
          if (slot === "rev" || slot === "plan") {
            const dir = ruangSesi(d.akar, sesi);
            writeFileSync(
              join(dir, "klon.head"),
              `${g(join(dir, "klon"), "rev-parse", "HEAD").trim()}\n`,
              {
                mode: 0o440,
              },
            );
          }
          return h;
        },
      }),
      ruang: (asli) => (jenis, slot, sesi, task) => {
        const r = asli(jenis, slot, sesi, task);
        if (jenis === "pekerja") return r;
        // Produksi: clone hanya ada di namespace kotak (jalur sesi, tak ada di host).
        return {
          ...r,
          clone: join(ruangSesi(d.akar, sesi), "sesi-kerja"),
          cloneSesi: true,
          headPasca: {
            berkas: join(ruangSesi(d.akar, sesi), "klon.head"),
            uidPemilik: process.getuid?.() ?? 0,
          },
        };
      },
    });
    const task = await d.siapTask();
    await d.putar(); // pekerja (p2) → PR → CI
    await d.putar(); // reviewer (rev)
    expect(d.status.alur(task)?.fase).toBe("pemilik");
    await d.putar(); // kartu sensitif dibuat
    const kartu = d.l.approvals
      .list({ project: d.p.id })
      .find((a: Apa) => a.jenis === "sensitif" && a.task === task) as Apa;
    await d.putus(kartu.id);
    await d.putar();
    expect(d.status.alur(task)?.fase).toBe("selesai");
    // Setiap giliran memakai peluncur SLOT TEMPAT sesinya dialokasikan; p1 tak pernah dipakai.
    expect(dipakai.every(([pel, slot]) => pel === slot)).toBe(true);
    expect(new Set(dipakai.map(([p]) => p))).toEqual(new Set(["plan", "p2", "rev"]));
  });

  it("S1 #111: peluncur per slot + sesi tanpa slot tercatat → galat, tak jatuh ke peluncur jenis", async () => {
    const d = await dunia({
      peluncurSlot: () => ({ jalankan: async () => ({ jenis: "spawn_gagal", alasan: "X" }) }),
    });
    expect(() => (d.s as Apa).giliran("pekerja", { clone: "/x" }, "T-404")).toThrow(
      expect.objectContaining({ kode: "KONFIG_TIDAK_VALID" }),
    );
  });

  it("K1: puncak 4 sesi (2 pekerja + 1 reviewer + 1 perencana), sisanya SLOT_PENUH; slot dilepas sesudah galat", async () => {
    const d = await dunia({ maksMulai: 64 });
    for (const t of ["T-91", "T-92", "T-93"]) d.status.mulaiAlur(t, REPO);
    const head = "a".repeat(40);
    d.status.terapkanAlur("T-93", { jenis: "pr", pr: 9, head });
    d.status.terapkanAlur("T-93", { jenis: "ci_hijau", head }); // fase review
    d.status.buatPermintaan({ repo: REPO, project: d.p.id, teks: "a" });
    d.status.buatPermintaan({ repo: REPO, project: d.p.id, teks: "b" });
    await d.s.langkah();
    const b = d.s.berjalan();
    expect(b.map((x) => x.jenis).sort()).toEqual(["pekerja", "pekerja", "perencana", "reviewer"]);
    expect(new Set(b.map((x) => x.slot))).toEqual(new Set(["p1", "p2", "rev", "plan"]));
    // Task tak ada di Cairn → sesi gagal; slot tetap dilepas.
    await d.s.tunggu();
    expect(d.s.berjalan()).toEqual([]);
  });

  it("#73 C3: unit sesi sisa (proses daemon sebelumnya) memakai slotnya; berjalan konsisten dengan slot terisi", async () => {
    const sisa = "seneschal-sesi-p1@0b5c1d2e-3f40-4a51-8b62-7c83d94ea5f6.service";
    const d = await dunia({ maksMulai: 64, unitSisa: [sisa] });
    for (const t of ["T-91", "T-92"]) d.status.mulaiAlur(t, REPO);
    await d.s.langkah();
    // Hanya p2 kosong: satu pekerja di p2, T-92 menunggu (SLOT_PENUH); tak ada dua sesi di satu slot.
    expect(d.s.berjalan()).toEqual([expect.objectContaining({ slot: "p2", jenis: "pekerja" })]);
    // Langkah berikutnya (sesi pertama mungkin sudah selesai gagal karena task tak ada di Cairn): tetap
    // paling banyak satu sesi pekerja, selalu di p2, tak pernah di p1 yang dipegang unit sisa.
    for (let i = 0; i < 3; i++) {
      await d.s.langkah();
      const b = d.s.berjalan();
      expect(b.length).toBeLessThanOrEqual(1);
      expect(b.every((x) => x.slot === "p2")).toBe(true);
    }
    await d.s.tunggu();
    expect(d.s.berjalan()).toEqual([]);
  });

  it("jeda → tak ada sesi; batas harian habis → tak ada sesi (catatMulai sebelum start)", async () => {
    const d = await dunia({ maksHarian: 1 });
    // #91 C4: daemon mencatat maks hariannya saat start → CLI kendali/PWA memakai angka yang sama.
    expect(bacaMaksHarian(d.harian.dir)).toBe(1);
    d.status.mulaiAlur("T-91", REPO);
    d.status.mulaiAlur("T-92", REPO);
    d.kendali.jeda();
    await d.s.langkah();
    expect(d.s.berjalan()).toEqual([]);
    d.kendali.lanjut();
    await d.s.langkah();
    expect(d.s.berjalan()).toHaveLength(1); // sisa harian 1
    await d.s.tunggu();
    await d.s.langkah();
    expect(d.s.berjalan()).toEqual([]); // harian habis
    expect(d.harian.periksa()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_HABIS" });
  });
});

describe("PWA v3 arahan → perencana → Cairn (ujung ke ujung)", () => {
  /** Klien baris JSON minimal ke socket PWA. */
  async function klienPwa(sock: string) {
    const s = connect(sock);
    await new Promise<void>((ok, gagal) => s.once("connect", ok).once("error", gagal));
    let sisa = "";
    const antre: ((x: Record<string, unknown>) => void)[] = [];
    s.on("data", (c) => {
      sisa += c.toString("utf8");
      for (let i = sisa.indexOf("\n"); i >= 0; i = sisa.indexOf("\n")) {
        const b = JSON.parse(sisa.slice(0, i));
        sisa = sisa.slice(i + 1);
        antre.shift()?.(b);
      }
    });
    return {
      minta: (x: Record<string, unknown>) =>
        new Promise<Record<string, unknown>>((ok) => {
          antre.push(ok);
          s.write(`${JSON.stringify({ v: 3, ...x })}\n`);
        }),
      tutup: () => s.destroy(),
    };
  }

  it("arahan saat terjeda → P-1 baru (idempoten); lanjut → perencana → task + kartu spec/kontrak system → disetujui → pekerja", async () => {
    const d = await dunia();
    d.kendali.jeda();
    const dir = mkdtempSync(join(tmpdir(), "seneschal-pwa-e2e-"));
    const srv = new ServerPwa({
      socketPath: join(dir, "pwa.sock"),
      uidPwa: 4242,
      peer: { periksa: async () => ({ uid: 4242, pid: 1, cgroup: "0::/x\n" }) },
      penyedia: new PenyediaPwaDaemon({
        kendali: d.kendali,
        harian: d.harian,
        unit: { daftarUnitAktif: async () => [] },
        penghenti: { hentikan: async () => {} },
        tugas: { tugas: async () => [] },
        arahan: sumberArahanDaemon({ status: d.status, repo: REPO, project: d.p.id }),
      }),
    });
    await srv.mulai();
    const k = await klienPwa(join(dir, "pwa.sock"));
    try {
      const teks = `tambah fitur\nrencana-uji: ${JSON.stringify(RENCANA)}`;
      const kunci = "e2e_Kunci-Arahan-0001";
      const arahan = { op: "arahan", arg: { teks, kunci } };
      expect(await k.minta({ id: "a1", ...arahan })).toEqual({
        v: 3,
        id: "a1",
        ok: true,
        hasil: { permintaan: "P-1", status: "baru" },
      });
      // Pengulangan manual (hasil tak pasti) dengan kunci sama: tak ada permintaan ganda.
      expect(await k.minta({ id: "a2", ...arahan })).toMatchObject({
        hasil: { permintaan: "P-1", status: "baru" },
      });
      expect(d.status.permintaan("P-1")).toMatchObject({ repo: REPO, project: d.p.id, teks });
      // Terjeda: perencana tidak jalan, permintaan tetap baru, tanpa sesi/jatah.
      const harian = d.harian.periksa();
      await d.putar();
      expect(d.status.sesiTask("P-1")).toEqual([]);
      expect(d.harian.periksa()).toEqual(harian);
      const daftar = async () =>
        ((await k.minta({ id: "d", op: "arahan_daftar" })).hasil as { arahan: unknown[] }).arahan;
      expect(await daftar()).toEqual([
        { id: "P-1", status: "baru", kode: null, dibuat: expect.any(String), task: null },
      ]);
      // Lanjut → giliran perencana (agent stub) → rencana diterapkan ke Cairn (token system).
      d.kendali.lanjut();
      await d.putar();
      expect(d.status.permintaan("P-1")?.status).toBe("diterapkan");
      const ids = d.status.idEpoch("P-1", 0);
      const task = ids.induk as string;
      expect(await daftar()).toEqual([
        { id: "P-1", status: "diterapkan", kode: null, dibuat: expect.any(String), task },
      ]);
      const kartu = d.l.approvals.list({ project: d.p.id }) as Apa[];
      const spec = kartu.find((a) => a.id === ids.spec);
      const kontrak = kartu.find((a) => a.id === ids.kontrak);
      expect(spec).toMatchObject({
        task,
        jenis: "spec",
        status: "waiting",
        dibuat_peran: "system",
      });
      expect(kontrak).toMatchObject({
        task,
        jenis: "kontrak",
        status: "waiting",
        dibuat_peran: "system",
      });
      // Fixture renderer /ledger hermes-client (src/lib/ledger/__tests__/fixtures/kartu-perencana.json).
      if (process.env.SENESCHAL_TULIS_KARTU_PERENCANA)
        writeFileSync(
          process.env.SENESCHAL_TULIS_KARTU_PERENCANA,
          `${JSON.stringify({ spec, kontrak, task: d.l.tasks.get(task) }, null, 2)}\n`,
        );
      // Pemilik menyetujui di /ledger → validator kartu daemon menerima → pekerja jalan → PR.
      await d.putus(ids.spec as string);
      await d.putus(ids.kontrak as string);
      await d.putar();
      expect(d.status.alur(task)).toMatchObject({ fase: "ci", pr: 7 });
      expect(d.alarm).toEqual([]);
    } finally {
      k.tutup();
      await srv.henti();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("kuota mingguan di siklus (fail-closed, ambang, plafon): gerbang sebelum sesi baru", () => {
  /** Gerbang nyata di atas bacaan tiruan; `siklus` diisi sesudah dunia dibuat (gerbang butuh siklus untuk henti paksa). */
  function gerbangUji(o: { plafon?: number; probe?: () => void; probeMaks?: number } = {}) {
    const dirProbe = mkdtempSync(join(tmpdir(), "seneschal-kuota-"));
    const ref: { siklus?: SiklusDaemon; status?: StatusDaemon } = {};
    // Jam gerbang terpisah (cache baca 60 dtk): tes memajukannya, bacaan memakai jam yang sama.
    const st = { bacaan: null as BacaanKuota | null, probe: 0, t: Date.now() };
    const baru = (persen: number): BacaanKuota => ({
      utilisasi: persen / 100,
      resetsAt: Math.floor(Date.now() / 1000) + 3 * 86_400,
      status: "allowed",
      dibaca: st.t,
    });
    const anggaran = new PenghitungProbe(dirProbe, o.probeMaks ?? 24);
    const statusDb = StatusDaemon.memori();
    const g = new GerbangKuota({
      baca: () => {
        if (!st.bacaan) throw new GalatKuota("akses", "belum ada");
        return st.bacaan;
      },
      jam: () => st.t,
      plafon: o.plafon ?? 80,
      status: statusDb,
      anggaran,
      ...(o.probe && {
        probe: async () => {
          st.probe++;
          o.probe?.();
        },
      }),
      jumlahBerjalan: async () => ref.siklus?.berjalan().length ?? 0,
      hentikanSemua: async () => ({ dihentikan: ref.siklus?.batalkanSesi("semua") ?? 0, gagal: 0 }),
    });
    return {
      g,
      st,
      ref,
      statusDb,
      anggaran,
      baru,
      set: (persen: number) => {
        st.bacaan = baru(persen);
      },
      maju: (ms: number) => {
        st.t += ms;
      },
      bersih: () => rmSync(dirProbe, { recursive: true, force: true }),
    };
  }
  /** Peluncur yang menahan sesi sampai `lepas()` atau abort (henti paksa). */
  function peluncurTahan() {
    let selesai: () => void = () => {};
    const t = {
      /** Melepas sesi yang ditahan (juga bila peluncur belum dipanggil: persiapan basis masih berjalan). */
      lepas: () => {
        t.bebas = true;
        selesai();
      },
      bebas: false,
      abort: 0,
      panggilan: 0,
    };
    const p = {
      jalankan: async (s: Apa) => {
        // Hanya panggilan PERTAMA yang ditahan; giliran lanjutan langsung selesai.
        if (t.panggilan++ > 0) return { jenis: "keluar", kode: 0, sinyal: null };
        if (!t.bebas)
          await new Promise<void>((ok) => {
            selesai = ok;
            s.sinyal?.addEventListener(
              "abort",
              () => {
                t.abort++;
                ok();
              },
              { once: true },
            );
          });
        return s.sinyal?.aborted
          ? { jenis: "dibatalkan" }
          : { jenis: "keluar", kode: 0, sinyal: null };
      },
    };
    return { p, t };
  }

  it("tak ada bacaan → tak ada sesi baru, jatah harian TIDAK terpakai; `lanjut` pemilik tak melewati gerbang", async () => {
    const k = gerbangUji();
    const d = await dunia({ kuota: k.g });
    k.ref.siklus = d.s;
    d.status.mulaiAlur("T-91", REPO);
    d.kendali.lanjut();
    d.kendali.lanjut(); // lanjut berulang: hanya menghapus jeda manual
    await d.s.langkah();
    await d.s.tunggu();
    expect(d.s.berjalan()).toEqual([]);
    expect(d.harian.periksa()).toEqual({ boleh: true, sisa: 50 });
    expect(d.log).toContainEqual({ kejadian: "kuota_menahan_sesi", sebab: "KUOTA_TAK_TERBACA" });
    expect(d.log.filter((x) => x.kejadian === "sesi_mulai")).toEqual([]);
    k.bersih();
  });

  it("bacaan segar di bawah ambang → sesi dimulai dan memakai TEPAT satu jatah harian", async () => {
    const k = gerbangUji();
    k.set(20);
    const d = await dunia({ kuota: k.g });
    k.ref.siklus = d.s;
    d.status.mulaiAlur("T-91", REPO);
    await d.s.langkah();
    await d.s.tunggu();
    expect(d.log.filter((x) => x.kejadian === "sesi_mulai")).toHaveLength(1);
    expect(d.harian.periksa()).toEqual({ boleh: true, sisa: 49 });
    k.bersih();
  });

  it("probe (bacaan basi): satu probe, sesi mulai; anggaran probe turun 1, SESI_PER_HARI hanya karena sesi", async () => {
    const k = gerbangUji({
      probe: () => {
        k.st.bacaan = k.baru(30);
      },
    });
    k.st.bacaan = { ...k.baru(30), dibaca: k.st.t - 6 * 60_000 };
    const d = await dunia({ kuota: k.g });
    k.ref.siklus = d.s;
    d.status.mulaiAlur("T-91", REPO);
    await d.s.langkah();
    await d.s.tunggu();
    expect(k.st.probe).toBe(1);
    expect(k.anggaran.sisa()).toBe(23);
    expect(d.harian.periksa()).toEqual({ boleh: true, sisa: 49 });
    k.bersih();
  });

  it("di atas ambang: sesi baru ditahan KUOTA_AMBANG tanpa jatah harian dan tanpa menyentuh jeda manual; sesi berjalan SELESAI sendiri", async () => {
    const k = gerbangUji();
    k.set(20);
    const { p, t } = peluncurTahan();
    const d = await dunia({ kuota: k.g, peluncurPekerja: p });
    k.ref.siklus = d.s;
    const induk = await d.siapTask(); // perencana jalan (gerbang terbuka), lalu alur pekerja `induk` siap
    const sisa0 = (d.harian.periksa() as { sisa: number }).sisa;
    await d.s.langkah();
    expect(d.s.berjalan().map((x) => x.kunci)).toEqual([induk]);
    d.status.mulaiAlur("T-92", REPO); // kandidat kedua (akan ditahan)
    const jedaSebelum = JSON.stringify(d.kendali.baca());
    // kuota melewati ambang (60) tetapi di bawah plafon (80) selagi sesi berjalan
    k.maju(61_000);
    k.set(65);
    await d.s.langkah();
    await d.s.langkah();
    expect(d.s.berjalan().map((x) => x.kunci)).toEqual([induk]); // tidak dihentikan
    expect(d.log.filter((x) => x.kejadian === "sesi_dibatalkan")).toEqual([]);
    expect(d.log.filter((x) => x.kejadian === "sesi_mulai" && x.kunci === "T-92")).toEqual([]);
    expect(d.log).toContainEqual({ kejadian: "kuota_menahan_sesi", sebab: "KUOTA_AMBANG" });
    expect((d.harian.periksa() as { sisa: number }).sisa).toBe(sisa0 - 1); // hanya sesi `induk`
    expect(JSON.stringify(d.kendali.baca())).toBe(jedaSebelum); // jeda manual tak disentuh
    t.lepas(); // sesi selesai sendiri
    await d.s.tunggu();
    expect(d.s.berjalan()).toEqual([]);
    const sisa1 = (d.harian.periksa() as { sisa: number }).sisa;
    await d.s.langkah();
    await d.s.tunggu();
    expect(d.log.filter((x) => x.kejadian === "sesi_mulai" && x.kunci === "T-92")).toEqual([]);
    expect((d.harian.periksa() as { sisa: number }).sisa).toBe(sisa1); // ditahan: jatah tak terpakai
    k.bersih();
  });

  it("plafon: utilisasi ≥ plafon menghentikan paksa sesi berjalan + audit; jeda manual tak berubah; tak dijadwalkan ulang", async () => {
    const k = gerbangUji({ plafon: 80 });
    k.set(20);
    const { p } = peluncurTahan();
    const d = await dunia({ kuota: k.g, peluncurPekerja: p });
    k.ref.siklus = d.s;
    const induk = await d.siapTask();
    await d.s.langkah();
    expect(d.s.berjalan().map((x) => x.kunci)).toEqual([induk]);
    const mulaiSebelum = d.log.filter((x) => x.kejadian === "sesi_mulai").length;
    k.maju(61_000);
    k.set(85);
    await d.s.langkah(); // pantau → henti paksa
    await d.s.tunggu();
    expect(d.log).toContainEqual({ kejadian: "sesi_dibatalkan", target: "semua", jumlah: 1 });
    expect(d.s.berjalan()).toEqual([]);
    expect(k.statusDb.daftarAuditKuota(10).map((a) => [a.kejadian, a.jumlah])).toEqual(
      expect.arrayContaining([["henti_plafon", 1]]),
    );
    expect(d.kendali.baca()).toEqual({ terjeda: false }); // quota tak pernah menyetel jeda manual
    await d.s.langkah();
    await d.s.tunggu();
    expect(d.log.filter((x) => x.kejadian === "sesi_mulai")).toHaveLength(mulaiSebelum); // ditahan (AMBANG)
    k.bersih();
  });

  it("N5: sesudah gerbang lolos (mis. probe memakan waktu), tabel slot dibaca ULANG: slot yang terisi selama gerbang tak dialokasikan", async () => {
    const unitSisa: string[] = [];
    const d = await dunia({
      unitSisa,
      kuota: {
        pantau: async () => {},
        gerbangMulai: async () => {
          // selama gerbang/probe berjalan, unit lain mengisi kedua slot pekerja
          unitSisa.push(`seneschal-sesi-p1@${randomUUID()}.service`);
          unitSisa.push(`seneschal-sesi-p2@${randomUUID()}.service`);
          return { boleh: true as const };
        },
      },
    });
    d.status.mulaiAlur("T-91", REPO);
    await d.s.langkah();
    await d.s.tunggu();
    expect(d.log.filter((x) => x.kejadian === "sesi_mulai")).toEqual([]);
  });

  it("galat gerbang (mis. DB) → sesi baru ditahan KUOTA_TAK_TERBACA, bukan lolos", async () => {
    const d = await dunia({
      kuota: {
        pantau: async () => {},
        gerbangMulai: async () => {
          throw new Error("rusak");
        },
      },
    });
    d.status.mulaiAlur("T-91", REPO);
    await d.s.langkah();
    expect(d.s.berjalan()).toEqual([]);
    expect(d.log).toContainEqual({ kejadian: "kuota_menahan_sesi", sebab: "KUOTA_TAK_TERBACA" });
  });

  it("gerbang hanya dipanggil bila ada sesi yang akan dimulai (probe tak dihabiskan percuma)", async () => {
    let n = 0;
    const d = await dunia({
      kuota: {
        pantau: async () => {},
        gerbangMulai: async () => {
          n++;
          return { boleh: true as const };
        },
      },
    });
    await d.s.langkah(); // tanpa antrean
    expect(n).toBe(0);
  });
});
