// 這支程式只有一個用途:把你想要的後台密碼,轉換成安全的「雜湊值」
// 用法: node generate-hash.js 你想要的密碼
//
// 為什麼不能直接把密碼寫在 .env 裡?
// 因為萬一 .env 外洩,雜湊值沒辦法反推回原本的密碼,明碼就會直接被看光光。

const bcrypt = require('bcryptjs');

const password = process.argv[2];

if (!password) {
  console.log('請提供密碼,例如: node generate-hash.js my-secret-123');
  process.exit(1);
}

const hash = bcrypt.hashSync(password, 10);

console.log('');
console.log('請把下面這一整行貼到 .env 檔案的 ADMIN_PASSWORD_HASH= 後面:');
console.log('');
console.log(hash);
console.log('');
