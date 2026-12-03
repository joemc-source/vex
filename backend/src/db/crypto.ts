import crypto from 'node:crypto';

const SCRYPT_KEYLEN = 64;
const HKDF_SALT = Buffer.from('vex-hkdf-salt-v2', 'utf8');

export class SecretDecryptionError extends Error {
  constructor(
    message = 'Stored secret could not be decrypted. VEX_SECRET_KEY may have changed — re-enter credentials in Settings.'
  ) {
    super(message);
    this.name = 'SecretDecryptionError';
  }
}

function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

// Precomputed dummy scrypt hash for constant-time unknown-user login verification
const DUMMY_PASSWORD_HASH = (() => {
  const salt = '00112233445566778899aabbccddeeff';
  const derived = crypto.scryptSync('vex-dummy-timing-password', salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${derived}`;
})();

export function hashPasswordSync(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${derived}`;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt)).toString('hex');
  return `${salt}:${derived}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = await scryptAsync(password, salt);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export async function verifyDummyPassword(password: string): Promise<void> {
  await verifyPassword(password, DUMMY_PASSWORD_HASH);
}

function deriveDomainKey(secretKey: string, domain: string, length = 32): Buffer {
  return Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(secretKey, 'utf8'), HKDF_SALT, Buffer.from(domain, 'utf8'), length)
  );
}

function deriveLegacyAesKey(secretKey: string): Buffer {
  return crypto.createHash('sha256').update(secretKey, 'utf8').digest();
}

export function encryptSecret(plaintext: string, secretKey: string): string {
  const key = deriveDomainKey(secretKey, 'vex:aes-secret-encryption:v2', 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(ciphertext: string, secretKey: string): string {
  const parts = ciphertext.split(':');
  let key: Buffer;
  let ivHex: string;
  let tagHex: string;
  let dataHex: string;

  if (parts.length === 4 && parts[0] === 'v2') {
    [, ivHex, tagHex, dataHex] = parts;
    key = deriveDomainKey(secretKey, 'vex:aes-secret-encryption:v2', 32);
  } else if (parts.length === 3) {
    // Backwards-compatible decryption for pre-v1.5 ciphertexts
    [ivHex, tagHex, dataHex] = parts;
    key = deriveLegacyAesKey(secretKey);
  } else {
    throw new SecretDecryptionError('Invalid encrypted secret format');
  }

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    throw new SecretDecryptionError();
  }
}

export interface BaseTokenPayload {
  iat: number;
  exp: number;
}

export function signToken<T extends Record<string, unknown>>(
  typ: string,
  payload: T,
  secretKey: string,
  ttlSeconds: number
): string {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = {
    ...payload,
    iat: now,
    exp: now + ttlSeconds,
  };
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ })).toString('base64url');
  const body = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const signingKey = deriveDomainKey(secretKey, `vex:token:${typ}:v2`, 32);
  const signature = crypto
    .createHmac('sha256', signingKey)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function verifyToken<T extends BaseTokenPayload>(
  typ: string,
  token: string,
  secretKey: string
): T | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;

    const decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as {
      alg?: string;
      typ?: string;
    };
    if (decodedHeader.alg !== 'HS256' || decodedHeader.typ !== typ) {
      return null;
    }

    const signingKey = deriveDomainKey(secretKey, `vex:token:${typ}:v2`, 32);
    const expectedSig = crypto
      .createHmac('sha256', signingKey)
      .update(`${header}.${body}`)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }

    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    if (!decoded || typeof decoded.exp !== 'number' || decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export interface SessionPayload extends BaseTokenPayload {
  sid: string;
  sub: string;
  username: string;
  role: 'admin' | 'operator' | 'viewer';
  tv: number;
}

export function signSessionToken(
  payload: Omit<SessionPayload, 'iat' | 'exp'>,
  secretKey: string,
  ttlSeconds = 60 * 60 * 24 * 7
): string {
  return signToken('JWT', payload, secretKey, ttlSeconds);
}

export function verifySessionToken(token: string, secretKey: string): SessionPayload | null {
  const decoded = verifyToken<SessionPayload>('JWT', token, secretKey);
  if (!decoded || !decoded.sid || !decoded.sub || typeof decoded.tv !== 'number') {
    return null;
  }
  return decoded;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(encoded: string): Buffer {
  const cleaned = encoded.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function generateTotpCode(
  secretBase32: string,
  timeMs = Date.now(),
  stepSeconds = 30,
  digits = 6
): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(timeMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, '0');
}

export function verifyTotpCodeStep(
  secretBase32: string,
  code: string,
  options: {
    windowSteps?: number;
    timeMs?: number;
    stepSeconds?: number;
    lastUsedStep?: number | null;
  } = {}
): { valid: boolean; step: number | null } {
  const normalized = code.replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(normalized)) return { valid: false, step: null };

  const windowSteps = options.windowSteps ?? 1;
  const timeMs = options.timeMs ?? Date.now();
  const stepSeconds = options.stepSeconds ?? 30;
  const baseStep = Math.floor(timeMs / 1000 / stepSeconds);

  const candidateBuf = Buffer.from(normalized, 'utf8');
  let matchedStep: number | null = null;
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const step = baseStep + delta;
    const expected = generateTotpCode(secretBase32, step * stepSeconds * 1000, stepSeconds, 6);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (
      candidateBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, expectedBuf)
    ) {
      matchedStep = step;
    }
  }

  if (matchedStep === null) {
    return { valid: false, step: null };
  }
  if (
    options.lastUsedStep !== undefined &&
    options.lastUsedStep !== null &&
    matchedStep <= options.lastUsedStep
  ) {
    return { valid: false, step: null };
  }
  return { valid: true, step: matchedStep };
}

export function verifyTotpCode(
  secretBase32: string,
  code: string,
  windowSteps = 1,
  timeMs = Date.now(),
  stepSeconds = 30
): boolean {
  return verifyTotpCodeStep(secretBase32, code, { windowSteps, timeMs, stepSeconds }).valid;
}

export function buildOtpauthUri(username: string, secretBase32: string, issuer = 'Vex'): string {
  const encIssuer = encodeURIComponent(issuer);
  const encLabel = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${encLabel}?secret=${encodeURIComponent(secretBase32)}&issuer=${encIssuer}&algorithm=SHA1&digits=6&period=30`;
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(8);
    let chars = '';
    for (let j = 0; j < 8; j++) {
      chars += RECOVERY_ALPHABET[bytes[j] % RECOVERY_ALPHABET.length];
    }
    codes.push(`${chars.slice(0, 4)}-${chars.slice(4)}`);
  }
  return codes;
}

