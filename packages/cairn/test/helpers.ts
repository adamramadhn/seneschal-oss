import type { Konteks } from "../src/domain/peran.js";
import { Ledger } from "../src/service/ledger.js";

export const AGENT: Konteks = { peran: "agent", pelaku: "agent-uji" };
export const OWNER: Konteks = { peran: "owner", pelaku: "owner-uji" };
export const SYSTEM: Konteks = { peran: "system", pelaku: "antrean-uji" };

/** Jam palsu yang bisa dimajukan. */
export function jamPalsu(mulai = "2026-12-04T00:00:00.000Z") {
  let t = new Date(mulai).getTime();
  return {
    now: () => new Date(t),
    maju(ms: number) {
      t += ms;
    },
  };
}

export function ledgerUji() {
  const jam = jamPalsu();
  const l = Ledger.buka(":memory:", { now: jam.now });
  const project = l.projects.create(AGENT, {
    nama: "Kerangka",
    tujuan: "Login sederhana, satu layar, satu endpoint, satu tabel.",
    repo: "adamramadhn/kerangka-api",
  });
  return { l, jam, project };
}

export function events(l: Ledger, aksi?: string) {
  const rows = l.core.db.prepare("SELECT * FROM event ORDER BY id").all() as {
    aksi: string;
    rujukan: string;
    data: string;
  }[];
  return rows.filter((r) => !aksi || r.aksi === aksi);
}

/** Menyisipkan approval langsung ke tabel (untuk menguji gerbang tanpa modul approval). */
export function sisipApproval(
  l: Ledger,
  a: { task: string; jenis: string; status: string; keputusan?: string | null },
): string {
  return l.core.tx(() => {
    const id = l.core.nextId("APR");
    const t = l.tasks.get(a.task);
    l.core.db
      .prepare(
        "INSERT INTO approval (id, project, task, jenis, kartu, status, keputusan, dibuat) VALUES (?, ?, ?, ?, '\"kartu\"', ?, ?, ?)",
      )
      .run(id, t.project, a.task, a.jenis, a.status, a.keputusan ?? null, l.core.waktu());
    return id;
  });
}

/** Memajukan task sampai status tertentu, menyisipkan approval spec+kontrak setuju bila perlu. */
export function majukan(l: Ledger, task: string, sampai: string): void {
  const alur = ["spec", "desain", "kontrak", "build", "review"];
  if (alur.indexOf(sampai) >= alur.indexOf("build")) {
    sisipApproval(l, { task, jenis: "spec", status: "decided", keputusan: "setuju" });
    sisipApproval(l, { task, jenis: "kontrak", status: "decided", keputusan: "setuju" });
  }
  const mulai = alur.indexOf(l.tasks.get(task).status);
  for (const s of alur.slice(mulai + 1, alur.indexOf(sampai) + 1)) {
    l.tasks.transisi(AGENT, task, { status: s });
  }
}
