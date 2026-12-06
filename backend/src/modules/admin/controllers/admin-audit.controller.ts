import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '../../../common/authorization/permission-keys.js';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator.js';
import { AuditService } from '../../audit/audit.service.js';
import { ListAuditQueryDto } from '../dto/admin.dto.js';

@ApiTags('admin/audit')
@ApiBearerAuth()
@RequirePermissions(PERMISSIONS.AUDIT_READ)
@Controller('admin/audit')
export class AdminAuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(@Query() query: ListAuditQueryDto) {
    return this.audit.list({
      ...query,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }
}
