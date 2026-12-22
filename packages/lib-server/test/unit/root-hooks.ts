/**
 * @fileoverview The root hooks of lib-server's unit tests, as mocha's `mochaHooks` plugin: they run in every file of
 * every worker, which a hook a module registers when it is first loaded does not (a parallel worker keeps its module
 * cache across the files it runs, so only the first file of a worker would get it).
 */

import {removeFakeHosts} from './fake-host.ts';

/** Removes the folders the fake hosts made, after each test and after the suite's own hooks. */
export const mochaHooks = {afterEach: removeFakeHosts};
