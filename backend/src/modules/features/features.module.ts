import { Module } from '@nestjs/common';
import { UsageModule } from '../usage/usage.module.js';
import { FeaturesController } from './features.controller.js';

@Module({
  imports: [UsageModule],
  controllers: [FeaturesController],
})
export class FeaturesModule {}
