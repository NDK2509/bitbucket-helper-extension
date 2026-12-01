/**
 * US-062: the discovery notice is shown once, and again only when the number of
 * workspaces changes by more than 50% since it was last shown. (The story measures repos;
 * repos are not enumerated before the reviewer sweep exists, so workspaces are used.)
 */
export function shouldShowFirstRunNotice(
  shownForCount: number | undefined,
  currentCount: number,
): boolean {
  if (shownForCount === undefined) {
    return true;
  }
  if (shownForCount === 0) {
    return currentCount > 0;
  }
  return Math.abs(currentCount - shownForCount) / shownForCount > 0.5;
}
