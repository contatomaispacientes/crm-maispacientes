import { randomUUID } from 'node:crypto';
import { z } from '@crmsociais/shared';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type Redis from 'ioredis';
import { unauthorized } from '../../common/auth/auth.errors';
import { DEFAULT_ERRORS, DomainException } from '../../common/filters/domain-exception.filter';
import { REDIS } from '../../infra/redis/redis.module';

export const CHALLENGE_TTL_SECONDS = 5 * 60;

/** Sem `agencyId` nem `scope`: o AccessTokenSchema recusa este JWT como access token. */
const ChallengeSchema = z.object({ sub: z.uuid(), purpose: z.literal('totp'), jti: z.uuid() });

export interface TotpChallenge {
  userId: string;
  jti: string;
}

const key = (jti: string) => `totp:challenge:${jti}`;

/**
 * A passagem entre a senha e o código (FND-03.2): JWT de 5 min cujo `jti` fica no Redis e é
 * apagado quando o código é aceito, então cada um abre no máximo uma sessão.
 */
@Injectable()
export class TotpChallengeService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async issue(userId: string): Promise<string> {
    const jti = randomUUID();
    await this.onRedis(() => this.redis.set(key(jti), userId, 'EX', CHALLENGE_TTL_SECONDS));
    return this.jwt.signAsync(
      { sub: userId, purpose: 'totp' },
      { jwtid: jti, expiresIn: CHALLENGE_TTL_SECONDS },
    );
  }

  /** Confere assinatura, validade e se ainda não foi usado. Não consome: errar o código é permitido. */
  async read(token: string): Promise<TotpChallenge> {
    const payload = await this.jwt.verifyAsync<object>(token).catch(() => undefined);
    const parsed = ChallengeSchema.safeParse(payload);
    if (!parsed.success) throw unauthorized();
    const { sub, jti } = parsed.data;
    if ((await this.onRedis(() => this.redis.get(key(jti)))) !== sub) throw unauthorized();
    return { userId: sub, jti };
  }

  /** O `DEL` é atômico: entre duas chamadas simultâneas, só uma leva a sessão. */
  async consume(jti: string): Promise<void> {
    if ((await this.onRedis(() => this.redis.del(key(jti)))) !== 1) throw unauthorized();
  }

  private async onRedis<T>(command: () => Promise<T>): Promise<T> {
    try {
      return await command();
    } catch {
      throw new DomainException(
        DEFAULT_ERRORS[503]!.code,
        DEFAULT_ERRORS[503]!.message,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}
