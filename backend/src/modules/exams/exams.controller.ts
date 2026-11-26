import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '../../common/auth/permissions.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import {
  AddCandidatesDto,
  CreateExamDto,
  CreateExamGroupDto,
  QueryCandidateSearchDto,
  QueryExamsDto,
  SetExamGroupMarksDto,
  SetExamMarksDto,
  SetExamPartsDto,
  UpdateExamDto,
  UpdateExamGroupDto,
} from './dto/exam.dto.js';
import { ExamsService } from './exams.service.js';

@ApiTags('Exams')
@Controller({ path: 'exams', version: '1' })
export class ExamsController {
  constructor(private readonly exams: ExamsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.EXAMS_READ)
  list(@Query() q: QueryExamsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.exams.list(q, user);
  }

  // Declared before :id routes.
  @Get('member/:memberId')
  @RequirePermissions(PERMISSIONS.EXAMS_READ, PERMISSIONS.MEMBERS_READ)
  memberExams(
    @Param('memberId', ParseIntPipe) memberId: number,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.memberExams(memberId, user.departmentIds);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  create(@Body() dto: CreateExamDto, @CurrentUser() user: AuthenticatedUser) {
    return this.exams.create(dto, user);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.EXAMS_READ)
  findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.exams.findOne(id, user);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateExamDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.update(id, dto, user);
  }

  @Delete(':id')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.exams.remove(id, user);
  }

  @Put(':id/parts')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  setParts(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetExamPartsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.setParts(id, dto, user);
  }

  @Get(':id/sheet')
  @RequirePermissions(PERMISSIONS.EXAMS_READ)
  sheet(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.exams.sheet(id, user);
  }

  @Get(':id/candidate-search')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  candidateSearch(
    @Param('id', ParseIntPipe) id: number,
    @Query() q: QueryCandidateSearchDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.candidateSearch(id, q.search, user);
  }

  @Post(':id/candidates')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  addCandidates(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AddCandidatesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.addCandidates(id, dto, user);
  }

  @Delete(':id/candidates/:memberId')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  removeCandidate(
    @Param('id', ParseIntPipe) id: number,
    @Param('memberId', ParseIntPipe) memberId: number,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.removeCandidate(id, memberId, user);
  }

  @Put(':id/marks')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  setMarks(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetExamMarksDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.setMarks(id, dto, user);
  }

  // ── Groups: made first, then given marks; candidates move in and out freely ──

  @Post(':id/groups')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  createGroup(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateExamGroupDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.createGroup(id, dto, user);
  }

  @Patch(':id/groups/:groupId')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  updateGroup(
    @Param('id', ParseIntPipe) id: number,
    @Param('groupId', ParseIntPipe) groupId: number,
    @Body() dto: UpdateExamGroupDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.updateGroup(id, groupId, dto, user);
  }

  @Delete(':id/groups/:groupId')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  removeGroup(
    @Param('id', ParseIntPipe) id: number,
    @Param('groupId', ParseIntPipe) groupId: number,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.removeGroup(id, groupId, user);
  }

  @Put(':id/groups/:groupId/marks')
  @RequirePermissions(PERMISSIONS.EXAMS_MANAGE)
  setGroupMarks(
    @Param('id', ParseIntPipe) id: number,
    @Param('groupId', ParseIntPipe) groupId: number,
    @Body() dto: SetExamGroupMarksDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.exams.setGroupMarks(id, groupId, dto, user);
  }
}
