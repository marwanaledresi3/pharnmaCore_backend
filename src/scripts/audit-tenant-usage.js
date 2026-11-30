const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SCAN_DIRS = ['models', 'services', 'controllers'];

function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    const stat = fs.statSync(p);
    if (stat.isDirectory()) walk(p, out);
    else if (f.endsWith('.js')) out.push(p);
  }
  return out;
}

const files = SCAN_DIRS.flatMap((d) => {
  const dir = path.join(ROOT, d);
  return fs.existsSync(dir) ? walk(dir) : [];
});

const problems = [];
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('pool.connect()') && !src.includes('withTenant')) {
    problems.push(`${f}: pool.connect() بدون withTenant*`);
  }
  if (/client\.query\(['"]BEGIN['"]/.test(src) && !src.includes('withTenant')) {
    problems.push(`${f}: BEGIN يدوي بدون withTenant*`);
  }
  if (src.includes('withTenantRead(') && !src.includes('{ userId')) {
    problems.push(`${f}: withTenantRead بدون userId (تحقق إن كان مطلوباً)`);
  }
}

if (problems.length) {
  console.log('⚠️ مشاكل محتملة:\n' + problems.join('\n'));
  process.exit(1);
} else {
  console.log('✅ لا مشاكل');
}