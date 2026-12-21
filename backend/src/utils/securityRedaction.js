/**
 * Redaction helpers for security audit records (#551, #554).
 *
 * Audit rows are kept for investigations, so they keep enough to correlate
 * activity (network prefix, client family) without storing full personal
 * data: IPv4 addresses keep their /24, IPv6 addresses their /48, and
 * user-agent strings are stripped of control characters and truncated.
 */
const net = require('net');

const USER_AGENT_MAX_LENGTH = 200;

/** IPv4 → a.b.c.0/24, IPv6 → first three hextets ::/48, anything else → null. */
function redactIp(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let ip = raw.trim();
  // Express reports IPv4 clients on dual-stack sockets as ::ffff:a.b.c.d.
  if (ip.toLowerCase().startsWith('::ffff:') && net.isIPv4(ip.slice(7))) ip = ip.slice(7);

  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.');
    return `${a}.${b}.${c}.0/24`;
  }
  if (net.isIPv6(ip)) {
    const [head, tail = ''] = ip.toLowerCase().split('::');
    const headParts = head ? head.split(':') : [];
    const tailParts = tail ? tail.split(':') : [];
    const missing = 8 - headParts.length - tailParts.length;
    const full = [...headParts, ...Array(Math.max(missing, 0)).fill('0'), ...tailParts];
    return `${full.slice(0, 3).map((h) => h.replace(/^0+(?=.)/, '')).join(':')}::/48`;
  }
  return null;
}

/** Drops control characters and caps the length; empty → null. */
function redactUserAgent(raw) {
  if (!raw || typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > USER_AGENT_MAX_LENGTH ? `${cleaned.slice(0, USER_AGENT_MAX_LENGTH)}…` : cleaned;
}

module.exports = { redactIp, redactUserAgent, USER_AGENT_MAX_LENGTH };
