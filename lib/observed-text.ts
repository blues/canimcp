/**
 * How to read the free text in an observation. The ingester, the promotion
 * rules and the site share these. No node built-ins, so Preact islands can
 * import it.
 */

/** The form a real version has. The probe reports any text that two reporters sent. */
export const PLAIN_VERSION = /^[A-Za-z0-9.+_-]{1,64}$/;

/** What mcp-remote adds to the name of the client it connects for. */
export const MCP_REMOTE_SUFFIX = / \(via mcp-remote \d{1,4}\.\d{1,4}\.\d{1,4}(?:-\d{1,4})?\)$/;
