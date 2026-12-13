/**
 * 动态导入自检：确认 index.js 与 src/** 下每个运行时模块都能被原生 ESM 解析并加载。
 * 零依赖，Node v24 直接运行：node scripts/check-imports.mjs
 */
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = fileURLToPath(new URL('..', import.meta.url));

async function collectJsFiles(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      out.push(...await collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

const targets = [join(rootDir, 'index.js'), ...(await collectJsFiles(join(rootDir, 'src')))].sort();
const failures = [];

for (const file of targets) {
  try {
    await import(pathToFileURL(file).href);
  } catch (err) {
    failures.push({ file: relative(rootDir, file), message: err?.stack || String(err) });
  }
}

if (failures.length > 0) {
  for (const f of failures) {
    console.error(`FAIL ${f.file}\n${f.message}\n`);
  }
  console.error(`IMPORT CHECK FAILED: ${failures.length}/${targets.length} modules failed`);
  process.exit(1);
}
console.log(`IMPORT CHECK OK: ${targets.length} modules`);
