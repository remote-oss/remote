import {containersLogSince} from './harness.ts';
import {notificationCentre} from './renderer.ts';

/**
 * The three texts of the Compose conditions that no dialog, notification or log line may show (F-0413 AC-53): S135 as a
 * whole, and S211 and S358 by their first words. A text counts when a surface holds it as a case-sensitive substring.
 */
const FORBIDDEN_TEXTS = [
  'Docker Compose returned an error.',
  "Invalid docker-compose file '",
  'The following referenced docker compose files do not exist: ',
];

/**
 * Whether any of the forbidden texts is in the message or details of `dialog`, in a notification of window `name`'s
 * centre (none when the window has left, `undefined`), or in a line of the Dev Containers log after the first `mark` of them.
 */
export async function forbiddenShown(
  name: string | undefined,
  mark: number,
  dialog?: {message: string; details: string},
): Promise<boolean> {
  const surfaces = [
    ...(dialog === undefined ? [] : [dialog.message, dialog.details]),
    ...(name === undefined ? [] : await notificationCentre(name)),
    ...containersLogSince(mark),
  ];
  return surfaces.some(surface =>
    FORBIDDEN_TEXTS.some(text => surface.includes(text)),
  );
}
