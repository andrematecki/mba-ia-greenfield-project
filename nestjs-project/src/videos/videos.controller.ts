import { Body, Controller, Get, Param, Post } from '@nestjs/common';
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
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { UploadStateResponseDto } from './dto/upload-state-response.dto';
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
}
