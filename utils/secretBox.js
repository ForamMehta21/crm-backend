/**
 * Encrypts tenant secrets (WhatsApp token, Gmail app password) before they are stored in the database.
 * AES-256-GCM. Key: TENANT_SECRET_KEY (any long random string; put it in AWS Secrets Manager crm/prod/app).
 * Stored format: "enc:v1:<iv b64>:<tag b64>:<ciphertext b64>".
 *
 * Changing TENANT_SECRET_KEY makes stored secrets unreadable: they must then be entered again.
 */
const crypto = require('crypto');

const PREFIX = 'enc:v1:';

const key = () => {
  const raw = process.env.TENANT_SECRET_KEY;
  if (!raw) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('TENANT_SECRET_KEY is not set; cannot store or read business WhatsApp/Gmail secrets');
    }
    // Development only: derived from JWT_SECRET so local setups work without extra config
    return crypto.createHash('sha256').update(`dev-tenant-secrets:${process.env.JWT_SECRET || ''}`).digest();
  }
  return crypto.createHash('sha256').update(raw).digest();
};

const encrypt = (plain) => {
  if (plain === null || plain === undefined || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
};

const decrypt = (stored) => {
  if (!stored) return null;
  if (!stored.startsWith(PREFIX)) return stored; // value saved before encryption existed
  const [iv, tag, data] = stored.slice(PREFIX.length).split(':').map((p) => Buffer.from(p, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
};

module.exports = { encrypt, decrypt };
