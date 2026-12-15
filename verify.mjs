#!/usr/bin/env node
// Standalone verifier for this pick ledger. Needs only Node 18+ (uses node:crypto and, for history checks, git).
//
//   node verify.mjs            verify the hash chain and every reveal in this folder
//   node verify.mjs --no-git   skip the git-history checks (content checks only)
//
// Exit code 0 = all checks passed.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = dirname(fileURLToPath(import.meta.url));
const GENESIS = '0'.repeat(64);
const useGit = !process.argv.includes('--no-git');

export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const fingerprint = ({ day, prev, salt, picks }) => sha256(canonical({ v: 1, day, prev, salt, picks }));

const git = (...a) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** Commits (oldest first) that touched a path: [{sha, time}] */
function history(rel) {
  const out = git('log', '--format=%H %cI', '--', rel);
  return out ? out.split('\n').map((l) => { const [sha, time] = l.split(' '); return { sha, time }; }).reverse() : [];
}

/** The file on disk must equal the version first committed (catches uncommitted edits and later rewrites). */
function sameAsFirstCommit(rel, firstSha) {
  try {
    const then = execFileSync('git', ['-C', ROOT, 'show', firstSha + ':' + rel], { stdio: ['ignore', 'pipe', 'ignore'] });
    return Buffer.compare(then, readFileSync(join(ROOT, rel))) === 0;
  } catch { return false; }
}

function grade(p, r) {
  if (r.status === 'void') return 'void';
  if (r.home_score == null || r.away_score == null) return null;
  const h = Number(r.home_score), a = Number(r.away_score);
  let v;
  if (p.market === 'total') v = p.side === 'over' ? h + a - p.line : p.line - h - a;
  else if (p.side === 'home') v = h - a + p.line;
  else v = a - h + p.line;
  return v > 0 ? 'win' : v < 0 ? 'loss' : 'push';
}

