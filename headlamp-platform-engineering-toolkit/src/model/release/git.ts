/**
 * Web links for Git repositories (repository page, commit, compare), adapted from the ArgoCD
 * plugin's Git link model. Recognised hosts: GitHub, GitLab, Bitbucket Cloud, Gitea / Forgejo /
 * Codeberg and Azure DevOps. Anything else gets no link rather than a guessed one.
 */

const TEMPLATES: Record<string, { commit: string; compare: string }> = {
  github: { commit: '{web}/commit/{sha}', compare: '{web}/compare/{from}...{to}' },
  gitlab: { commit: '{web}/-/commit/{sha}', compare: '{web}/-/compare/{from}...{to}' },
  bitbucket: { commit: '{web}/commits/{sha}', compare: '{web}/branches/compare/{to}%0D{from}' },
  gitea: { commit: '{web}/commit/{sha}', compare: '{web}/compare/{from}...{to}' },
  azure: {
    commit: '{web}/commit/{sha}',
    compare: '{web}/branchCompare?baseVersion=GC{from}&targetVersion=GC{to}',
  },
};

const HTTPS = 'https://';
const SSH_USER = 'git@';
const GIT_SUFFIX = '.git';

/** The clone URL as an https address ("git@github.com:org/repo.git" → "https://github.com/org/repo"). */
export function httpsOf(repoURL: string | undefined): string | undefined {
  let u = (repoURL ?? '').trim();
  if (!u) return undefined;
  if (u.startsWith(SSH_USER) && u.includes(':')) {
    const at = u.indexOf(':');
    u = `${HTTPS}${u.slice(SSH_USER.length, at)}/${u.slice(at + 1)}`;
  }
  if (u.startsWith('ssh://')) u = `${HTTPS}${u.slice('ssh://'.length).split('@').pop()}`;
  if (u.startsWith('http://')) u = `${HTTPS}${u.slice('http://'.length)}`;
  if (!u.startsWith(HTTPS)) return undefined;
  const rest = u.slice(HTTPS.length);
  const atSign = rest.indexOf('@');
  const slash = rest.indexOf('/');
  const noUser = atSign >= 0 && (slash < 0 || atSign < slash) ? rest.slice(atSign + 1) : rest;
  let clean = `${HTTPS}${noUser.split('/').filter(Boolean).join('/')}`;
  if (clean.endsWith(GIT_SUFFIX)) clean = clean.slice(0, -GIT_SUFFIX.length);
  return clean;
}

function productOf(https: string): string | undefined {
  const host = https.slice(HTTPS.length).split('/')[0].toLowerCase();
  if (host === 'github.com' || host.startsWith('github.')) return 'github';
  if (host === 'gitlab.com' || host.includes('gitlab')) return 'gitlab';
  if (host === 'bitbucket.org') return 'bitbucket';
  if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) return 'azure';
  if (['gitea', 'forgejo', 'codeberg'].some(h => host.includes(h))) return 'gitea';
  return undefined;
}

// A full or abbreviated commit SHA: accepts "68657670d9131dc5", "f58c7ed"; rejects "main", "v1.2".
// https://regex101.com/?regex=%5E%5B0-9a-f%5D%7B7%2C64%7D%24&testString=68657670d9131dc5
const SHA = /^[0-9a-f]{7,64}$/;

export const isCommit = (rev?: string): rev is string => !!rev && SHA.test(rev);

const SHORT = 7;

/** "68657670d913…" → "6865767"; anything else unchanged. */
export const shortRevision = (rev?: string): string =>
  isCommit(rev) ? rev.slice(0, SHORT) : rev ?? '—';

function fill(t: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce((acc, [k, v]) => acc.split(`{${k}}`).join(v), t);
}

export function repoWebURL(repoURL: string | undefined): string | undefined {
  const https = httpsOf(repoURL);
  return https && productOf(https) ? https : undefined;
}

export function commitURL(
  repoURL: string | undefined,
  sha: string | undefined
): string | undefined {
  const https = httpsOf(repoURL);
  const product = https ? productOf(https) : undefined;
  if (!https || !product || !isCommit(sha)) return undefined;
  return fill(TEMPLATES[product].commit, { web: https, sha });
}

export function compareURL(
  repoURL: string | undefined,
  from: string | undefined,
  to: string | undefined
): string | undefined {
  const https = httpsOf(repoURL);
  const product = https ? productOf(https) : undefined;
  if (!https || !product || !isCommit(from) || !isCommit(to) || from === to) return undefined;
  return fill(TEMPLATES[product].compare, { web: https, from, to });
}

/** "github.com/org/repo" for display. */
export function repoShort(repoURL: string | undefined): string {
  const https = httpsOf(repoURL);
  return https ? https.slice(HTTPS.length) : repoURL ?? '—';
}

/** Last path part of a repository or chart URL: "https://x/org/podinfo.git" → "podinfo". */
export function repoName(repoURL: string | undefined): string {
  const parts = repoShort(repoURL).split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '—';
}
