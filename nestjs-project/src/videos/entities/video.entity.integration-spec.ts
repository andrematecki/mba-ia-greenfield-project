import { randomUUID } from 'crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { generateVideoCode } from '../video-code.util';
import { Video, VideoProcessingStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;
  async function createChannel(): Promise<Channel> {
    const n = ++counter;
    const user = await userRepository.save(
      userRepository.create({
        email: `video_entity_${n}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `chan${n}`,
        nickname: `video_chan_${n}`,
        user_id: user.id,
      }),
    );
  }

  function buildVideo(channelId: string, overrides: Partial<Video> = {}) {
    const id = randomUUID();
    return videoRepository.create({
      id,
      code: generateVideoCode(),
      channel_id: channelId,
      title: 'my-video',
      original_filename: 'my-video.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      storage_key: `videos/${id}/original.mp4`,
      upload_id: 'upload-1',
      ...overrides,
    });
  }

  it('keeps the application-assigned id and defaults processing_status to draft', async () => {
    const channel = await createChannel();
    const video = buildVideo(channel.id);
    const assignedId = video.id;

    await videoRepository.save(video);

    const persisted = await videoRepository.findOneByOrFail({
      id: assignedId,
    });
    expect(persisted.processing_status).toBe(VideoProcessingStatus.DRAFT);
    expect(persisted.storage_key).toBe(`videos/${assignedId}/original.mp4`);
    expect(persisted.failure_reason).toBeNull();
    expect(persisted.thumbnail_key).toBeNull();
  });

  it('rejects two videos with the same code', async () => {
    const channel = await createChannel();
    const code = generateVideoCode();
    await videoRepository.save(buildVideo(channel.id, { code }));

    await expect(
      videoRepository.save(buildVideo(channel.id, { code })),
    ).rejects.toThrow(QueryFailedError);
  });

  it('rejects a processing_status outside the enum', async () => {
    const channel = await createChannel();
    const video = buildVideo(channel.id, {
      processing_status: 'published' as VideoProcessingStatus,
    });

    await expect(videoRepository.save(video)).rejects.toThrow(QueryFailedError);
  });

  it('reads size_bytes above 2^31 back as a number', async () => {
    const channel = await createChannel();
    const video = buildVideo(channel.id, { size_bytes: 10737418240 });
    await videoRepository.save(video);

    const persisted = await videoRepository.findOneByOrFail({ id: video.id });
    expect(persisted.size_bytes).toBe(10737418240);
    expect(typeof persisted.size_bytes).toBe('number');
  });

  it('rejects a channel_id that does not exist', async () => {
    const video = buildVideo(randomUUID());

    await expect(videoRepository.save(video)).rejects.toThrow(QueryFailedError);
  });
});
