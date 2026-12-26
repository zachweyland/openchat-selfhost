/** A small stand-in for Vectorize: vectors in SQLite, compared one by one. Fine to tens of thousands of chunks. */
const unit = (values) => {
  const v = Float32Array.from(values);
  let sum = 0;
  for (const x of v) sum += x * x;
  const length = Math.sqrt(sum) || 1;
  return v.map((x) => x / length);
};

export function createVectors(db) {
  db.exec('CREATE TABLE IF NOT EXISTS vectors (id TEXT PRIMARY KEY, namespace TEXT NOT NULL, website TEXT NOT NULL, v BLOB NOT NULL); CREATE INDEX IF NOT EXISTS vectors_site ON vectors (namespace, website)');
  const put = db.prepare('INSERT INTO vectors VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET namespace = excluded.namespace, website = excluded.website, v = excluded.v');
  const list = db.prepare('SELECT id, v FROM vectors WHERE namespace = ? AND website = ?');
  const del = db.prepare('DELETE FROM vectors WHERE id = ?');
  const all = (rows, run) => {
    db.exec('BEGIN');
    try { for (const row of rows) run(row); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  return {
    upsert({ vectors }) {
      all(vectors, (x) => put.run(x.id, x.namespace, x.metadata.websiteId, new Uint8Array(unit(x.values).buffer)));
      return { count: vectors.length };
    },
    query({ vector, topK = 5, namespace, filter }) {
      const q = unit(vector);
      const matches = list.all(namespace, filter.websiteId).map(({ id, v }) => {
        const w = new Float32Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
        let score = 0;
        for (let i = 0; i < q.length; i++) score += q[i] * w[i];
        return { id, score };
      }).sort((a, b) => b.score - a.score).slice(0, topK);
      return { matches, count: matches.length };
    },
    remove({ ids }) { all(ids, (id) => del.run(id)); return { count: ids.length }; },
  };
}
