import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../src/catalog.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

const { catalog } = loadCatalog({
  capabilitiesDir: path.join(repoRoot, 'spawner/capabilities'),
  labConfigPath: path.join(repoRoot, 'spawner/config/lab.yaml'),
  constraintsPath: path.join(repoRoot, 'spawner/config/constraints.yaml'),
});

const out = path.join(repoRoot, 'platform/web/src/lib/catalog.generated.json');
writeFileSync(out, `${JSON.stringify(catalog, null, 2)}\n`);
console.log(`wrote ${out}`);
