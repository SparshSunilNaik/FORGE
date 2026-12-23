// Applies an upgrade and kills its own process part way through, as a power cut would.
import { applyPlan, loadAssets, planUpgrade } from '@forge-foundation/project';

const [assets, root, step] = process.argv.slice(2);
applyPlan(root, planUpgrade(loadAssets(assets), root), { onStep: (i, path) => (String(i) === step || path === step) && process.kill(process.pid, 'SIGKILL') });
