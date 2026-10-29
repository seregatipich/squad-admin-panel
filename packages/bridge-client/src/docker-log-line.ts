/**
 * The RFC 3339 timestamp `docker logs --timestamps` (the bridge's `container_logs_follow`, see
 * `docs/components/bridge/api.md`) puts in front of every line, and the space after it: UTC (`Z`)
 * from the json-file driver, an offset from a driver that reports local time. The Squad line parser
 * is anchored at the line's `[`, so the prefix is removed before a line reaches it.
 */
const DOCKER_TIMESTAMP_PREFIX =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})) ?/;

/**
 * Splits one line of a `container_logs_follow` stream into Docker's timestamp and the log text.
 *
 * @param line One line without its line terminator.
 * @returns The prefix timestamp as Docker wrote it (`undefined` when the line carries none) and the
 *   line without the prefix.
 */
export function splitDockerTimestamp(line: string): {
  timestamp: string | undefined;
  text: string;
} {
  return {
    timestamp: DOCKER_TIMESTAMP_PREFIX.exec(line)?.[1],
    text: line.replace(DOCKER_TIMESTAMP_PREFIX, ''),
  };
}
