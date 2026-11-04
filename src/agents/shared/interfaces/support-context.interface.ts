import type { ClassificationResult } from '../../classification/classification.schema.js';
import type { InvestigationResult } from '../../investigation/investigation.schema.js';
import type { ResolutionResult } from '../../resolution/resolution.schema.js';

export type SupportStep = 'classification' | 'investigation' | 'resolution';

export type HandoffTarget =
  SupportStep | 'review' | 'human_review' | 'completed';

export interface AgentHandoff {
  from: SupportStep;
  to: HandoffTarget;
  reason: string;
}

export interface SupportContext {
  requestId: string;
  customerMessage: string;

  currentStep: SupportStep | 'completed';
  completedSteps: SupportStep[];

  classification?: ClassificationResult;
  investigation?: InvestigationResult;
  resolution?: ResolutionResult;

  requiresHumanReview: boolean;

  handoff?: AgentHandoff;
}