export function hashRecoveryCode(code: string, secretKey: string): string {
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const key = deriveDomainKey(secretKey, 'vex:recovery-code:v2', 32);
  const digest = crypto.createHmac('sha256', key).update(`recovery:${normalized}`).digest('hex');
  return `v2:${digest}`;
}

function hashLegacyRecoveryCode(code: string, secretKey: string): string {
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return crypto.createHmac('sha256', secretKey).update(`recovery:${normalized}`).digest('hex');
}

export function verifyAndConsumeRecoveryCode(
  code: string,
  storedHashes: string[],
  secretKey: string
): { matched: boolean; remainingHashes: string[] } {
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (normalized.length < 6) {
    return { matched: false, remainingHashes: storedHashes };
  }
  const v2Buf = Buffer.from(hashRecoveryCode(normalized, secretKey), 'utf8');
  const legacyBuf = Buffer.from(hashLegacyRecoveryCode(normalized, secretKey), 'utf8');

  let matchIndex = -1;
  for (let i = 0; i < storedHashes.length; i++) {
    const stored = storedHashes[i];
    const expectedBuf = Buffer.from(stored, 'utf8');
    const candidateBuf = stored.startsWith('v2:') ? v2Buf : legacyBuf;
    if (
      candidateBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, expectedBuf)
    ) {
      matchIndex = i;
    }
  }
  if (matchIndex === -1) {
    return { matched: false, remainingHashes: storedHashes };
  }
  const remainingHashes = storedHashes.filter((_, idx) => idx !== matchIndex);
  return { matched: true, remainingHashes };
}

export interface TotpChallengePayload extends BaseTokenPayload {
  jti: string;
  sub: string;
  tv: number;
}

export function signTotpChallengeToken(
  payload: { sub: string; tv: number; jti?: string },
  secretKey: string,
  ttlSeconds = 300
): string {
  return signToken(
    'TOTP_CHALLENGE',
    {
      jti: payload.jti ?? crypto.randomUUID(),
      sub: payload.sub,
      tv: payload.tv,
    },
    secretKey,
    ttlSeconds
  );
}

export function verifyTotpChallengeToken(
  token: string,
  secretKey: string
): TotpChallengePayload | null {
  const decoded = verifyToken<TotpChallengePayload>('TOTP_CHALLENGE', token, secretKey);
  if (!decoded || !decoded.jti || !decoded.sub || typeof decoded.tv !== 'number') {
    return null;
  }
  return decoded;
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export interface OidcStatePayload extends BaseTokenPayload {
  state: string;
  codeVerifier: string;
  nonce: string;
  linkUserId?: string;
}

export function signOidcStateToken(
  payload: { state: string; codeVerifier: string; nonce: string; linkUserId?: string },
  secretKey: string,
  ttlSeconds = 600
): string {
  return signToken('OIDC_STATE', payload, secretKey, ttlSeconds);
}

export function verifyOidcStateToken(token: string, secretKey: string): OidcStatePayload | null {
  const decoded = verifyToken<OidcStatePayload>('OIDC_STATE', token, secretKey);
  if (!decoded || !decoded.state || !decoded.codeVerifier || !decoded.nonce) {
    return null;
  }
  return decoded;
}
