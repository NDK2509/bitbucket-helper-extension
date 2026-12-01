/** Only https://bitbucket.org links (and its subdomains' parent host) are opened in the browser. */
export function isBitbucketWebUrl(value: string | undefined): value is string {
  if (!value) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'bitbucket.org' && url.port === '';
  } catch {
    return false;
  }
}

export function pullRequestWebUrl(workspace: string, slug: string, id: number): string {
  return `https://bitbucket.org/${encodeURIComponent(workspace)}/${encodeURIComponent(slug)}/pull-requests/${id}`;
}
