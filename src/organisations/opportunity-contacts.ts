import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

const role = z.string().trim().min(1).max(120);
const name = z.string().trim().min(2).max(180);
const email = z.string().trim().max(254).email().transform(value => value.toLowerCase());
export const opportunityContacts = z.array(z.union([
  z.object({ contactId: z.string().min(1).max(100), role }).strict(),
  z.object({ name, email, role }).strict(),
])).max(25);
type ContactInput = z.infer<typeof opportunityContacts>[number];
export const opportunityContactSelect = {
  role: true, contact: { select: { id: true, name: true, email: true } },
} as const;
type Scope = { organisationId: string; clientId: string; opportunityId: string };

export async function replaceOpportunityContacts(tx: Prisma.TransactionClient, scope: Scope, inputs: ContactInput[]) {
  const links = new Map<string, string>();
  for (const input of inputs) {
    let id: string;
    if ('contactId' in input) {
      const contact = await tx.clientDirectoryContact.findUnique({
        where: { organisationId_clientId_id: { organisationId: scope.organisationId, clientId: scope.clientId, id: input.contactId } },
        select: { id:true },
      });
      if (!contact) throw new BadRequestException('Choose a contact from this client.');
      id = contact.id;
    } else {
      const { email, name } = input;
      const where = { organisationId: scope.organisationId, clientId: scope.clientId, email };
      const contact = await tx.clientDirectoryContact.upsert({
        where: { organisationId_clientId_email: where }, create: { ...where, name }, update: { email }, select: { id:true },
      });
      id = contact.id;
    }
    if (links.has(id)) throw new BadRequestException('This contact is already listed on the opportunity.');
    links.set(id,input.role);
  }
  await tx.clientOpportunityContact.deleteMany({ where: scope });
  if (links.size) await tx.clientOpportunityContact.createMany({
    data: [...links].map(([contactId, role]) => ({ ...scope, contactId, role })),
  });
}

export async function carryOpportunityContacts(tx: Prisma.TransactionClient, scope: Scope, projectId: string, clientName: string, contacts: {role:string; contact:{id:string;name:string}}[]) {
  if (!contacts.length) return;
  await tx.stakeholder.createMany({
    data: contacts.map(({ role, contact }) => ({
      organisationId: scope.organisationId, productId: projectId, name: contact.name, role,
      organisationName: clientName, clientContactId: contact.id,
    })), skipDuplicates: true,
  });
}
