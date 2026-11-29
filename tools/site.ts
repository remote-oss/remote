/**
 * @fileoverview site: the documentation site's sources, made from the repository's own files at build time, with no
 * copy kept in the repository (`ruling-site-01`, #3382). `node tools/site.ts generate` writes the folder VitePress builds
 * from, `site/.generated/`: the landing page from the root README, one page per released extension from its package
 * README with its guides beside it, the release notes from the CHANGELOGs, and the developer guide. A repository link to
 * a published file becomes the link to its page, an image of `assets/` is published with the site, and any other
 * repository path becomes a link to GitHub, so the text reads the same on GitHub and on the site.
 *
 *     node tools/site.ts generate    write site/.generated/ and fail on a problem
 *     node tools/site.ts check       the same, then check the generated pages against the published set
 *
 * What is published is a list in this file; the design documents (`docs/adr`, `docs/architecture`), the tests, the tools
 * and the internal notes are not in it, and a link to one of the design documents is a problem the build fails on.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {sectionOf} from './release-tag.ts';
import {isMainModule, messageOf, REPOSITORY_ROOT} from './repository.ts';

/** The repository's address on GitHub, which an unpublished path is linked to. */
const REPOSITORY_URL = 'https://github.com/remote-oss/remote';

/** The site's own domain, which its Pages settings and its `CNAME` name. */
export const SITE_DOMAIN = 'remote-oss.org';

/** The folders of the repository whose files are design documents: never published, never linked from a page. */
const DESIGN_FOLDERS = ['docs/adr', 'docs/architecture'];

/** One released extension's place on the site. */
interface Extension {
  /** The folder of its pages, `/<route>/`. */
  route: string;
  /** The name the releases page gives it. */
  title: string;
  /** Its README, the page `/<route>/`. */
  readme: string;
  /** The folder of its guides, `/<route>/guide/`, when it has them. */
  guides?: string;
  /** Its CHANGELOG, a section of `/releases/`. */
  changelog: string;
}

/** The released extensions, in the order the releases page lists them. WSL and Remote - Tunnels are not released. */
export const EXTENSIONS: readonly Extension[] = [
  {
    route: 'remote-ssh',
    title: 'Remote - SSH',
    readme: 'packages/remote-ssh/README.md',
    guides: 'docs/remote-ssh',
    changelog: 'packages/remote-ssh/CHANGELOG.md',
  },
  {
    route: 'dev-containers',
    title: 'Dev Containers',
    readme: 'packages/remote-containers/README.md',
    guides: 'docs/remote-containers',
    changelog: 'packages/remote-containers/CHANGELOG.md',
  },
  {
    route: 'remote-explorer',
    title: 'Remote Explorer',
    readme: 'packages/remote-explorer/README.md',
    changelog: 'packages/remote-explorer/CHANGELOG.md',
  },
  {
    route: 'ssh-config-editing',
    title: 'Remote - SSH: Editing Configuration Files',
    readme: 'packages/remote-ssh-edit/README.md',
    changelog: 'packages/remote-ssh-edit/CHANGELOG.md',
  },
  {
    route: 'extension-pack',
    title: 'Remote Development',
    readme: 'packages/remote-extensionpack/README.md',
    changelog: 'docs/remote-extensionpack/CHANGELOG.md',
  },
];

/** A page of the site and the repository file it is made from; the releases page has none, it is made from several. */
export interface Page {
  /** The page's file in the generated folder, such as `remote-ssh/guide/getting-started.md`. */
  page: string;
  /** The repository file it is made from, or none for the releases page. */
  source?: string;
}

/** The markdown files directly in `folder` of the repository, sorted. */
function markdownIn(root: string, folder: string): string[] {
  const directory = path.join(root, folder);
  return existsSync(directory)
    ? readdirSync(directory)
        .filter(name => name.endsWith('.md'))
        .sort()
    : [];
}

/** Every page of the site, in order: the landing page, each extension's page and guides, the releases page, the developer guide. */
export function pagesOf(root: string): Page[] {
  const pages: Page[] = [{page: 'index.md', source: 'README.md'}];
  for (const extension of EXTENSIONS) {
    pages.push({
      page: `${extension.route}/index.md`,
      source: extension.readme,
    });
    const {guides} = extension;
    for (const name of guides === undefined ? [] : markdownIn(root, guides)) {
      pages.push({
        page: `${extension.route}/guide/${name === 'README.md' ? 'index.md' : name}`,
        source: `${String(guides)}/${name}`,
      });
    }
  }
  pages.push(
    {page: 'releases/index.md'},
    {page: 'development/index.md', source: 'DEVELOPMENT.md'},
  );
  return pages;
}

