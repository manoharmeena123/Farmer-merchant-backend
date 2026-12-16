import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ProductsService } from './products.service';
import {
  CreateCategoryDto, CreateProductDto, ProductQueryDto, UpdateCategoryDto, UpdateProductDto,
} from './dto/product.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller()
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get('products')
  @RequirePermissions('products.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: ProductQueryDto) {
    return this.productsService.findAll(user, query);
  }

  @Get('products/:id')
  @RequirePermissions('products.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.productsService.findOne(user, id);
  }

  @Post('products')
  @RequirePermissions('products.write')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateProductDto) {
    return this.productsService.create(user, dto);
  }

  @Patch('products/:id')
  @RequirePermissions('products.write')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateProductDto) {
    return this.productsService.update(user, id, dto);
  }

  @Delete('products/:id')
  @RequirePermissions('products.write')
  deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.productsService.deactivate(user, id);
  }

  @Get('product-categories')
  @RequirePermissions('products.read')
  listCategories(@CurrentUser() user: AuthUser) {
    return this.productsService.listCategories(user);
  }

  @Post('product-categories')
  @RequirePermissions('products.write')
  createCategory(@CurrentUser() user: AuthUser, @Body() dto: CreateCategoryDto) {
    return this.productsService.createCategory(user, dto);
  }

  @Patch('product-categories/:id')
  @RequirePermissions('products.write')
  updateCategory(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateCategoryDto) {
    return this.productsService.updateCategory(user, id, dto);
  }

  @Delete('product-categories/:id')
  @RequirePermissions('products.write')
  deleteCategory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.productsService.deleteCategory(user, id);
  }
}
