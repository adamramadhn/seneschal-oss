import { type Konteks, wajibIzin } from "../domain/peran.js";
import { parse, skemaProjectBaru } from "../domain/skema.js";
import type { Project } from "../domain/types.js";
import type { Ledger } from "./ledger.js";

export class Projects {
  constructor(private readonly l: Ledger) {}

  create(ctx: Konteks, input: unknown): Project {
    wajibIzin(ctx, "tulis");
    const v = parse(skemaProjectBaru, input);
    return this.l.core.tx(() => {
      const id = this.l.core.nextId("PRJ");
      this.l.core.db
        .prepare("INSERT INTO project (id, nama, tujuan, repo, dibuat) VALUES (?, ?, ?, ?, ?)")
        .run(id, v.nama, v.tujuan, v.repo ?? null, this.l.core.waktu());
      this.l.core.event(ctx, "project.dibuat", id, { nama: v.nama, repo: v.repo ?? null });
      return this.get(id);
    });
  }

  get(id: string): Project {
    const row = this.l.core.db.prepare("SELECT * FROM project WHERE id = ?").get(id) as
      | Project
      | undefined;
    return this.l.core.wajibAda(row, "project", id);
  }

  list(): Project[] {
    return this.l.core.db.prepare("SELECT * FROM project ORDER BY rowid").all() as Project[];
  }
}
