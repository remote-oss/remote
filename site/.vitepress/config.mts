/**
 * @fileoverview The documentation site's VitePress configuration. The pages are written by `tools/site.ts` into
 * `site/.generated/` from the repository's own files; this file only says how they are shown.
 */

import {defineConfig} from 'vitepress';
import {githubAnchor, navigationOf, SITE_DOMAIN} from '../../tools/site.ts';
import {REPOSITORY_ROOT} from '../../tools/repository.ts';

const navigation = navigationOf(REPOSITORY_ROOT);

export default defineConfig({
  title: 'remote-oss',
  description:
    'Open-source remote development for Code - OSS and the editors built on it.',
  lang: 'en-US',
  srcDir: '.generated',
  cleanUrls: true,
  // VitePress's own files go to `_assets`, so that `/assets/` is the repository's images alone
  assetsDir: '_assets',
  lastUpdated: false,
  sitemap: {hostname: `https://${SITE_DOMAIN}/`},
  head: [
    ['link', {rel: 'icon', href: '/assets/icons/remote-extensionpack.png'}],
  ],
  markdown: {
    // the anchors GitHub makes, so that a link to a heading reads the same in the repository and on the site
    anchor: {slugify: githubAnchor},
    headers: {slugify: githubAnchor},
    toc: {slugify: githubAnchor},
  },
  themeConfig: {
    logo: '/assets/icons/remote-extensionpack.png',
    nav: navigation.nav,
    sidebar: navigation.sidebar,
    search: {provider: 'local'},
    socialLinks: [
      {icon: 'github', link: 'https://github.com/remote-oss/remote'},
    ],
    footer: {message: 'Released under the MIT licence.'},
  },
});
