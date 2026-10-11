import { createHash } from 'node:crypto';

/**
 * Strong ETag for a response body: the quoted SHA-256 of its text.
 *
 * @param body - The serialised response body.
 * @returns The entity tag, quotes included, ready for the `ETag` header.
 */
export function computeEtag(body: string): string {
  return `"${createHash('sha256').update(body).digest('hex')}"`;
}

/**
 * RFC 9110 §13.1.2 `If-None-Match` evaluation: the header is a
 * comma-separated list (or `*`) and uses weak comparison, so a `W/` prefix
 * on either side is ignored.
 *
 * @param header - The request's `If-None-Match` value, if any.
 * @param etag - The current entity tag of the response.
 * @returns `true` when the client's copy is current and a 304 may be sent.
 */
export function ifNoneMatchHits(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const strip = (tag: string) => tag.trim().replace(/^W\//, '');
  const target = strip(etag);
  return header.split(',').some((candidate) => {
    const tag = candidate.trim();
    return tag === '*' || strip(tag) === target;
  });
}
