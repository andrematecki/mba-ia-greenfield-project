import { registerAs } from '@nestjs/config';

export default registerAs('upload', () => ({
  maxBytes: parseInt(process.env.UPLOAD_MAX_BYTES ?? '10737418240', 10),
  partSizeBytes: parseInt(process.env.UPLOAD_PART_SIZE_BYTES as string, 10),
  urlTtlSeconds: parseInt(process.env.UPLOAD_URL_TTL_SECONDS as string, 10),
}));
