import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { ResolutionAgent } from '../resolution/resolution.agent.js';
import { InvestigationAgent } from '../investigation/investigation.agent.js';
import { ClassificationAgent } from '../classification/classification.agent.js';

import type { InvestigationResult } from '../investigation/investigation.schema.js';
import type { ClassificationResult } from '../classification/classification.schema.js';
import type {
  AgentHandoff,
  HandoffTarget,
  SupportContext,
  SupportStep,
} from '../shared/interfaces/support-context.interface.js';

const MAX_WORKFLOW_STEPS = 4;
const ALLOWED_TRANSITIONS: Record<SupportStep, readonly HandoffTarget[]> = {
  classification: ['classification', 'investigation'],
  investigation: ['resolution'],
  resolution: ['human_review', 'completed'],
};

@Injectable()
export class OrchestratorAgent {
  constructor(
    private readonly classificationAgent: ClassificationAgent,
    private readonly investigationAgent: InvestigationAgent,
    private readonly resolutionAgent: ResolutionAgent,
  ) {}

  async execute(message: string) {
    const context: SupportContext = {
      requestId: randomUUID(),
      customerMessage: message,
      currentStep: 'classification',
      completedSteps: [],
      requiresHumanReview: false,
      handoff: {
        from: 'classification',
        to: 'classification',
        reason: 'Starting the support workflow.',
      },
    };

    let executionCount = 0;

    while (context.handoff) {
      if (executionCount >= MAX_WORKFLOW_STEPS) {
        throw new Error(
          `Workflow exceeded the maximum execution limit of ${MAX_WORKFLOW_STEPS} steps.`,
        );
      }

      executionCount++;

      const handoff = context.handoff;

      this.validateHandoff(context, handoff);
      this.validatePrerequisites(context, handoff.to);

      switch (handoff.to) {
        case 'classification': {
          context.currentStep = 'classification';

          context.classification =
            await this.classificationAgent.execute(context);

          context.completedSteps.push('classification');
          break;
        }

        case 'investigation': {
          if (!context.classification) {
            throw new Error('Classification result is missing.');
          }

          context.currentStep = 'investigation';

          if (this.requiresInvestigation(context.classification)) {
            context.investigation =
              await this.investigationAgent.execute(context);
          } else {
            context.investigation = this.createNotRequiredInvestigation();
          }

          context.requiresHumanReview =
            context.investigation.requires_human_review;

          context.completedSteps.push('investigation');
          break;
        }

        case 'resolution': {
          context.currentStep = 'resolution';

          context.resolution = await this.resolutionAgent.execute(context);

          context.completedSteps.push('resolution');
          break;
        }

        case 'human_review': {
          context.requiresHumanReview = true;
          context.handoff = undefined;
          break;
        }

        case 'completed': {
          context.currentStep = 'completed';
          context.handoff = undefined;
          break;
        }
      }

      if (
        context.handoff &&
        context.handoff.to !== 'human_review' &&
        context.handoff.to !== 'completed'
      ) {
        context.handoff = this.determineNextHandoff(context);
      }
    }

    return {
      request_id: context.requestId,
      classification: context.classification,
      investigation: context.investigation,
      resolution: {
        ...context.resolution,
        requires_human_review: context.requiresHumanReview,
      },
    };
  }

  private validateHandoff(
    context: SupportContext,
    handoff: AgentHandoff,
  ): void {
    if (handoff.from !== context.currentStep) {
      throw new Error(
        `Invalid handoff source: expected ${context.currentStep}, received ${handoff.from}.`,
      );
    }

    if (
      handoff.to !== 'human_review' &&
      handoff.to !== 'completed' &&
      context.completedSteps.includes(handoff.to)
    ) {
      throw new Error(`${handoff.to} has already been completed.`);
    }

    const allowedTargets = ALLOWED_TRANSITIONS[handoff.from];

    if (!allowedTargets.includes(handoff.to)) {
      throw new Error(
        `Invalid workflow transition: ${handoff.from} -> ${handoff.to}.`,
      );
    }
  }

  private requiresInvestigation(classification: ClassificationResult): boolean {
    if (classification.requires_investigation) {
      return true;
    }

    switch (classification.intent) {
      case 'check_transaction_status':
      case 'report_failed_transaction':
      case 'report_duplicate_transaction':
      case 'request_refund':
        return true;

      default:
        return false;
    }
  }

  private createNotRequiredInvestigation(): InvestigationResult {
    return {
      status: 'not_required',
      transaction: {
        transaction_id: null,
        transaction_status: 'unknown',
        amount: null,
        currency: null,
        transaction_type: 'unknown',
      },
      findings: 'Investigation is not required for this request.',
      next_action: 'Respond based on the customer request.',
      requires_human_review: false,
    };
  }

  private determineNextHandoff(context: SupportContext): AgentHandoff {
    if (!context.classification) {
      return {
        from: 'classification',
        to: 'classification',
        reason: 'Classification has not been completed.',
      };
    }

    if (!context.investigation) {
      return {
        from: 'classification',
        to: 'investigation',
        reason: 'The investigation stage has not been completed.',
      };
    }

    if (!context.resolution) {
      return {
        from: 'investigation',
        to: 'resolution',
        reason: 'Investigation is complete. Prepare the customer response.',
      };
    }

    if (context.requiresHumanReview) {
      return {
        from: 'resolution',
        to: 'human_review',
        reason: 'The request requires human review.',
      };
    }

    return {
      from: 'resolution',
      to: 'completed',
      reason: 'The support workflow has completed.',
    };
  }

  private validatePrerequisites(
    context: SupportContext,
    target: HandoffTarget,
  ): void {
    switch (target) {
      case 'classification':
        return;

      case 'investigation':
        if (!context.classification) {
          throw new Error(
            'Cannot execute investigation without a classification result.',
          );
        }
        return;

      case 'resolution':
        if (!context.classification || !context.investigation) {
          throw new Error(
            'Cannot execute resolution without classification and investigation results.',
          );
        }
        return;

      case 'human_review':
      case 'completed':
        return;
    }
  }
}
