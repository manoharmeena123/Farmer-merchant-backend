import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { BusinessesService } from './businesses.service';
import { BusinessQueryDto, CreateBusinessDto, UpdateBusinessDto } from './dto/business.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('businesses')
export class BusinessesController {
  constructor(private readonly businessesService: BusinessesService) {}

  @Get()
  @RequirePermissions('businesses.manage')
  list(@Query() query: BusinessQueryDto) {
    return this.businessesService.list(query);
  }

  @Get('options')
  @RequirePermissions('businesses.manage')
  options() {
    return this.businessesService.options();
  }

  @Get(':id')
  @RequirePermissions('businesses.manage')
  findOne(@Param('id') id: string) {
    return this.businessesService.findOne(id);
  }

  @Post()
  @RequirePermissions('businesses.manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateBusinessDto) {
    return this.businessesService.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('businesses.manage')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateBusinessDto) {
    return this.businessesService.update(user, id, dto);
  }
}
