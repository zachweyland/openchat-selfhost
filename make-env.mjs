// Prints a new .env with fresh keys, in the shapes OpenChat's packages/auth uses. Run once, straight into the file.
import { randomBytes, generateKeyPairSync } from 'node:crypto';
const b = (buf) => Buffer.from(buf).toString('base64url');
const signing = (kid) => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return JSON.stringify({ active: { kid, privateKey: b(privateKey.export({ type: 'pkcs8', format: 'der' })), publicKey: publicKey.export({ format: 'jwk' }).x } });
};
const url = process.argv[2];
console.log(`PUBLIC_URL=${url}
AUTH_SIGNING_KEY=${signing('auth-1')}
RELAY_SIGNING_KEY=${signing('relay-1')}
DATA_ENCRYPTION_KEY=${JSON.stringify({ active: { version: 1, key: b(randomBytes(32)) } })}
OPERATOR_TOKEN=${b(randomBytes(32))}
SETUP_CODE=${b(randomBytes(12))}
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_EHLO=example.com
SYSTEM_EMAIL_FROM=noreply@example.com
EMAIL_REPLY_TO=hello@example.com
ANTHROPIC_API_KEY=
CLAUDE_MODEL=claude-haiku-5-5
CLAUDE_DAILY_USD=3
LIMIT_ASSISTANT_ANSWERS_PER_WORKSPACE_PER_DAY=400`);
