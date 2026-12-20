import { bootstrap } from './main.js';

bootstrap().catch((error: unknown) => {
  console.error('Failed to start ProductTruth Worker:', error);
  process.exit(1);
});
