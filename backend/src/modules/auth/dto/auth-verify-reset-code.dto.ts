import { IsEmail, IsString, Length, Matches, MaxLength } from 'class-validator';

export class AuthVerifyResetCodeDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'code must be a 6-digit numeric code' })
  code!: string;
}
