import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export enum ContributorRole {
  OWNER = 'owner',
  CONTRIBUTOR = 'contributor',
}

export class CreateContributorDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsEnum(ContributorRole)
  role!: ContributorRole;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  part?: string;
}

export class UpdateContributorDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsEnum(ContributorRole)
  role?: ContributorRole;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  part?: string;
}

export interface ContributorItem {
  id: string;
  name: string;
  role: ContributorRole;
  description: string | null;
  part: string | null;
  imgUrl: string | null;
}

export interface ListContributorsResponseDto {
  data: ContributorItem[];
}
