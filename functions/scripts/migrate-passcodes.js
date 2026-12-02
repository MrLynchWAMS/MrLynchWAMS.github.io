'use strict';

// Usage (from functions/):  node scripts/migrate-passcodes.js [--dry-run] [--project <projectId>]
// Authenticate first with `gcloud auth application-default login` or GOOGLE_APPLICATION_CREDENTIALS.
const admin = require('firebase-admin');
const { migratePasscodes } = require('../passcode-migration');

const args = process.argv.slice(2);
const projectIdx = args.indexOf('--project');
const projectId = projectIdx >= 0 ? args[projectIdx + 1] : undefined;

admin.initializeApp(projectId ? { projectId } : undefined);

migratePasscodes(admin.firestore(), admin.firestore.FieldValue, { dryRun: args.includes('--dry-run') })
  .then(summary => { console.log(JSON.stringify(summary, null, 2)); process.exit(0); })
  .catch(err => { console.error(err); process.exit(1); });
