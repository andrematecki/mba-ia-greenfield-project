import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  endpoint: process.env.S3_ENDPOINT as string,
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT as string,
  region: process.env.S3_REGION as string,
  accessKeyId: process.env.S3_ACCESS_KEY_ID as string,
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY as string,
  bucket: process.env.S3_BUCKET as string,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
  videoUrlTtlSeconds: parseInt(process.env.VIDEO_URL_TTL_SECONDS ?? '300', 10),
}));
