import { describe, expect, it } from 'vitest';
import {
  ACCEPTED_UPLOAD_TYPES,
  publicUploadErrorMessage,
  publicUploadUrl,
  UPLOAD_TOKEN_HEADER,
} from './media-upload';

const envelope = (code: string, message = 'English backend text') =>
  JSON.stringify({ code, message, details: null, request_id: null });

describe('public upload contract', () => {
  it('sends the name only in the query and the token in the header', () => {
    expect(publicUploadUrl('clip 1.png')).toBe('/api/v1/public/media?name=clip%201.png');
    expect(publicUploadUrl('a&token=x.mp4')).not.toContain('token=');
    expect(UPLOAD_TOKEN_HEADER).toBe('X-Upload-Token');
  });

  it('accepts exactly the five kinds the backend identifies', () => {
    expect([...ACCEPTED_UPLOAD_TYPES].sort()).toEqual(
      ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'].sort(),
    );
  });

  it('shows the Russian text of every upload error code, never the backend message', () => {
    const codes: Record<string, number> = {
      invalid_upload_token: 403,
      file_too_large: 413,
      empty_file: 400,
      unsupported_media_type: 400,
      media_type_mismatch: 400,
      upload_interrupted: 400,
      quota_exceeded: 409,
      too_many_files: 409,
      rate_limited: 429,
    };
    for (const [code, status] of Object.entries(codes)) {
      const text = publicUploadErrorMessage(status, envelope(code));
      expect(text, code).toMatch(/[А-Яа-я]/);
      expect(text, code).not.toContain('English backend text');
    }
    expect(publicUploadErrorMessage(403, envelope('invalid_upload_token'))).toContain('Ссылка');
  });

  it('falls back to a Russian text for an unknown code or a body without an envelope', () => {
    expect(publicUploadErrorMessage(400, envelope('brand_new'))).toMatch(/[А-Яа-я]/);
    expect(publicUploadErrorMessage(403, '')).toContain('Ссылка');
    expect(publicUploadErrorMessage(429, '<html>')).toContain('Слишком много');
    expect(publicUploadErrorMessage(502, '')).toContain('502');
  });
});
