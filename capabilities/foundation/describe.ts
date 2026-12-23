// Prints where this application keeps its data. The FORGE CLI reads it for backup and diagnostics.
import { describeApp, loadSettings } from './index.ts';

const loaded = loadSettings();
process.stdout.write(`${JSON.stringify({ ...describeApp(loaded.value), settings: loaded.explain() })}\n`);
