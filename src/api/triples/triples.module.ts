import { Module } from '@nestjs/common';

import { OneDbTriplesModule } from '../../infrastructure/onedb-triples/onedb-triples.module';
import { TriplesController } from './triples.controller';

@Module({
  imports: [OneDbTriplesModule],
  controllers: [TriplesController],
})
export class TriplesModule {}
