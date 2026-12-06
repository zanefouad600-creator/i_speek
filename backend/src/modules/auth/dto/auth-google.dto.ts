import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class AuthGoogleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  idToken!: string;
}
