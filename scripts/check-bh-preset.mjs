// Parse the bundle patch with the `yaml` package, tolerating the Loader's `!!js` tag.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const YAML = require('yaml');

const file = process.argv[2] ?? 'browser-harness-preset/cordis.patch.yml';
const doc = YAML.parse(readFileSync(file, 'utf8').replaceAll('!!js ', ''), {});

const rows = doc.flatMap((layer) => layer.insert ?? []);
for (const row of rows) {
  console.log('row:', row.id, '->', row.name);
  const cfg = row.config;
  console.log('  preset id:', cfg.id, '| order:', cfg.order, '| name:', cfg.name);
  console.log('  plugins:', cfg.plugins.map((p) => `${p.id}(${p.name})`).join(', '));
  for (const p of cfg.plugins) {
    if (p.name === '@deepseek-ai/dsh-mcp-client') {
      console.log('  mcp config:', JSON.stringify(p.config, null, 2));
    }
    if (p.name === 'cordis:group') {
      console.log('  group:', p.id, '->', p.config.map((c) => c.id).join(', '));
    }
  }
}
console.log('OK: parsed', doc.length, 'top-level layer(s),', rows.length, 'inserted row(s)');
