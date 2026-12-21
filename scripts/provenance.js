// PrecisionTimer — what produced a number. One place for the hashes that tie a ledger line, an issued decision and a
// forward result to the engine, the rules and the measured model behind them (Node only: the page never needs it).
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';

export const sha = x => crypto.createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
// The rules that change what the engine measures or decides (the same five blocks model.config snapshots).
export const rulesOf = config => ({ universe: config.universe, rank: config.rank, regime: config.regime, plan: config.plan, signal: config.signal });
export const configHashOf = config => sha(rulesOf(config));
// A model's own hash: of everything in it except the field that stores the hash.
export function modelHashOf(model) { const { provenance, ...rest } = model, p = provenance ? { ...provenance } : null; if (p) delete p.modelHash; return sha(p ? { ...rest, provenance: p } : rest); }
// The commit the code was at: the Action provides it; a local run asks git and says when the tree had uncommitted changes.
export function engineCommit(cwd = process.cwd()) {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try { const head = execSync('git rev-parse HEAD', { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const dirty = execSync('git status --porcelain --untracked-files=no', { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().length > 0;
    return head + (dirty ? '+uncommitted' : ''); } catch { return null; }
}
// Short identity of what produced a decision or a forecast, for ledger lines: engine|rules|model.
export const versionsOf = (config, model) => { const m = (model.provenance && model.provenance.modelHash) || modelHashOf(model);
  return { engine: config.version, commit: process.env.GITHUB_SHA || null, config: configHashOf(config).slice(0, 16), model: m.slice(0, 16),
    modelBuiltAt: (model.provenance && model.provenance.builtAt) || model.generatedAt || null, modelDataThrough: model.fittedThrough || null, modelFittedThrough: model.fittedThrough || null }; };
export const versionTag = v => `${v.engine}|${v.config.slice(0, 8)}|${v.model.slice(0, 8)}`;
