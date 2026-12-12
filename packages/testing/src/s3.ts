import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { CONTAINER_QUOTA } from './quota.ts';

/** Même image que la pile de dev (infra/compose/dev.yml). */
export const SEAWEEDFS_IMAGE = 'chrislusf/seaweedfs:4.56';

export interface TestS3 {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  stop(): Promise<void>;
}

const ACCESS_KEY = 'newgate-test';
const SECRET_KEY = 'dev-test-s3-secret-key';

/** SeaweedFS avec son API S3 et une identité de test (les requêtes sont signées, comme en production). */
export async function startS3(): Promise<TestS3> {
  const identities = {
    identities: [
      {
        name: ACCESS_KEY,
        credentials: [{ accessKey: ACCESS_KEY, secretKey: SECRET_KEY }],
        actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'],
      },
    ],
  };
  const container: StartedTestContainer = await new GenericContainer(SEAWEEDFS_IMAGE)
    .withResourcesQuota(CONTAINER_QUOTA)
    .withCommand([
      'server',
      '-dir=/data',
      '-ip.bind=0.0.0.0',
      '-volume.max=0',
      '-s3',
      '-s3.port=8333',
      '-s3.config=/etc/seaweedfs/s3.json',
    ])
    .withCopyContentToContainer([
      { content: JSON.stringify(identities), target: '/etc/seaweedfs/s3.json' },
    ])
    .withExposedPorts(8333)
    .withWaitStrategy(Wait.forHttp('/healthz', 8333).forStatusCode(200))
    .start();
  return {
    endpoint: `http://${container.getHost()}:${String(container.getMappedPort(8333))}`,
    region: 'us-east-1',
    accessKeyId: ACCESS_KEY,
    secretAccessKey: SECRET_KEY,
    stop: async () => {
      await container.stop();
    },
  };
}
