/**
 * Upload guided training sessions for the admin console's Recordings tab (presentations / defense):
 *   cd ml && python scripts/make_demo.py      # builds ml/data/demo/<session>/
 *   cd backend && npm run demo:publish        # every session in ml/data/demo
 *   npm run demo:publish -- galang-20261212-1509
 * Files go to MongoDB (GridFS bucket "demo") and are served to admins only. Re-publishing a session
 * replaces it; delete one from the Recordings tab.
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { env } = require('../src/config/env');
const logger = require('../src/config/logger');
const demoStore = require('../src/services/demoStore');

async function main() {
  const root = path.join(env.ml.mlDir, 'data', 'demo');
  const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const dirs = fs.existsSync(root)
    ? fs
        .readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && (!only.length || only.includes(d.name)))
        .map((d) => path.join(root, d.name))
        .filter((d) => fs.existsSync(path.join(d, 'manifest.json')))
    : [];
  if (!dirs.length)
    throw new Error(`no demo packages in ${root}: run ml/scripts/make_demo.py first`);
  await mongoose.connect(env.mongoUri);
  for (const dir of dirs) {
    const doc = await demoStore.publish(dir);
    logger.info(
      { session: doc.session, steps: doc.steps.length, mb: +(doc.videoBytes / 1e6).toFixed(1) },
      'demo session published',
    );
  }
  await mongoose.disconnect();
}

main().catch(async (err) => {
  logger.fatal({ err: err.message }, 'demo:publish failed');
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
