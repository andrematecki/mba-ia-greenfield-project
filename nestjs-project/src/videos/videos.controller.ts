import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Redirect,
  type HttpRedirectResponse,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { UploadStateResponseDto } from './dto/upload-state-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { VideosService } from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Pre-register a video and start its upload',
    description:
      'Creates the video as a draft in the authenticated user channel, starts a multipart upload in the object storage and returns one pre-signed PUT URL per part. The API never receives the video bytes.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created; upload the parts to the returned URLs',
    type: CreateVideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'UNSUPPORTED_VIDEO_FORMAT (not MP4/WebM or extension and content type mismatch) or UPLOAD_TOO_LARGE (size above UPLOAD_MAX_BYTES)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    return this.videosService.createDraft(user.sub, dto);
  }

  @Get(':code/upload')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get the upload state to resume an interrupted upload',
    description:
      'Owner only. For a draft, lists the parts already received by the object storage and returns new pre-signed PUT URLs only for the missing parts. For any other status, `upload` is null.',
  })
  @ApiParam({
    name: 'code',
    description: 'Public 11-char video code ([A-Za-z0-9_-]{11})',
  })
  @ApiResponse({
    status: 200,
    description: 'Current upload state',
    type: UploadStateResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'VIDEO_ACCESS_DENIED (video belongs to another channel)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND (unknown code or invalid code format)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getUploadState(
    @CurrentUser() user: JwtPayload,
    @Param('code') code: string,
  ): Promise<UploadStateResponseDto> {
    return this.videosService.getUploadState(code, user.sub);
  }

  @Post(':code/upload/complete')
  @HttpCode(202)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete the upload and queue the video for processing',
    description:
      'Owner only. Completes the multipart upload from the parts collected by the client, checks the real size against `size_bytes` and moves the video to `processing`, queueing it for processing. Idempotent while the video is `processing`; also reconciles a completion interrupted after the storage assembled the file.',
  })
  @ApiParam({
    name: 'code',
    description: 'Public 11-char video code ([A-Za-z0-9_-]{11})',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed; the video is queued for processing',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'VIDEO_ACCESS_DENIED (video belongs to another channel)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND (unknown code or invalid code format)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'UPLOAD_ALREADY_COMPLETED (the video is already `ready` or `failed`)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'UPLOAD_INCOMPLETE (the storage rejected the list of parts) or UPLOAD_SIZE_MISMATCH (the assembled file size differs from `size_bytes`; the file is removed and the video marked `failed`)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('code') code: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videosService.completeUpload(code, user.sub, dto);
  }

  @Get(':code/stream')
  @Public()
  @Redirect()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Stream a processed video',
    description:
      'Anonymous access, `ready` videos only. Redirects to a short-lived pre-signed GET URL of the original file; the object storage serves `Range` requests (206) on it, so the API never relays the bytes.',
  })
  @ApiParam({
    name: 'code',
    description: 'Public 11-char video code ([A-Za-z0-9_-]{11})',
  })
  @ApiResponse({
    status: 302,
    description:
      'Redirect to the pre-signed URL of the video file (`Location`), with `Cache-Control: no-store`',
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND (unknown code, invalid code format or video not `ready`)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async stream(@Param('code') code: string): Promise<HttpRedirectResponse> {
    const url = await this.videosService.getStreamUrl(code);
    return { url, statusCode: HttpStatus.FOUND };
  }

  @Get(':code/download')
  @Redirect()
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Download the original video file',
    description:
      'Owner only, any status but `draft`. Redirects to a short-lived pre-signed GET URL that the object storage serves with `Content-Disposition: attachment; filename="{original_filename}"`.',
  })
  @ApiParam({
    name: 'code',
    description: 'Public 11-char video code ([A-Za-z0-9_-]{11})',
  })
  @ApiResponse({
    status: 302,
    description:
      'Redirect to the pre-signed download URL (`Location`), with `Cache-Control: no-store`',
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'VIDEO_ACCESS_DENIED (video belongs to another channel)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND (unknown code or invalid code format)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'UPLOAD_NOT_COMPLETED (the video is still a `draft`; the original file does not exist yet)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async download(
    @CurrentUser() user: JwtPayload,
    @Param('code') code: string,
  ): Promise<HttpRedirectResponse> {
    const url = await this.videosService.getDownloadUrl(code, user.sub);
    return { url, statusCode: HttpStatus.FOUND };
  }

  @Get(':code')
  @Public()
  @ApiOperation({
    summary: 'Get the public representation of a processed video',
    description:
      'Anonymous access. Only videos with `processing_status = ready` are visible; any other status, an unknown code or an invalid code format all return VIDEO_NOT_FOUND. `thumbnail_url` is a short-lived pre-signed URL.',
  })
  @ApiParam({
    name: 'code',
    description: 'Public 11-char video code ([A-Za-z0-9_-]{11})',
  })
  @ApiResponse({
    status: 200,
    description: 'The processed video',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND (unknown code, invalid code format or video not `ready`)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async findOne(@Param('code') code: string): Promise<VideoResponseDto> {
    return this.videosService.getPublicVideo(code);
  }
}
