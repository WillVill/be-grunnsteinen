import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export class CreateResourceBlockDto {
  @ApiProperty({ example: '2026-12-24', description: 'First blocked day (YYYY-MM-DD, Oslo)' })
  @Matches(YMD, { message: 'startDay must be YYYY-MM-DD' })
  startDay: string;

  @ApiProperty({ example: '2026-12-26', description: 'Last blocked day, inclusive (YYYY-MM-DD, Oslo)' })
  @Matches(YMD, { message: 'endDay must be YYYY-MM-DD' })
  endDay: string;

  @ApiPropertyOptional({ example: 'Maling', description: 'Internal note, not shown to residents' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class ResourceCalendarQueryDto {
  @ApiProperty({ example: '2026-12-01', description: 'First day (YYYY-MM-DD, Oslo)' })
  @Matches(YMD, { message: 'start must be YYYY-MM-DD' })
  start: string;

  @ApiProperty({ example: '2026-12-31', description: 'Last day, inclusive (YYYY-MM-DD, Oslo)' })
  @Matches(YMD, { message: 'end must be YYYY-MM-DD' })
  end: string;
}
