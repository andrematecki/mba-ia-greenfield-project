import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

const MAX_PARTS = 10000;

export class CompletedPartDto {
  /** Part number, as used in the `PUT` to the part URL. */
  @IsInt()
  @Min(1)
  @Max(MAX_PARTS)
  part_number: number;

  /** `ETag` header returned by the storage for this part's `PUT`. */
  @IsString()
  @IsNotEmpty()
  etag: string;
}

export class CompleteUploadDto {
  /** Every uploaded part, each `part_number` at most once. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PARTS)
  @ArrayUnique((part: CompletedPartDto) => part.part_number)
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
