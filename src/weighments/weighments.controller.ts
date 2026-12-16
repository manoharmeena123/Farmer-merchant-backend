import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { WeighmentsService } from './weighments.service';
import { CreateWeighmentDto, UpdateWeighmentDto, WeighmentQueryDto } from './dto/weighment.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('weighments')
export class WeighmentsController {
  constructor(private readonly weighmentsService: WeighmentsService) {}

  @Get()
  @RequirePermissions('weighments.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: WeighmentQueryDto) {
    return this.weighmentsService.findAll(user, query);
  }

  @Get(':id')
  @RequirePermissions('weighments.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.weighmentsService.findOne(user, id);
  }

  @Post()
  @RequirePermissions('weighments.write')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateWeighmentDto) {
    return this.weighmentsService.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('weighments.write')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateWeighmentDto) {
    return this.weighmentsService.update(user, id, dto);
  }
}
