import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Trim, TrimToNull } from '../../../common/transforms/string.transforms.js';

const DATE_MESSAGE = 'heldOn must be a date in YYYY-MM-DD format';

export class QueryExamsDto {
  @ApiPropertyOptional({ description: 'Part of the name' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ description: 'Only exams of this class' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  classTypeId?: number;
}

export class ExamPartDto {
  @ApiPropertyOptional({ description: 'Existing part id; omit for a new part' })
  @IsOptional()
  @IsInt()
  @Min(1)
  id?: number;

  @ApiProperty({ example: 'ዜማ', maxLength: 100 })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiProperty({ example: 60, description: 'Weight in %; marks are given out of it' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.5)
  @Max(100)
  weight: number;
}

export class CreateExamDto {
  @ApiProperty({ description: 'The class that holds the exam (e.g. the Mezmur class)' })
  @IsInt()
  @Min(1)
  classTypeId: number;

  @ApiPropertyOptional({
    nullable: true,
    description: 'One level of the class (e.g. Ezel); null for the whole class',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  classGradeId?: number | null;

  @ApiProperty({ example: 'የቅዱስ ዮሐንስ ወረብ መመዘኛ', maxLength: 150 })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  nameAm: string;

  @ApiPropertyOptional({ example: 'St. John Wereb Assessment', maxLength: 150 })
  @TrimToNull()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  nameEn?: string | null;

  @ApiPropertyOptional({ maxLength: 1000 })
  @TrimToNull()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({ example: '2026-11-15', format: 'date' })
  @TrimToNull()
  @IsOptional()
  @IsISO8601({ strict: true }, { message: DATE_MESSAGE })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_MESSAGE })
  heldOn?: string | null;

  @ApiPropertyOptional({ default: 50, description: 'Lowest total (out of 100) that passes' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  passMark?: number;

  @ApiPropertyOptional({ type: [ExamPartDto], description: 'Parts and weights, in order' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ExamPartDto)
  parts?: ExamPartDto[];
}

export class UpdateExamDto extends PartialType(OmitType(CreateExamDto, ['parts'] as const)) {}

export class SetExamPartsDto {
  @ApiProperty({ type: [ExamPartDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ExamPartDto)
  parts: ExamPartDto[];
}

export class AddCandidatesDto {
  @ApiPropertyOptional({ type: [Number], description: 'Individual members' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  memberIds?: number[];

  @ApiPropertyOptional({ description: "Everyone now in this level of the exam's class" })
  @IsOptional()
  @IsInt()
  @Min(1)
  classGradeId?: number;

  @ApiPropertyOptional({ description: "Everyone now in any level of the exam's class" })
  @IsOptional()
  @IsBoolean()
  wholeClass?: boolean;
}

export class QueryCandidateSearchDto {
  @ApiProperty({ description: 'Name, member code or phone' })
  @Trim()
  @IsString()
  @MaxLength(100)
  search: string;
}

export class ExamMarkDto {
  @ApiProperty()
  @IsInt()
  partId: number;

  @ApiProperty()
  @IsInt()
  memberId: number;

  @ApiProperty({ nullable: true, description: 'null clears the mark' })
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  score: number | null;
}

/** Candidates examined together and given the same marks at once. */
export class ExamGroupDto {
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(1000)
  @IsInt({ each: true })
  memberIds: number[];
}

export class SetExamMarksDto {
  @ApiProperty({ type: [ExamMarkDto] })
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ExamMarkDto)
  marks: ExamMarkDto[];

  @ApiPropertyOptional({ type: [ExamGroupDto], description: 'Groups marked together in this save' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ExamGroupDto)
  groups?: ExamGroupDto[];
}

/** A new group: candidates examined together, made before they are given marks. */
export class CreateExamGroupDto {
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsInt({ each: true })
  memberIds: number[];
}

/** Candidates moved into or out of a group; they stay on the exam either way. */
export class UpdateExamGroupDto {
  @ApiPropertyOptional({ type: [Number], description: 'Candidates to put in the group' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsInt({ each: true })
  add?: number[];

  @ApiPropertyOptional({ type: [Number], description: 'Candidates to take out of the group' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsInt({ each: true })
  remove?: number[];
}

export class ExamGroupMarkDto {
  @ApiProperty()
  @IsInt()
  partId: number;

  @ApiProperty({ nullable: true, description: 'null clears the mark' })
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  score: number | null;
}

/** The same marks for everyone in the group. */
export class SetExamGroupMarksDto {
  @ApiProperty({ type: [ExamGroupMarkDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ExamGroupMarkDto)
  marks: ExamGroupMarkDto[];
}
