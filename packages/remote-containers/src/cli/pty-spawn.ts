/** Wraps `ptyModule.spawn` so that `spawned` sees each terminal it gives, with its arguments. */
export function onEachSpawn(
  ptyModule: {spawn: (...spawnArguments: never[]) => unknown},
  spawned: (terminal: unknown, spawnArguments: readonly unknown[]) => void,
): void {
  const original = ptyModule.spawn.bind(ptyModule) as (
    ...spawnArguments: unknown[]
  ) => unknown;
  ptyModule.spawn = (...spawnArguments: unknown[]): unknown => {
    const terminal = original(...spawnArguments);
    spawned(terminal, spawnArguments);
    return terminal;
  };
}
