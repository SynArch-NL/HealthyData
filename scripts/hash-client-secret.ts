// Prints the hash of a client secret for AUTH_CLIENTS (secretHashes), or generates a new secret.
//
//   printf '%s' "$SECRET" | npx tsx scripts/hash-client-secret.ts    # prints the hash
//   npx tsx scripts/hash-client-secret.ts < /dev/null                 # prints a new secret, then its hash
//
// The hash is the lowercase hex SHA-256 of the secret's UTF-8 bytes. A generated secret is 32 random
// bytes as base64url without padding (43 characters). A trailing line break on stdin is ignored.
// The secret belongs to the client only; HD's configuration holds the hash.
import { generateSecret, hashSecret, isUsableSecret } from '../src/auth/client-credentials';

async function readStdin(): Promise<string> {
  // An interactive terminal counts as empty input instead of waiting for end-of-file.
  if (process.stdin.isTTY) {
    return '';
  }

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }

  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

async function main(): Promise<void> {
  const secret = await readStdin();

  if (secret === '') {
    const generated = generateSecret();
    process.stderr.write('New client secret (line 1) and its hash for secretHashes (line 2):\n');
    process.stdout.write(`${generated}\n${hashSecret(generated)}\n`);
    return;
  }

  if (!isUsableSecret(secret)) {
    throw new Error('The secret contains characters that cannot be sent in an Authorization: Bearer header (allowed: A-Z a-z 0-9 - . _ ~ + / and trailing =).');
  }

  process.stdout.write(`${hashSecret(secret)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
