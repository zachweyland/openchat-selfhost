/** Miniflare's queues live in memory. Every job is written here first and removed when done, so a restart loses none. */
export function createJobs(db) {
  db.exec('CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, queue TEXT NOT NULL, body TEXT NOT NULL, due INTEGER NOT NULL)');
  const add = db.prepare('INSERT OR REPLACE INTO jobs VALUES (?, ?, ?, ?)');
  const del = db.prepare('DELETE FROM jobs WHERE id = ?');
  return {
    add({ jobs }) { for (const j of jobs) add.run(j.id, j.queue, JSON.stringify(j.body), Date.now() + (j.delaySeconds ?? 0) * 1000); return {}; },
    done({ ids }) { for (const id of ids) del.run(id); return {}; },
    pending() { return { jobs: db.prepare('SELECT * FROM jobs ORDER BY due').all().map((j) => ({ id: j.id, queue: j.queue, body: JSON.parse(j.body), delaySeconds: Math.max(0, Math.ceil((j.due - Date.now()) / 1000)) })) }; },
  };
}