/** The route of a page, `/remote-ssh/guide/getting-started` or `/remote-ssh/` for an index. */
function routeOf(page: string): string {
  const route = `/${page.replace(/\.md$/, '')}`;
  return route.endsWith('/index') ? route.slice(0, -'index'.length) : route;
}

/** The problems a rewrite finds in one text, and the text. */
interface Rewritten {
  text: string;
  problems: string[];
}

/** Whether a link target leaves the repository's files: a scheme, a protocol-relative address or an anchor in the page. */
function isOutside(target: string): boolean {
  return /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target);
}

/** The repository path a link of `from` names, or none when it leaves the repository. */
function resolved(from: string, target: string): string | undefined {
  const joined = path.posix.normalize(
    path.posix.join(path.posix.dirname(from), target),
  );
  return joined.startsWith('../') || joined === '..' ? undefined : joined;
}

/** The link a repository path becomes on the site: its page, its published image, or GitHub. */
function linkTo(
  repositoryPath: string,
  fragment: string,
  routes: ReadonlyMap<string, string>,
  isFolder: boolean,
): {link: string; problem?: string} {
  const route =
    routes.get(repositoryPath) ??
    (isFolder ? routes.get(`${repositoryPath}/README.md`) : undefined);
  if (route !== undefined) {
    // `#readme` names the folder's README on GitHub, which is the page itself on the site
    return {
      link: `${route}${fragment === '' || fragment === 'readme' ? '' : `#${fragment}`}`,
    };
  }
  if (repositoryPath.startsWith('assets/')) {
    return {link: `/${repositoryPath}`};
  }
  if (
    DESIGN_FOLDERS.some(
      folder =>
        repositoryPath === folder || repositoryPath.startsWith(`${folder}/`),
    )
  ) {
    return {
      link: `${REPOSITORY_URL}/blob/main/${repositoryPath}`,
      problem: `links to ${repositoryPath}, a design document`,
    };
  }
  const where = isFolder ? 'tree' : 'blob';
  return {
    link: `${REPOSITORY_URL}/${where}/main/${repositoryPath}${fragment === '' ? '' : `#${fragment}`}`,
  };
}

/** Whether `repositoryPath` is a folder of the repository (a link to `packages/remote-ssh`, not to a file). */
function isFolder(root: string, repositoryPath: string): boolean {
  const full = path.join(root, repositoryPath);
  return existsSync(full) && statSync(full).isDirectory();
}

/** The HTML elements the repository's texts use as markup; any other tag-shaped text is a word in angle brackets. */
const MARKUP_ELEMENTS = new Set([
  'a',
  'b',
  'blockquote',
  'br',
  'code',
  'details',
  'div',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'kbd',
  'li',
  'ol',
  'p',
  'picture',
  'pre',
  'source',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'ul',
]);

/**
 * A line of prose with what only looks like markup made plain text, so that GitHub's and the site's renderers read it
 * alike: a word in angle brackets (`<host>`) that is no HTML element, and a double brace (`{{`), which VitePress reads as
 * a template. Inline code is left as it is; both are literal there already.
 */
