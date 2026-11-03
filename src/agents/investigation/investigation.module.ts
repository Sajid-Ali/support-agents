import { Module } from '@nestjs/common';

import { LlmModule } from '../../llm/llm.module.js';
import { InvestigationAgent } from './investigation.agent.js';
import { ToolExecutorModule } from '../../tools/tool-executor.module.js';

@Module({
  imports: [LlmModule, ToolExecutorModule],
  providers: [InvestigationAgent],
  exports: [InvestigationAgent],
})
export class InvestigationModule {}
