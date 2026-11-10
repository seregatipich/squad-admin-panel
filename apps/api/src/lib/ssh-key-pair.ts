import { generateKeyPair as generateKeyPairCb } from 'node:crypto';
import { promisify } from 'node:util';
import ssh2, { type ParsedKey } from 'ssh2';

// ssh2 is CommonJS: under real Node ESM (the production `node dist/index.js`)
// only the default import is guaranteed, and `utils` in particular is not a
// statically detectable named export — the api crash-looped on that once.
const sshUtils = ssh2.utils;

export interface SshKeyPair {
  /** PKCS#1 PEM, the format ssh2 dials with. */
  privateKeyPem: string;
  /** One `authorized_keys` line: `ssh-rsa <base64> <comment>`. */
  publicKeyLine: string;
}

const generateKeyPairAsync = promisify(generateKeyPairCb);

/**
 * Generates the key pair the worker will present to the game host. RSA 3072
 * because ssh2 parses Node's PKCS#1 PEM directly; Node's ed25519 PKCS#8
 * output is not a format ssh2 accepts.
 *
 * RSA-3072 generation costs hundreds of ms of CPU (more on a loaded
 * host), so this runs through the async/`libuv` threadpool variant rather
 * than `generateKeyPairSync`, which would otherwise block the event loop —
 * stalling every other in-flight request, WS log stream and heartbeat.
 */
export async function generateSshKeyPair(comment: string): Promise<SshKeyPair> {
  const { privateKey } = await generateKeyPairAsync('rsa', {
    modulusLength: 3072,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  return sshKeyPairFromPem(privateKey, comment);
}

/** Builds the pair from an RSA PKCS#1 PEM private key: the PEM itself and its `authorized_keys` line. */
export function sshKeyPairFromPem(privateKey: string, comment: string): SshKeyPair {
  const parsed = sshUtils.parseKey(privateKey);
  if (parsed instanceof Error) throw parsed;
  // The typings only describe a single key, but ssh2 can hand back an array.
  const key = Array.isArray(parsed) ? (parsed[0] as ParsedKey | undefined) : parsed;
  if (!key) throw new Error('ssh key generation produced no key');
  const safeComment = comment.replace(/[^\w.@-]+/g, '-');
  return {
    privateKeyPem: privateKey,
    publicKeyLine: `${key.type} ${key.getPublicSSH().toString('base64')} ${safeComment}`,
  };
}
