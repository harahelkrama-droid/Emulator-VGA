// Stub legado (ver scripts/*.ts). Com --check apenas confirma que o gate roda.
const args = process.argv.slice(2);
if (args.includes('--check')) console.log('syncStandaloneSpatialGuard OK (stub)');
process.exit(0);
