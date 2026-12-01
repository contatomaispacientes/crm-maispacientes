import { HttpStatus } from '@nestjs/common';
import { DEFAULT_ERRORS, DomainException } from '../filters/domain-exception.filter';

export const unauthorized = () =>
  new DomainException(DEFAULT_ERRORS[401]!.code, DEFAULT_ERRORS[401]!.message, HttpStatus.UNAUTHORIZED);
