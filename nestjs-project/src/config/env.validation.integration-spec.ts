import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  S3_ENDPOINT: 'http://minio:9000',
  S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
  S3_REGION: 'us-east-1',
  S3_ACCESS_KEY_ID: 'access-key',
  S3_SECRET_ACCESS_KEY: 'secret-key',
  S3_BUCKET: 'bucket',
  UPLOAD_PART_SIZE_BYTES: '67108864',
  UPLOAD_URL_TTL_SECONDS: '3600',
  QUEUE_PREFIX: 'prefix',
};

const validateWithout = (key: keyof typeof requiredEnv) => {
  const env: Record<string, string> = { ...requiredEnv };
  delete env[key];
  return envValidationSchema.validate(env, {
    allowUnknown: true,
    abortEarly: false,
  });
};

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — storage (S3)', () => {
  it('should reject startup when S3_BUCKET is missing, citing S3_BUCKET', () => {
    const { error } = validateWithout('S3_BUCKET');
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_BUCKET');
  });

  it.each([
    'S3_ENDPOINT',
    'S3_PUBLIC_ENDPOINT',
    'S3_REGION',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
  ] as const)('should reject startup when %s is missing', (key) => {
    const { error } = validateWithout(key);
    expect(error).toBeDefined();
    expect(error!.message).toContain(key);
  });

  it.each(['S3_ENDPOINT', 'S3_PUBLIC_ENDPOINT'])(
    'should reject %s when it is not a URI',
    (key) => {
      const { error } = validate({ [key]: 'not a uri' });
      expect(error).toBeDefined();
      expect(error!.message).toContain(key);
    },
  );

  it('should reject S3_FORCE_PATH_STYLE outside true/false', () => {
    const { error } = validate({ S3_FORCE_PATH_STYLE: 'yes' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_FORCE_PATH_STYLE');
  });

  it('should default VIDEO_URL_TTL_SECONDS to 300', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.VIDEO_URL_TTL_SECONDS).toBe(300);
  });
});

describe('envValidationSchema — upload', () => {
  it('should reject UPLOAD_PART_SIZE_BYTES below the 5 MiB S3 multipart minimum', () => {
    const { error } = validate({ UPLOAD_PART_SIZE_BYTES: '1048576' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('UPLOAD_PART_SIZE_BYTES');
  });

  it('should accept UPLOAD_PART_SIZE_BYTES exactly at 5 MiB', () => {
    const { error } = validate({ UPLOAD_PART_SIZE_BYTES: '5242880' });
    expect(error).toBeUndefined();
  });

  it('should reject startup when UPLOAD_PART_SIZE_BYTES is missing', () => {
    const { error } = validateWithout('UPLOAD_PART_SIZE_BYTES');
    expect(error).toBeDefined();
    expect(error!.message).toContain('UPLOAD_PART_SIZE_BYTES');
  });

  it('should reject a non-positive UPLOAD_URL_TTL_SECONDS', () => {
    const { error } = validate({ UPLOAD_URL_TTL_SECONDS: '0' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('UPLOAD_URL_TTL_SECONDS');
  });

  it('should default UPLOAD_MAX_BYTES to 10 GiB when it is not set', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.UPLOAD_MAX_BYTES).toBe(10737418240);
  });
});

describe('envValidationSchema — queue', () => {
  it('should default QUEUE_HOST to valkey and QUEUE_PORT to 6379', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.QUEUE_HOST).toBe('valkey');
    expect(value.QUEUE_PORT).toBe(6379);
  });

  it('should reject an empty QUEUE_PREFIX', () => {
    const { error } = validate({ QUEUE_PREFIX: '' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('QUEUE_PREFIX');
  });
});
