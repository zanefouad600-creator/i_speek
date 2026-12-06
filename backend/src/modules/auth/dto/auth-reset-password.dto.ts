import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class AuthResetPasswordDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  token!: string;

  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters long.' })
  @MaxLength(128)
  newPassword!: string;
}
