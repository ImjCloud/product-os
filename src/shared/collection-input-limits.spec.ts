import { BadRequestException } from '@nestjs/common';
import { AnalysisDeliveryController } from '../analysis-delivery/analysis-delivery.controller';
import { PersonalTrackingController } from '../personal-tracking/personal-tracking.controller';
import { normaliseLegacyState } from '../legacy-import/legacy-import.mapper';

const req: any = { organisationMembership: { organisationId: 'org', userId: 'user', role: 'OWNER' } };
function unwalkableArray(length: number): unknown[] {
  const entries = new Array(length);
  Object.defineProperty(entries, 0, { get() { throw new Error('Oversized input must not be traversed.'); } });
  return entries;
}

describe('collection bounds before Zod parses elements', () => {
  it('rejects more than 50 personal actions before reading the first element', async () => {
    const controller = new PersonalTrackingController({} as any);
    jest.spyOn(controller as any, 'trackerAccess').mockResolvedValue({ tracker: { id: 'tracker' } });
    await expect(controller.createActionsBulk(req, 'tracker', { actions: unwalkableArray(51) })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects more than 100 UAT participants before reading elements on create and update', async () => {
    const controller = new AnalysisDeliveryController({ uatCycle: { findFirst: jest.fn().mockResolvedValue({ id: 'cycle' }) } } as any);
    jest.spyOn(controller as any, 'assertProduct').mockResolvedValue(undefined);
    const body = { name: 'Test cycle', participants: unwalkableArray(101) };
    await expect(controller.createUatCycle(req, 'product', body)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.updateUatCycle(req, 'product', 'cycle', body)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects oversized legacy collections individually and in aggregate before traversal', () => {
    expect(() => normaliseLegacyState({ fb: unwalkableArray(5001) })).toThrow('5,000');
    expect(() => normaliseLegacyState({ fb: unwalkableArray(2501), req: unwalkableArray(2500) })).toThrow('5,000');
    expect(normaliseLegacyState({ fb: Array.from({ length: 5000 }, () => ({ text: 'Existing allowed maximum' })) }).fb).toHaveLength(5000);
  });
});
