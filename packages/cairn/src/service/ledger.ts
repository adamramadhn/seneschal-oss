import { type Db, openDb } from "../db/connection.js";
import { Approvals } from "./approvals.js";
import { Core, type OpsiLedger } from "./core.js";
import { Digest } from "./digest.js";
import { Events } from "./events.js";
import { Locks } from "./locks.js";
import { PendingSvc } from "./pending.js";
import { Projects } from "./projects.js";
import { Queue } from "./queue.js";
import { Tasks } from "./tasks.js";

/** Fasad ledger Cairn. Semua aturan bagian 4 dan 13 ditegakkan di sini, bukan di pemanggil. */
export class Ledger {
  readonly core: Core;
  readonly projects: Projects;
  readonly tasks: Tasks;
  readonly digest: Digest;
  readonly queue: Queue;
  readonly approvals: Approvals;
  readonly pending: PendingSvc;
  readonly locks: Locks;
  readonly events: Events;

  constructor(db: Db, opsi: OpsiLedger = {}) {
    this.core = new Core(db, opsi);
    this.projects = new Projects(this);
    this.tasks = new Tasks(this);
    this.digest = new Digest(this);
    this.queue = new Queue(this);
    this.approvals = new Approvals(this);
    this.pending = new PendingSvc(this);
    this.locks = new Locks(this);
    this.events = new Events(this);
  }

  static buka(path: string, opsi: OpsiLedger = {}): Ledger {
    return new Ledger(openDb(path), opsi);
  }

  tutup(): void {
    this.core.db.close();
  }
}
