/**
 * @fileoverview The name of a unique volume: the repository's name, the ref or pull request it names, and the SHA-256
 * of the source, so that two sources never share a volume and one source always finds its own.
 */
import type { CloneSource } from './clone-source.ts';
/**
 * The unique volume's name, `<repository>[-<segment>]-<digest>`: the digest is over the source as typed or resolved,
 * and only the name is made valid for Docker, while the folder and the labels keep the repository's real name.
 */
export declare function uniqueVolumeName(source: CloneSource): string;
