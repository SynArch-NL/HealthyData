import { Module } from '@nestjs/common';

import { OneDbTriplesModule } from '../../infrastructure/onedb-triples/onedb-triples.module';
import { TriplesController } from './triples.controller';
import { TripleTransactionController } from './triple-transaction.controller';

@Module({
  imports: [OneDbTriplesModule],
  controllers: [TriplesController, TripleTransactionController],
})
export class TriplesModule {}
