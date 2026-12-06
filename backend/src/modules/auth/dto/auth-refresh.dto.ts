import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class AuthRefreshDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  refreshToken!: string;
}