export function plainProse(line: string): string {
  return line
    .split(/(`+[^`]*`+)/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .replace(
              /<(\/?)([A-Za-z][\w-]*)(?![\w:-])([^>]*)>/g,
              (whole, close: string, name: string, rest: string) =>
                MARKUP_ELEMENTS.has(name.toLowerCase())
                  ? whole
                  : `&lt;${close}${name}${rest}&gt;`,
            )
            .replace(/\{\{/g, '&#123;&#123;'),
    )
    .join('');
}

/**
 * The text of the repository file `from` with its links and images made links of the site. The routes name the
 * published files by repository path. Code fences are left as they are. A link to a design document is a problem.
 */
export function rewriteLinks(
  root: string,
  from: string,
  text: string,
  routes: ReadonlyMap<string, string>,
): Rewritten {
  const problems: string[] = [];
  function rewriteTarget(target: string): string {
    if (isOutside(target) || target.startsWith('/')) {
      return target;
    }
    const hash = target.indexOf('#');
    const pathPart = hash < 0 ? target : target.slice(0, hash);
    const fragment = hash < 0 ? '' : target.slice(hash + 1);
    const repositoryPath = resolved(from, pathPart);
    if (repositoryPath === undefined) {
      problems.push(`${from}: ${target} leaves the repository`);
      return target;
    }
    const {link, problem} = linkTo(
      repositoryPath,
      fragment,
      routes,
      isFolder(root, repositoryPath),
    );
    if (problem !== undefined) {
      problems.push(`${from}: ${target} ${problem}`);
    }
    return link;
  }
  let inFence = false;
  const lines = text.split('\n').map(line => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence) {
      return line;
    }
    return plainProse(line)
      .replace(
        /(\]\()([^)\s]+)/g,
        (matched, open: string, target: string) =>
          `${open}${rewriteTarget(target)}`,
      )
      .replace(
        /\b(src|href)="([^"]*)"/g,
        (matched, name: string, target: string) =>
          `${name}="${rewriteTarget(target)}"`,
      );
  });
  return {text: lines.join('\n'), problems};
}

/** The route of each published repository file, by its repository path. */
export function routesOf(root: string): Map<string, string> {
  const routes = new Map<string, string>();
  for (const {page, source} of pagesOf(root)) {
    if (source !== undefined) {
      routes.set(source, routeOf(page));
    }
  }
  return routes;
}

/** The versions a changelog names, newest first as the file lists them. */
function versionsOf(changelog: string): string[] {
  return changelog
    .split('\n')
    .filter(line => line.startsWith('## '))
    .map(line => line.slice('## '.length));
}

/**
 * The releases page: a heading for each released extension, and under it each version's notes as its changelog gives
 * them, the headings of the notes one level down.
 */
export function releasesPage(
  root: string,
  routes: ReadonlyMap<string, string>,
): Rewritten {
  const problems: string[] = [];
  const parts = ['# Releases', ''];
  for (const extension of EXTENSIONS) {
    const file = path.join(root, extension.changelog);
    parts.push(`## ${extension.title}`, '');
    if (!existsSync(file)) {
      problems.push(`${extension.changelog}: no such file`);
      continue;
    }
    const changelog = readFileSync(file, 'utf8');
    for (const version of versionsOf(changelog)) {
      const notes = sectionOf(changelog, version);
      const rewritten = rewriteLinks(root, extension.changelog, notes, routes);
      problems.push(...rewritten.problems);
      parts.push(
        `### ${extension.title} ${version}`,
        '',
        rewritten.text.replace(/^### /gm, '#### '),
        '',
      );
    }
  }
  return {text: `${parts.join('\n').trimEnd()}\n`, problems};
}

/** Where the generated folder is, relative to the repository. */
const GENERATED_FOLDER = 'site/.generated';

/**
 * Writes the generated folder of the site: every page, the images of `assets/` under `public/assets/`. Gives the
 * problems found, which the caller fails on.
 */
export function generate(root: string, folder = GENERATED_FOLDER): string[] {
  const target = path.join(root, folder);
  rmSync(target, {recursive: true, force: true});
  const routes = routesOf(root);
  const problems: string[] = [];
  for (const {page, source} of pagesOf(root)) {
    const file = path.join(target, page);
    mkdirSync(path.dirname(file), {recursive: true});
    if (source === undefined) {
      const releases = releasesPage(root, routes);
      problems.push(...releases.problems);
      writeFileSync(file, releases.text);
      continue;
    }
    const sourceFile = path.join(root, source);
    if (!existsSync(sourceFile)) {
      problems.push(`${source}: no such file`);
      continue;
    }
    const rewritten = rewriteLinks(
      root,
      source,
      readFileSync(sourceFile, 'utf8'),
      routes,
    );
    problems.push(...rewritten.problems);
    writeFileSync(file, rewritten.text);
  }
  // the custom domain: the built site carries it, as GitHub Pages reads it from the published files
  mkdirSync(path.join(target, 'public'), {recursive: true});
  writeFileSync(path.join(target, 'public', 'CNAME'), `${SITE_DOMAIN}\n`);
  const assets = path.join(root, 'assets');
  if (existsSync(assets)) {
    cpSync(assets, path.join(target, 'public', 'assets'), {recursive: true});
  }
  return problems;
}

/** A link of the site's navigation. */
interface NavigationLink {
  text: string;
  link: string;
}

/** The title of a page: its first heading, or the name of its file where it has none. */
function titleOf(root: string, page: Page): string {
  const source = page.source;
  if (source !== undefined && existsSync(path.join(root, source))) {
    const heading = /^# (.+)$/m.exec(
      readFileSync(path.join(root, source), 'utf8'),
    );
    if (heading?.[1] !== undefined) {
      return heading[1].trim();
    }
  }
  return path.basename(page.page, '.md');
}

