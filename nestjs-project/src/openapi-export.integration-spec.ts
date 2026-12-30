import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportSpec } from './openapi-export';

describe('exportSpec (integration)', () => {
  let outputPath: string;
  let document: Record<string, unknown>;

  beforeAll(async () => {
    outputPath = join(tmpdir(), `openapi-test-${Date.now()}.json`);
    await exportSpec(outputPath);
    document = JSON.parse(readFileSync(outputPath, 'utf-8')) as Record<
      string,
      unknown
    >;
  }, 30_000);

  it('exports a valid OpenAPI 3.x document', () => {
    expect(document.openapi).toMatch(/^3\./);
  });

  it('sets info.title to "StreamTube API"', () => {
    const info = document.info as Record<string, unknown>;
    expect(info.title).toBe('StreamTube API');
  });

  it('sets info.version to "1.0"', () => {
    const info = document.info as Record<string, unknown>;
    expect(info.version).toBe('1.0');
  });

  it('includes access-token Bearer security scheme', () => {
    const components = document.components as Record<string, unknown>;
    const schemes = components.securitySchemes as Record<
      string,
      Record<string, unknown>
    >;
    expect(schemes['access-token']).toMatchObject({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });
  });

  it('includes non-empty components.schemas from DTO inference', () => {
    const components = document.components as Record<string, unknown>;
    const schemas = components.schemas as Record<string, unknown>;
    expect(Object.keys(schemas).length).toBeGreaterThan(0);
  });

  it('includes ApiErrorEnvelope schema with expected properties', () => {
    const components = document.components as Record<string, unknown>;
    const schemas = components.schemas as Record<
      string,
      Record<string, unknown>
    >;
    expect(schemas['ApiErrorEnvelope']).toBeDefined();
    const props = schemas['ApiErrorEnvelope'].properties as Record<
      string,
      unknown
    >;
    expect(props).toHaveProperty('statusCode');
    expect(props).toHaveProperty('error');
    expect(props).toHaveProperty('message');
    expect(props).toHaveProperty('code');
  });

  it('has at least one path with a 401 response referencing ApiErrorEnvelope', () => {
    const paths = document.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const apiErrorRef = '#/components/schemas/ApiErrorEnvelope';

    const hasRef = Object.values(paths).some((methods) =>
      Object.values(methods).some((operation) => {
        const responses = operation.responses as Record<
          string,
          Record<string, unknown>
        >;
        const r401 = responses?.['401'];
        if (!r401) return false;
        const content = r401.content as Record<string, Record<string, unknown>>;
        const jsonContent = content?.['application/json'];
        const schema = jsonContent?.schema as Record<string, unknown>;
        return schema?.['$ref'] === apiErrorRef;
      }),
    );

    expect(hasRef).toBe(true);
  });

  it('protected auth endpoints include access-token security requirement', () => {
    const paths = document.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const protectedPaths = [
      { path: '/auth/logout', method: 'post' },
      { path: '/auth/me', method: 'get' },
    ];

    for (const { path, method } of protectedPaths) {
      const operation = paths[path]?.[method];
      expect(operation).toBeDefined();
      const security = operation?.security as Array<Record<string, unknown>>;
      expect(security).toBeDefined();
      expect(security.some((req) => 'access-token' in req)).toBe(true);
    }
  });

  it('all auth endpoints have a non-empty summary', () => {
    const paths = document.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const authPaths = Object.entries(paths).filter(([p]) =>
      p.startsWith('/auth/'),
    );

    expect(authPaths.length).toBeGreaterThan(0);

    for (const [, methods] of authPaths) {
      for (const operation of Object.values(methods)) {
        expect(typeof operation.summary).toBe('string');
        expect((operation.summary as string).length).toBeGreaterThan(0);
      }
    }
  });

  describe('/videos operations', () => {
    type Operation = Record<string, unknown>;
    const apiErrorRef = '#/components/schemas/ApiErrorEnvelope';
    const videoOperations = [
      { path: '/videos', method: 'post', authenticated: true },
      { path: '/videos/{code}/upload', method: 'get', authenticated: true },
      {
        path: '/videos/{code}/upload/complete',
        method: 'post',
        authenticated: true,
      },
      { path: '/videos/{code}', method: 'get', authenticated: false },
      { path: '/videos/{code}/stream', method: 'get', authenticated: false },
      { path: '/videos/{code}/download', method: 'get', authenticated: true },
    ];

    function operationOf(path: string, method: string): Operation {
      const paths = document.paths as Record<string, Record<string, Operation>>;
      const operation = paths[path]?.[method];
      expect(operation).toBeDefined();
      return operation;
    }

    it('exposes exactly the six /videos operations', () => {
      const paths = document.paths as Record<string, Record<string, Operation>>;
      const exported = Object.entries(paths)
        .filter(([path]) => path === '/videos' || path.startsWith('/videos/'))
        .flatMap(([path, methods]) =>
          Object.keys(methods).map((method) => `${method} ${path}`),
        )
        .sort();

      expect(exported).toEqual(
        videoOperations.map(({ path, method }) => `${method} ${path}`).sort(),
      );
    });

    it.each(videoOperations)(
      '$method $path has a non-empty summary',
      ({ path, method }) => {
        const { summary } = operationOf(path, method);
        expect(typeof summary).toBe('string');
        expect((summary as string).length).toBeGreaterThan(0);
      },
    );

    it.each(videoOperations.filter((op) => op.authenticated))(
      '$method $path requires access-token',
      ({ path, method }) => {
        const security = operationOf(path, method).security as
          | Array<Record<string, unknown>>
          | undefined;
        expect(security?.some((req) => 'access-token' in req)).toBe(true);
      },
    );

    it.each(videoOperations.filter((op) => !op.authenticated))(
      '$method $path is public (no security requirement)',
      ({ path, method }) => {
        const security = operationOf(path, method).security as
          | Array<Record<string, unknown>>
          | undefined;
        expect(security ?? []).toEqual([]);
      },
    );

    it.each(videoOperations)(
      '$method $path error responses reference ApiErrorEnvelope',
      ({ path, method }) => {
        const responses = operationOf(path, method).responses as Record<
          string,
          { content?: Record<string, { schema?: Record<string, unknown> }> }
        >;
        const errorStatuses = Object.keys(responses).filter(
          (status) => Number(status) >= 400,
        );

        expect(errorStatuses.length).toBeGreaterThan(0);
        for (const status of errorStatuses) {
          expect(
            responses[status].content?.['application/json']?.schema?.['$ref'],
          ).toBe(apiErrorRef);
        }
      },
    );
  });
});

// The Swagger CLI plugin only runs in `nest build` (ts-jest does not apply it),
// so DTO schemas are asserted on the versioned file that `npm run
// openapi:export` writes from the compiled build.
describe('versioned openapi.json', () => {
  const versioned = JSON.parse(
    readFileSync(join(__dirname, '..', 'openapi.json'), 'utf-8'),
  ) as { components: { schemas: Record<string, { properties?: object }> } };

  it.each([
    'RegisterDto',
    'LoginDto',
    'CreateVideoDto',
    'CreateVideoResponseDto',
    'UploadStateResponseDto',
    'CompleteUploadDto',
    'CompleteUploadResponseDto',
    'VideoResponseDto',
  ])(
    'documents the properties of %s (generated with the Swagger plugin)',
    (name) => {
      const schema = versioned.components.schemas[name];
      expect(schema).toBeDefined();
      expect(Object.keys(schema.properties ?? {}).length).toBeGreaterThan(0);
    },
  );
});
