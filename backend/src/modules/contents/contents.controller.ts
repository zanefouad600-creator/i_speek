import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { PERMISSIONS } from '../../common/authorization/permission-keys.js';
import { Authenticated } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import {
  ListContentsQueryDto,
  ListPagesQueryDto,
  UploadContentDto,
  UploadContentResponseDto,
} from './dto/upload-content.dto.js';
import { UploadContentUseCase } from './use-cases/upload-content.use-case.js';
import { ReadContentUseCase } from './use-cases/read-content.use-case.js';
import { RetryContentUseCase } from './use-cases/retry-content.use-case.js';
import { CancelContentUseCase } from './use-cases/cancel-content.use-case.js';

function correlationId(req: Request): string {
  const header = req.headers['x-request-id'];
  return typeof header === 'string' && header.length > 0
    ? header
    : randomUUID();
}

@ApiTags('contents')
@ApiBearerAuth()
@Authenticated()
@Controller('contents')
export class ContentsController {
  constructor(
    private readonly uploadContent: UploadContentUseCase,
    private readonly readContent: ReadContentUseCase,
    private readonly retryContent: RetryContentUseCase,
    private readonly cancelContent: CancelContentUseCase,
  ) {}

  @RequirePermissions(PERMISSIONS.CONTENTS_UPLOAD)
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Upload a document for processing (admin)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'title'],
      properties: {
        title: { type: 'string', maxLength: 255 },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiAcceptedResponse({ type: UploadContentResponseDto })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: {
        fileSize: Number(
          process.env.CONTENT_MAX_UPLOAD_BYTES ?? 50 * 1024 * 1024,
        ),
        files: 1,
      },
    }),
  )
  async upload(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UploadContentDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: Request,
  ): Promise<UploadContentResponseDto> {
    const result = await this.uploadContent.execute({
      userId: user.id,
      title: dto.title,
      file,
      correlationId: correlationId(req),
    });
    return { id: result.id, version: result.version, status: result.status };
  }

  @Get()
  @ApiOperation({
    summary:
      'List the reader content catalogue (published; own/admin see more)',
  })
  async listContents(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListContentsQueryDto,
  ) {
    return this.readContent.listContents(
      user,
      query.page ?? 1,
      query.size ?? 20,
    );
  }

  @Get(':contentId')
  @ApiOperation({ summary: 'Get content metadata and processing progress' })
  async getContent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', ParseUUIDPipe) contentId: string,
  ) {
    return this.readContent.getContent(contentId, user);
  }

  @Get(':contentId/pages')
  @ApiOperation({ summary: 'List content pages (no alignment payloads)' })
  async listPages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', ParseUUIDPipe) contentId: string,
    @Query() query: ListPagesQueryDto,
  ) {
    return this.readContent.listPages(
      contentId,
      user,
      query.page ?? 1,
      query.size ?? 20,
    );
  }

  @Get(':contentId/pages/:pageNumber')
  @ApiOperation({
    summary:
      'Get one page with signed audio URL and word alignment when complete',
  })
  async getPage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', ParseUUIDPipe) contentId: string,
    @Param('pageNumber', ParseIntPipe) pageNumber: number,
  ) {
    return this.readContent.getPage(contentId, user, pageNumber);
  }

  @RequirePermissions(PERMISSIONS.CONTENTS_MANAGE)
  @Post(':contentId/retry')
  @ApiOperation({ summary: 'Retry failed processing stages (admin)' })
  async retry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', ParseUUIDPipe) contentId: string,
    @Req() req: Request,
  ) {
    return this.retryContent.execute({
      contentId,
      actorId: user.id,
      correlationId: correlationId(req),
    });
  }

  @RequirePermissions(PERMISSIONS.CONTENTS_MANAGE)
  @Post(':contentId/cancel')
  @ApiOperation({ summary: 'Cancel in-flight processing (admin)' })
  async cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', ParseUUIDPipe) contentId: string,
  ) {
    return this.cancelContent.execute({ contentId, actorId: user.id });
  }
}
