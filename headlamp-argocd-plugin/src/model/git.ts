/**
 * Web links for Git repositories: the repository page, a commit and the changes between two
 * commits, for any Git product. Public hosts and the usual self-hosted URL shapes are recognised
 * on their own; a self-hosted server with a neutral name (git.example.com) is named in the plugin
 * settings, either by product or with link templates. Pure: no Headlamp imports.
 */

export const GIT_PRODUCTS = [
  'github',
  'gitlab',
  'bitbucket',
  'bitbucket-server',
  'azure',
  'gitea',
  'gerrit',
  'sourcehut',
  'cgit',
] as const;
export type GitProduct = (typeof GIT_PRODUCTS)[number];

interface Templates {
  commit: string;
  compare?: string;
}

/** Placeholders: {web} repository page, {sha} a commit, {from} / {to} the two ends of a range. */
const TEMPLATES: Record<GitProduct, Templates> = {
  github: { commit: '{web}/commit/{sha}', compare: '{web}/compare/{from}...{to}' },
  gitlab: { commit: '{web}/-/commit/{sha}', compare: '{web}/-/compare/{from}...{to}' },
  bitbucket: { commit: '{web}/commits/{sha}', compare: '{web}/branches/compare/{to}%0D{from}' },
  'bitbucket-server': {
    commit: '{web}/commits/{sha}',
    compare: '{web}/compare/commits?sourceBranch={to}&targetBranch={from}',
  },
  azure: {
    commit: '{web}/commit/{sha}',
    compare: '{web}/branchCompare?baseVersion=GC{from}&targetVersion=GC{to}',
  },
  // Gitea, Forgejo, Gogs and Codeberg share GitHub's paths.
  gitea: { commit: '{web}/commit/{sha}', compare: '{web}/compare/{from}...{to}' },
  // Gerrit's web view of a repository is Gitiles.
  gerrit: { commit: '{web}/+/{sha}', compare: '{web}/+log/{from}..{to}' },
  sourcehut: { commit: '{web}/commit/{sha}', compare: '{web}/log/{to}?from={from}' },
  cgit: { commit: '{web}/commit/?id={sha}', compare: '{web}/diff/?id={to}&id2={from}' },
};

/** A rule from the settings: repositories whose URL starts with `prefix` are on this product. */
export interface GitHostRule {
  prefix: string;
  product?: GitProduct;
  templates?: Templates;
}

let rules: GitHostRule[] = [];

/**
 * Rules typed in the settings, one per line:
 *   git.example.com = gitlab
 *   https://code.example.com/scm = bitbucket-server
 *   git.example.com = {web}/commit/{sha} ; {web}/compare/{from}...{to}
 * Lines that cannot be read are returned as errors and left out.
 */
export function parseGitHostRules(text: string | undefined): {
  rules: GitHostRule[];
  errors: string[];
} {
  const out: GitHostRule[] = [];
  const errors: string[] = [];
  for (const raw of (text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) {
      errors.push(`"${line}": expected "<host or URL> = <product or templates>"`);
      continue;
    }
    const prefix = normalizePrefix(line.slice(0, eq));
    const value = line.slice(eq + 1).trim();
    const product = value.toLowerCase() as GitProduct;
    if (GIT_PRODUCTS.includes(product)) out.push({ prefix, product });
    else if (value.includes('{sha}')) {
      const [commit, compare] = value.split(';').map(s => s.trim());
      out.push({ prefix, templates: { commit, compare: compare || undefined } });
    } else
      errors.push(`"${line}": "${value}" is not one of ${GIT_PRODUCTS.join(', ')} or a template`);
  }
  // Longest prefix first, so a specific rule wins over a whole host.
  out.sort((a, b) => b.prefix.length - a.prefix.length);
  return { rules: out, errors };
}

/** Rules used by every link from now on (set from the plugin settings). */
export function setGitHostRules(text: string | undefined): string[] {
  const parsed = parseGitHostRules(text);
  rules = parsed.rules;
  return parsed.errors;
}

const normalizePrefix = (s: string) =>
  s
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
    .toLowerCase();