export function verify() {
  const errors = [], info = [];
  const cdir = join(ROOT, 'commits'), rdir = join(ROOT, 'reveals');
  const cfiles = existsSync(cdir) ? readdirSync(cdir).filter((f) => f.endsWith('.json')).sort() : [];
  const rfiles = existsSync(rdir) ? readdirSync(rdir).filter((f) => f.endsWith('.json')).sort() : [];
  let gitOk = false;
  if (useGit) { try { gitOk = git('rev-parse', '--is-inside-work-tree') === 'true'; } catch {} if (!gitOk) info.push('not a git clone: git-history checks skipped');
    else { try { if (git('rev-parse', '--is-shallow-repository') === 'true') { gitOk = false; info.push('shallow clone: run `git fetch --unshallow` for history checks'); } } catch {} } }

  let prev = GENESIS, prevCommitTime = null, revealedSoFar = true;
  const days = [];
  for (const f of cfiles) {
    const c = JSON.parse(readFileSync(join(cdir, f), 'utf8'));
    const day = f.replace(/\.json$/, '');
    if (c.day !== day) errors.push(f + ': day field ' + c.day + ' does not match file name');
    if (c.prev !== prev) errors.push(day + ': prev ' + c.prev + ' does not equal the previous fingerprint ' + prev);
    if (!/^[0-9a-f]{64}$/.test(c.fingerprint || '')) errors.push(day + ': bad fingerprint');
    if ('salt' in c || 'picks' in c) errors.push(day + ': commitment file must not contain the salt or picks');
    let commitTime = null;
    if (gitOk) {
      const h = history('commits/' + f);
      if (!h.length) errors.push(day + ': commitment not found in git history');
      else {
        if (h.length > 1) {
          // any later change to a published commitment is tampering
          errors.push(day + ': commitment file was modified after it was first published (' + h.length + ' commits touch it)');
        }
        if (!sameAsFirstCommit('commits/' + f, h[0].sha)) errors.push(day + ': commitment file on disk differs from the version first published');
        commitTime = h[0].time;
        if (prevCommitTime && Date.parse(commitTime) < Date.parse(prevCommitTime)) errors.push(day + ': published before the previous day');
        if (c.first_game_start && Date.parse(commitTime) >= Date.parse(c.first_game_start)) errors.push(day + ': commitment published at ' + commitTime + ', not before the first game ' + c.first_game_start);
        prevCommitTime = commitTime;
      }
    }
    const rp = join(rdir, day + '.json');
    let status = 'committed (not yet revealed)';
    if (existsSync(rp)) {
      if (!revealedSoFar) errors.push(day + ': revealed while an earlier day is still unrevealed');
      const r = JSON.parse(readFileSync(rp, 'utf8'));
      if (r.day !== day) errors.push(day + ': reveal day mismatch');
      if (r.prev !== c.prev) errors.push(day + ': reveal prev does not match commitment');
      const fp = fingerprint({ day, prev: r.prev, salt: r.salt, picks: r.picks });
      if (fp !== c.fingerprint) errors.push(day + ': recomputed fingerprint ' + fp + ' does not match committed ' + c.fingerprint);
      if (r.fingerprint !== c.fingerprint) errors.push(day + ': reveal fingerprint field does not match commitment');
      if (!Array.isArray(r.picks) || r.picks.length !== c.pick_count) errors.push(day + ': pick count does not match commitment');
      for (const p of r.picks || []) if (Date.parse(p.decided_at) >= Date.parse(p.start)) errors.push(day + ': pick ' + p.rule + ' ' + p.game_id + ' decided at or after start');
      const res = new Map((r.results || []).map((x) => [x.rule + '|' + x.sport + '|' + x.game_id, x]));
      let w = 0, l = 0, pu = 0, v = 0;
      for (const p of r.picks || []) {
        const x = res.get(p.rule + '|' + p.sport + '|' + p.game_id);
        if (!x) { errors.push(day + ': no result for ' + p.rule + ' ' + p.game_id); continue; }
        const g = grade(p, x);
        if (g && g !== x.result) errors.push(day + ': result for ' + p.rule + ' ' + p.game_id + ' says ' + x.result + ' but scores give ' + g);
        if (x.result === 'win') w++; else if (x.result === 'loss') l++; else if (x.result === 'push') pu++; else v++;
      }
      if (gitOk) {
        const hc = history('commits/' + f), hr = history('reveals/' + day + '.json');
        if (hr.length > 1) errors.push(day + ': reveal file was modified after publication');
        if (hr.length && !sameAsFirstCommit('reveals/' + day + '.json', hr[0].sha)) errors.push(day + ': reveal file on disk differs from the version first published');
        if (hc.length && hr.length && Date.parse(hr[0].time) < Date.parse(hc[0].time)) errors.push(day + ': reveal published before its commitment');
      }
      status = 'revealed, hash OK: ' + w + '-' + l + (pu ? '-' + pu : '') + (v ? ' (' + v + ' void)' : '');
    } else revealedSoFar = false;
    days.push({ day, picks: c.pick_count, fingerprint: c.fingerprint, published: commitTime, status });
    prev = c.fingerprint;
  }
  for (const f of rfiles) if (!cfiles.includes(f)) errors.push('reveals/' + f + ' has no commitment');
  return { ok: errors.length === 0, days, errors, info };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = verify();
  for (const d of r.days) console.log(d.day + '  picks ' + String(d.picks).padStart(3) + '  ' + d.fingerprint + (d.published ? '  published ' + d.published : '') + '  ' + d.status);
  for (const i of r.info) console.log('note: ' + i);
  for (const e of r.errors) console.log('FAIL: ' + e);
  console.log(r.ok ? 'OK: ' + r.days.length + ' day(s) verified' : 'FAILED: ' + r.errors.length + ' problem(s)');
  process.exitCode = r.ok ? 0 : 1;
}
