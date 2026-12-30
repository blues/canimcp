/**
 * Build step: compile data/features.yaml + data/clients/*.yaml +
 * data/observations/*.yaml into public/data/matrix.json. Runs as `prebuild` before `astro build`.
 * Fails (non-zero exit) on any invalid client or staging file — this is the CI gate.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadFeatures } from '../lib/features';
import { loadClients, loadObservations, buildMatrix } from '../lib/build';

function main() {
  const taxonomy = loadFeatures();
  const clientsDir = path.join(process.cwd(), 'data/clients');
  const clients = loadClients(clientsDir, taxonomy);

  const observationsDir = path.join(process.cwd(), 'data/observations');
  const observations = loadObservations(observationsDir, clients, taxonomy);

  const bundle = buildMatrix(clients, taxonomy, observations);

  const outDir = path.join(process.cwd(), 'public/data');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'matrix.json');
  fs.writeFileSync(outFile, JSON.stringify(bundle, null, 2), 'utf8');

  console.log(
    `Built matrix.json: ${bundle.clients.length} clients × ` +
      `${Object.values(bundle.matrix[bundle.clients[0]?.id] ?? {}).length} features -> ${outFile}`,
  );
}

main();
