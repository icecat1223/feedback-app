const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL;

// 本機接一般的PostgreSQL通常不需要加密連線,
// 但Render這類雲端服務的PostgreSQL通常「要求」要用SSL連線。
// 這裡用一個簡單的判斷:網址裡有localhost/127.0.0.1就當作本機,不強制SSL。
const isLocal = /localhost|127\.0\.0\.1/.test(connectionString || '');

const pool = new Pool({
  connectionString,
  ssl: isLocal ? false : { rejectUnauthorized: false },
});

// 確保資料表存在、欄位齊全。每次啟動伺服器都會呼叫一次,
// 用 IF NOT EXISTS,所以重複執行也不會出錯,不用手動維護資料庫結構。
async function ensureSchema() {
  // 全新環境:建立基本資料表(不含types/item_name,下面統一補齊)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      rating INTEGER NOT NULL,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      is_read BOOLEAN NOT NULL DEFAULT false
    )
  `);

  // 確保新欄位存在,舊資料庫也會被自動補上這兩個欄位
  await pool.query(`ALTER TABLE feedback ADD COLUMN IF NOT EXISTS types TEXT[] NOT NULL DEFAULT '{}'`);
  await pool.query(`ALTER TABLE feedback ADD COLUMN IF NOT EXISTS item_name TEXT`);

  // 相容更早期的版本(單選的 type 欄位):
  // 如果偵測到舊欄位還在,把資料搬到新的 types 陣列欄位,再移除舊欄位。
  const { rows } = await pool.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'feedback' AND column_name = 'type'
  `);
  if (rows.length > 0) {
    await pool.query(`
      UPDATE feedback SET types = ARRAY[type]
      WHERE type IS NOT NULL AND array_length(types, 1) IS NULL
    `);
    await pool.query(`ALTER TABLE feedback DROP COLUMN type`);
  }
}

// 資料庫欄位是底線命名(created_at, is_read),
// 轉成程式裡慣用的駝峰命名(createdAt, isRead)。
function rowToEntry(row) {
  return {
    id: row.id,
    rating: row.rating,
    types: row.types || [],
    itemName: row.item_name || null,
    message: row.message,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    isRead: !!row.is_read,
  };
}

async function insertFeedback(entry) {
  await pool.query(
    `INSERT INTO feedback (id, rating, types, item_name, message, created_at, is_read)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [entry.id, entry.rating, entry.types, entry.itemName, entry.message, entry.createdAt, entry.isRead]
  );
}

async function getAllFeedback() {
  const result = await pool.query('SELECT * FROM feedback ORDER BY created_at DESC');
  return result.rows.map(rowToEntry);
}

async function toggleReadById(id) {
  const result = await pool.query(
    'UPDATE feedback SET is_read = NOT is_read WHERE id = $1 RETURNING *',
    [id]
  );
  return result.rows[0] ? rowToEntry(result.rows[0]) : null;
}

module.exports = {
  pool,
  ensureSchema,
  insertFeedback,
  getAllFeedback,
  toggleReadById,
};