/** The clone URL as an https address: SSH forms rewritten, credentials, port and ".git" removed. */
export function httpsOf(repoURL: string): string | undefined {
  let u = repoURL.trim();
  // Azure DevOps SSH: git@ssh.dev.azure.com:v3/org/project/repo
  const az = /^(?:ssh:\/\/)?git@ssh\.dev\.azure\.com(?::v3|:22\/v3)\/([^/]+)\/([^/]+)\/(.+)$/.exec(
    u
  );
  if (az) return `https://dev.azure.com/${az[1]}/${az[2]}/_git/${az[3]}`;
  u = u
    .replace(/^git@([^:/]+):(?!\d+\/)/, 'https://$1/')
    .replace(/^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\//, 'https://$1/')
    .replace(/^git:\/\//, 'https://')
    .replace(/^http:\/\//, 'https://')
    .replace(/^https:\/\/[^@/]+@/, 'https://')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
  return /^https:\/\/[^/]+/.test(u) ? u : undefined;
}

/** The repository's web page for a product, from its https clone address. */
function webFor(product: GitProduct, https: string): string {
  const m = /^https:\/\/([^/]+)(\/.*)?$/.exec(https)!;
  const host = m[1];
  const path = m[2] || '';
  switch (product) {
    case 'bitbucket-server': {
      // Clone: /scm/PROJ/repo (https) or /PROJ/repo (SSH); web: /projects/PROJ/repos/repo
      const p = /^(.*?)(?:\/scm)?\/([^/]+)\/([^/]+)$/.exec(path);
      return p && !/\/projects\//.test(path)
        ? `https://${host}${p[1]}/projects/${p[2].toUpperCase()}/repos/${p[3]}`
        : https;
    }
    case 'gerrit': {
      // Clone: <base>/a/<project> or <base>/<project>; web: <base>/plugins/gitiles/<project>
      if (path.includes('/plugins/gitiles/')) return https;
      const g = /^(\/gerrit)?(?:\/a)?\/(.+)$/.exec(path);
      return g ? `https://${host}${g[1] || ''}/plugins/gitiles/${g[2]}` : https;
    }
    case 'azure': {
      // https://org@dev.azure.com/org/project/_git/repo is already the web page once the user is gone.
      return https;
    }
    default:
      return https;
  }
}

/** Which product a repository is on: a settings rule, else a known host or URL shape. */
export function productOf(https: string): { product?: GitProduct; templates?: Templates } {
  const bare = normalizePrefix(https);
  const rule = rules.find(r => bare === r.prefix || bare.startsWith(`${r.prefix}/`));
  if (rule) return { product: rule.product, templates: rule.templates };
  const host = /^https:\/\/([^/]+)/.exec(https)![1].toLowerCase();
  const path = https.slice(8 + host.length);
  if (host === 'github.com' || host.startsWith('github.') || host.includes('.github.'))
    return { product: 'github' };
  if (host === 'gitlab.com' || host.includes('gitlab') || path.includes('/-/'))
    return { product: 'gitlab' };
  if (host === 'bitbucket.org') return { product: 'bitbucket' };
  if (host.includes('bitbucket') || /^\/scm\//.test(path)) return { product: 'bitbucket-server' };
  if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com') || path.includes('/_git/'))
    return { product: 'azure' };
  if (/gitea|forgejo|gogs|codeberg|gitee/.test(host)) return { product: 'gitea' };
  if (host.includes('gerrit') || /^\/gerrit\//.test(path) || path.includes('/plugins/gitiles/'))
    return { product: 'gerrit' };
  if (host === 'git.sr.ht' || host.endsWith('.sr.ht')) return { product: 'sourcehut' };
  return {};
}

const isCommit = (rev?: string): rev is string => !!rev && /^[0-9a-f]{7,64}$/.test(rev);

function links(repoURL: string | undefined): { web: string; templates: Templates } | undefined {
  const https = repoURL ? httpsOf(repoURL) : undefined;
  if (!https) return undefined;
  const { product, templates } = productOf(https);
  if (templates) return { web: https, templates };
  if (!product) return undefined;
  return { web: webFor(product, https), templates: TEMPLATES[product] };
}

const fill = (t: string, vars: Record<string, string>) =>
  t.replace(/\{(web|sha|from|to)\}/g, (_, k: string) => vars[k]);

/** The repository's web page, when the product is known. */
export function repoWebURL(repoURL: string | undefined): string | undefined {
  return links(repoURL)?.web;
}

/** Browser URL of a commit; undefined when the product is unknown. */
export function commitURL(
  repoURL: string | undefined,
  rev: string | undefined
): string | undefined {
  const l = links(repoURL);
  if (!l || !isCommit(rev)) return undefined;
  return fill(l.templates.commit, { web: l.web, sha: rev });
}

/** Browser URL of the changes between two commits; undefined when the product is unknown. */
export function compareURL(
  repoURL: string | undefined,
  from: string | undefined,
  to: string | undefined
): string | undefined {
  const l = links(repoURL);
  if (!l?.templates.compare || !isCommit(from) || !isCommit(to) || from === to) return undefined;
  return fill(l.templates.compare, { web: l.web, from, to });
}
