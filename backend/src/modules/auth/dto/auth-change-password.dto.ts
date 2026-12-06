import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class AuthChangePasswordDto {
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters long.' })
  @MaxLength(128)
  newPassword!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(8, { message: 'Password must be at least 8 characters long.' })
  @MaxLength(128)
  currentPassword!: string;
}
