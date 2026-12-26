/** S3 client signing against `S3_ENDPOINT` — server-to-server operations and worker reads. */
export const S3_INTERNAL_CLIENT = Symbol('S3_INTERNAL_CLIENT');

/** S3 client signing against `S3_PUBLIC_ENDPOINT` — URLs handed to the browser. */
export const S3_PUBLIC_CLIENT = Symbol('S3_PUBLIC_CLIENT');
