// Read-only inspection of the isolated profile's claim columns. Never writes.
import { Database } from "bun:sqlite"
import { join } from "node:path"
const db = new Database(join(process.env.KURISU_DEV_ROOT ?? "", ".local", "share", "opencode", "opencode.db"), { readonly: true })
const rows = db.query("select id, title, parent_id, time_suspended, resume_attempts, idle_outcome, time_idle from session_v2 order by time_created").all()
console.log(JSON.stringify({ label: process.argv[2], at: new Date().toISOString(), rows }, null, 1))
db.close()
