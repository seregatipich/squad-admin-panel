/**
 * Release identifiers shared by the stand host tests (deploy, rollback and the
 * forced-command entry) so the three files describe the same release.
 */
export const IMAGE_REPO = 'squad-panel';
export const RELEASE_SHA = 'a'.repeat(40);

export function imageRef(name: string, fill: string): string {
  return `${IMAGE_REPO}/${name}:img-${fill.repeat(20)}`;
}
