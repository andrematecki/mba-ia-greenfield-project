import {
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  ListMultipartUploadsCommand,
  S3Client,
  paginateListObjectsV2,
} from '@aws-sdk/client-s3';

/**
 * Test-only S3 client pointing at the test bucket configured by `.env.test`.
 * Signs against the internal endpoint: it runs inside the container.
 */
export function createTestS3Client(): S3Client {
  return new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID as string,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY as string,
    },
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

function testBucket(): string {
  const bucket = process.env.S3_BUCKET;
  if (!bucket || !bucket.endsWith('-test')) {
    throw new Error(
      `Refusing to clean bucket "${bucket}": tests must use the test bucket from .env.test`,
    );
  }
  return bucket;
}

/**
 * Removes every object under `prefix` from the test bucket, one `DeleteObject`
 * at a time (the batched `DeleteObjects` is affected by the checksum setting),
 * and aborts pending multipart uploads under the same prefix.
 */
export async function clearTestBucket(prefix = ''): Promise<void> {
  const bucket = testBucket();
  const client = createTestS3Client();
  try {
    const pages = paginateListObjectsV2(
      { client },
      { Bucket: bucket, Prefix: prefix },
    );
    for await (const page of pages) {
      for (const object of page.Contents ?? []) {
        await client.send(
          new DeleteObjectCommand({ Bucket: bucket, Key: object.Key }),
        );
      }
    }

    // MinIO only honours Prefix on ListMultipartUploads when it equals a full
    // object key (a "videos/" prefix lists nothing), so list every pending
    // upload of the test bucket and filter by prefix here.
    let keyMarker: string | undefined;
    let uploadIdMarker: string | undefined;
    do {
      const uploads = await client.send(
        new ListMultipartUploadsCommand({
          Bucket: bucket,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker,
        }),
      );
      for (const upload of uploads.Uploads ?? []) {
        if (!upload.Key?.startsWith(prefix)) continue;
        await client.send(
          new AbortMultipartUploadCommand({
            Bucket: bucket,
            Key: upload.Key,
            UploadId: upload.UploadId,
          }),
        );
      }
      keyMarker = uploads.IsTruncated ? uploads.NextKeyMarker : undefined;
      uploadIdMarker = uploads.IsTruncated
        ? uploads.NextUploadIdMarker
        : undefined;
    } while (keyMarker);
  } finally {
    client.destroy();
  }
}
