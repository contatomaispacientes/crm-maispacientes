import { Module } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LockoutService } from './lockout.service';
import { TotpChallengeService } from './totp-challenge.service';
import { TotpService } from './totp.service';

@Module({
  controllers: [AuthController],
  providers: [AuthService, LockoutService, SecretCipher, TotpChallengeService, TotpService],
})
export class AuthModule {}