/**
 * The navigation of the site: the top bar (the extensions, the releases, GitHub) and, for each extension with guides,
 * the sidebar of its page and its guides. Every link is a route of a page of the published set.
 */
export function navigationOf(root: string): {
  nav: Array<NavigationLink | {text: string; items: NavigationLink[]}>;
  sidebar: Record<string, NavigationLink[]>;
} {
  const pages = pagesOf(root);
  const sidebar: Record<string, NavigationLink[]> = {};
  for (const extension of EXTENSIONS) {
    if (extension.guides === undefined) {
      continue;
    }
    sidebar[`/${extension.route}/`] = pages
      .filter(page => page.page.startsWith(`${extension.route}/`))
      .map(page => ({
        // the extension's page and its guide are headed alike in the repository, so the sidebar names them by what they are
        text: page.page.endsWith('/index.md')
          ? page.page.includes('/guide/')
            ? 'Guide'
            : 'Overview'
          : titleOf(root, page),
        link: routeOf(page.page),
      }));
  }
  return {
    // eslint-disable-next-line id-length -- VitePress's own name for the top bar
    nav: [
      {
        text: 'Extensions',
        items: EXTENSIONS.map(extension => ({
          text: extension.title,
          link: `/${extension.route}/`,
        })),
      },
      {text: 'Releases', link: '/releases/'},
      {text: 'Development', link: '/development/'},
      {text: 'GitHub', link: REPOSITORY_URL},
    ],
    sidebar,
  };
}

/** The markdown pages under `folder`, as paths relative to it, sorted; the `public` folder and dot folders are not pages. */
export function pagesBelow(folder: string): string[] {
  const found: string[] = [];
  function walk(directory: string): void {
    for (const entry of readdirSync(directory, {withFileTypes: true})) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.')) {
        if (entry.name !== 'public') {
          walk(full);
        }
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        found.push(path.relative(folder, full).split(path.sep).join('/'));
      }
    }
  }
  walk(folder);
  return found.sort();
}

/**
 * What is wrong with the generated folder: a page that is not in the published set, a page of the set that is
 * missing, and a page that holds a link to a design document.
 */
export function checkGenerated(
  root: string,
  generated = GENERATED_FOLDER,
): string[] {
  const folder = path.join(root, generated);
  const expected = pagesOf(root)
    .map(each => each.page)
    .sort();
  const found = pagesBelow(folder);
  const problems = [
    ...found
      .filter(page => !expected.includes(page))
      .map(page => `${page} is not in the published set`),
    ...expected
      .filter(page => !found.includes(page))
      .map(page => `${page} of the published set is not generated`),
  ];
  const domain = path.join(folder, 'public', 'CNAME');
  if (
    !existsSync(domain) ||
    readFileSync(domain, 'utf8').trim() !== SITE_DOMAIN
  ) {
    problems.push(`public/CNAME does not name ${SITE_DOMAIN}`);
  }
  for (const page of found) {
    const text = readFileSync(path.join(folder, page), 'utf8');
    for (const design of DESIGN_FOLDERS) {
      if (text.includes(`/${design}/`) || text.includes(`/${design})`)) {
        problems.push(`${page} links into ${design}`);
      }
    }
  }
  return problems;
}

/**
 * The anchor of a heading as GitHub makes it, so that `#1-install-the-extension` in a guide names the same heading on the
 * site: lower case, the characters that are not letters, digits, spaces or hyphens dropped, each space a hyphen.
 */
export function githubAnchor(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

if (isMainModule(import.meta.url)) {
  try {
    const command = process.argv[2];
    const problems = generate(REPOSITORY_ROOT);
    if (command === 'check') {
      problems.push(...checkGenerated(REPOSITORY_ROOT));
    }
    if (problems.length > 0) {
      for (const problem of problems) {
        console.error(`site: ${problem}`);
      }
      process.exitCode = 1;
    } else {
      console.log(`site: ${GENERATED_FOLDER} is written`);
    }
  } catch (error) {
    console.error(`site: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
