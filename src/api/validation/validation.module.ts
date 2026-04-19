import { Module } from '@nestjs/common';

import { ValidationModule as CoreValidationModule } from '../../validation/validation.module';
import { ValidationController } from './validation.controller';

@Module({
  imports: [CoreValidationModule],
  controllers: [ValidationController],
})
export class ValidationApiModule {}
