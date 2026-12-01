import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LockoutService } from './lockout.service';

@Module({
  controllers: [AuthController],
  providers: [AuthService, LockoutService],
})
export class AuthModule {}
