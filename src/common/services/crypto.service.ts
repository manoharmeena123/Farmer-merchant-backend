import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

/**
 * Encrypts sensitive farmer data (Aadhaar / bank account) using AES-256-GCM.
 * Format: base64(iv).base64(tag).base64(ciphertext)
 */
@Injectable()
export class CryptoService {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    const secret = config.get<string>('ENCRYPTION_KEY') || 'farmer-merchant-development-key';
    this.key = crypto.createHash('sha256').update(secret).digest();
  }

  encrypt(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
  }

  decrypt(payload: string): string {
    try {
      const [ivB64, tagB64, dataB64] = payload.split('.');
      const iv = Buffer.from(ivB64, 'base64');
      const tag = Buffer.from(tagB64, 'base64');
      const data = Buffer.from(dataB64, 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }

  maskAadhaar(value?: string | null): string | null {
    if (!value) return null;
    const digits = value.replace(/\D/g, '');
    if (digits.length < 4) return 'XXXX XXXX XXXX';
    return `XXXX XXXX ${digits.slice(-4)}`;
  }

  maskAccount(value?: string | null): string | null {
    if (!value) return null;
    const clean = value.trim();
    if (clean.length <= 4) return 'XXXX';
    return `${'X'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
  }

  /** Expose only masked values; helper to store encrypted + masked pair. */
  protectAadhaar(value?: string | null): { aadhaarEncrypted: string | null; aadhaarMasked: string | null } {
    if (!value) return { aadhaarEncrypted: null, aadhaarMasked: null };
    return { aadhaarEncrypted: this.encrypt(value), aadhaarMasked: this.maskAadhaar(value) };
  }

  protectAccount(value?: string | null): { bankAccountEncrypted: string | null; bankAccountMasked: string | null } {
    if (!value) return { bankAccountEncrypted: null, bankAccountMasked: null };
    return { bankAccountEncrypted: this.encrypt(value), bankAccountMasked: this.maskAccount(value) };
  }
}
